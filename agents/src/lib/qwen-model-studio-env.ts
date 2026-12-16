// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0

import { readFileSync, statSync } from 'node:fs';

export const DEFAULT_QWEN_MODEL_STUDIO_ENV =
  `${process.env.HOME}/.config/linglang/private/qwen-model-studio.env`;

export interface QwenModelStudioEnv {
  apiKey: string;
  model: string;
  region: string;
  endpoint?: string;
  workspaceId?: string;
}

function parseEnv(text: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) continue;
    const key = match[1]!;
    let value = match[2]!.trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    parsed[key] = value;
  }
  return parsed;
}

export function loadQwenModelStudioEnv(
  envPath = process.env.QWEN_MODEL_STUDIO_ENV || DEFAULT_QWEN_MODEL_STUDIO_ENV,
): QwenModelStudioEnv {
  const stat = statSync(envPath);
  if ((stat.mode & 0o077) !== 0) {
    throw new Error(`Qwen Model Studio env file must not be group/world-readable: ${envPath}`);
  }

  const fileEnv = parseEnv(readFileSync(envPath, 'utf8'));
  const apiKey = process.env.DASHSCOPE_API_KEY || fileEnv.DASHSCOPE_API_KEY;
  if (!apiKey) {
    throw new Error(`DASHSCOPE_API_KEY is missing from ${envPath}`);
  }

  return {
    apiKey,
    model:
      process.env.QWEN_REALTIME_MODEL ||
      fileEnv.QWEN_REALTIME_MODEL ||
      'qwen3.8-omni-flash-realtime',
    region: process.env.QWEN_REALTIME_REGION || fileEnv.QWEN_REALTIME_REGION || 'ap-southeast-1',
    endpoint: process.env.QWEN_REALTIME_ENDPOINT || fileEnv.QWEN_REALTIME_ENDPOINT,
    workspaceId: process.env.QWEN_REALTIME_WORKSPACE_ID || fileEnv.QWEN_REALTIME_WORKSPACE_ID,
  };
}
