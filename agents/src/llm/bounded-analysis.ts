// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';

export type Abstention = 'silence' | 'missing' | 'oversize' | 'malformed' | 'duplicate'
  | 'timeout' | 'provider' | 'stale';

// Mirror only the schema subset emitted by buildUtteranceAnalysisSchema.
interface Field {
  type: string;
  required?: readonly string[];
  enum?: readonly string[];
  items?: Field;
  properties?: Record<string, Field>;
}
function decoder(field: Field): z.ZodTypeAny {
  if (field.items) return z.array(decoder(field.items)).max(64);
  if (field.properties) {
    const shape: Record<string, z.ZodTypeAny> = {};
    for (const [key, child] of Object.entries(field.properties)) {
      const value = decoder(child);
      shape[key] = field.required?.includes(key) ? value : value.optional();
    }
    if (shape.performance) {
      shape.performance = shape.performance.or(z.literal('correct_use'));
      shape.confidence = z.string().max(40).optional();
      shape.grammarRule = z.string().max(512).optional();
    }
    if (shape.lexemes) shape.grammarHints = z.array(z.string().max(512)).max(8).optional();
    return z.object(shape);
  }
  return z.string().max(512).refine(s => !field.enum || field.enum.includes(s));
}

export function validateAnalysis<T>(input: T, schema: Field) {
  const result = decoder(schema).safeParse(input);
  if (!result.success) return { reason: 'malformed' as const };
  const seen = new Set<string>();
  for (const row of result.data.lexemes) {
    if (![row.lemma, row.form, row.pos].every(s => s.trim())) return { reason: 'malformed' as const };
    const key = JSON.stringify([row.language, row.lemma, row.pos].map(s => s.trim().normalize('NFC').toLowerCase()));
    if (seen.has(key)) return { reason: 'duplicate' as const };
    seen.add(key);
  }
  const triggers = result.data.supervisorTriggers ?? [];
  if (triggers.length > 8 || new Set(triggers.map((t: {type: string}) => t.type)).size !== triggers.length) {
    return { reason: 'duplicate' as const };
  }
  return { value: result.data as T };
}

/** One structured text attempt. Cap decoded bytes, not just Content-Length. */
export async function boundedAnalysis(
  transport: typeof fetch,
  url: string,
  init: RequestInit & { body: string },
  signal: AbortSignal,
): Promise<Response> {
  const limit = 64 * 1024;
  if (Buffer.byteLength(init.body) > limit) throw new RangeError('analysis payload');
  signal.throwIfAborted();
  let cancel!: () => void;
  const deadline = new Promise<never>((_, reject) => {
    cancel = () => reject(new DOMException('Analysis deadline', 'TimeoutError'));
    signal.addEventListener('abort', cancel, { once: true });
  });
  const request = async () => {
    const response = await transport(url, { ...init, signal });
    if (signal.aborted) {
      void response.body?.cancel().catch(() => {});
      signal.throwIfAborted();
    }
    // Provider errors have a separate status-aware capped reader.
    if (!response.ok || !response.body) return response;
    const reader = response.body.getReader();
    const bytes = Buffer.alloc(limit);
    let size = 0;
    const stop = () => void reader.cancel().catch(() => {});
    signal.addEventListener('abort', stop, { once: true });
    try {
      for (let chunks = 0; ; chunks++) {
        const { done, value } = await reader.read();
        signal.throwIfAborted();
        if (done) break;
        if (chunks >= 4096 || size + value.length > limit) {
          stop();
          throw new RangeError('analysis payload');
        }
        bytes.set(value, size);
        size += value.length;
      }
      return new Response(bytes.subarray(0, size));
    } finally {
      signal.removeEventListener('abort', stop);
    }
  };
  try {
    return await Promise.race([request(), deadline]);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
