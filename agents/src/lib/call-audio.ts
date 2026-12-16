// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
/**
 * Kept learner audio (learner record, part 1).
 *
 * Each learner speech span of a call is written to disk so the planner's
 * after-call review can re-hear the turns whose two live transcripts
 * disagree. Off unless LINGLANG_CALL_AUDIO_DIR is set; the sweep deletes a
 * call's audio after LINGLANG_CALL_AUDIO_DAYS (default 7). Demo sessions are
 * never kept (the caller's rule).
 *
 * Layout: <root>/<sha1(sessionId)[0:16]>/<audioId>.wav and index.jsonl, one
 * AudioSpanMeta per line. The index is what ties a span to its turn.
 */
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export interface AudioSpanMeta {
  audioId: string;
  /** conversation_events turn id this span was archived under; null when the live recogniser rejected it. */
  turnId: string | null;
  startedAt: number;
  endedAt: number;
  durationSec: number;
  sttText: string | null;
  rejection: string | null;
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,120}$/;
const DATA_URI = /^data:audio\/[a-z0-9.+-]+;base64,/i;

function audioRoot(root = process.env.LINGLANG_CALL_AUDIO_DIR): string | null {
  if (!root?.trim()) return null;
  const path = resolve(root.trim());
  if (path === '/' || path === '/home' || path.startsWith('/home/')) {
    throw new Error(`Call audio must live on the Storage drive, not ${path}`);
  }
  return path;
}

/** The directory holding one call's audio, or null when keeping audio is off. */
export function callAudioDir(sessionId: string, root?: string): string | null {
  const base = audioRoot(root);
  if (!base) return null;
  return join(base, createHash('sha1').update(sessionId).digest('hex').slice(0, 16));
}

/** Write one span and its index line. False (nothing written) when off or unusable. */
export async function saveAudioSpan(
  sessionId: string,
  meta: AudioSpanMeta,
  dataUri: string,
  root?: string,
): Promise<boolean> {
  const dir = callAudioDir(sessionId, root);
  if (!dir || !SAFE_ID.test(meta.audioId) || !DATA_URI.test(dataUri)) return false;
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${meta.audioId}.wav`), Buffer.from(dataUri.replace(DATA_URI, ''), 'base64'));
  await appendFile(join(dir, 'index.jsonl'), `${JSON.stringify({ ...meta, sessionId })}\n`);
  return true;
}

export async function readAudioIndex(sessionId: string, root?: string): Promise<AudioSpanMeta[]> {
  const dir = callAudioDir(sessionId, root);
  if (!dir) return [];
  let text: string;
  try {
    text = await readFile(join(dir, 'index.jsonl'), 'utf8');
  } catch {
    return [];
  }
  const spans: AudioSpanMeta[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const { sessionId: _sessionId, ...meta } = JSON.parse(line) as AudioSpanMeta & { sessionId?: string };
      spans.push(meta);
    } catch {
      // A torn last line (process killed mid-append) is skipped, not fatal.
    }
  }
  return spans;
}

/** One span as a data URI, the form the speech client takes. */
export async function readAudioSpan(sessionId: string, audioId: string, root?: string): Promise<string | null> {
  const dir = callAudioDir(sessionId, root);
  if (!dir || !SAFE_ID.test(audioId)) return null;
  try {
    return `data:audio/wav;base64,${(await readFile(join(dir, `${audioId}.wav`))).toString('base64')}`;
  } catch {
    return null;
  }
}

/** Delete every call directory whose index was last written more than maxAgeDays ago. */
export async function sweepCallAudio(root: string, maxAgeDays: number, now = new Date()): Promise<{ removed: number }> {
  const base = audioRoot(root);
  if (!base) return { removed: 0 };
  let removed = 0;
  let names: string[];
  try {
    names = await readdir(base);
  } catch {
    return { removed: 0 };
  }
  for (const name of names) {
    if (!/^[0-9a-f]{16}$/.test(name)) continue;
    const dir = join(base, name);
    const info = await stat(join(dir, 'index.jsonl')).catch(() => stat(dir).catch(() => null));
    if (!info || now.getTime() - info.mtimeMs <= maxAgeDays * 86_400_000) continue;
    await rm(dir, { recursive: true, force: true });
    removed++;
  }
  return { removed };
}
