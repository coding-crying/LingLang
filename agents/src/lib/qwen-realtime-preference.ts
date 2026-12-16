// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { users } from '../db/schema.js';

export const QWEN_REALTIME_READY_ENV = 'LINGLANG_QWEN_REALTIME_READY';

export type DashboardTutorMode = 'local' | 'cloud';
export type DashboardDispatchMode = DashboardTutorMode | 'qwen-realtime';

export interface QwenRealtimeStatus {
  enabled: boolean;
  eligible: boolean;
  ready: boolean;
  canEnable: boolean;
  helper: string;
}

export interface ResolveQwenRealtimeDispatchOptions {
  userId: string;
  requestedMode: DashboardTutorMode;
  storedEnabled: boolean;
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
}

const UNAVAILABLE_HELPER =
  'Qwen voice is waiting for operator transport verification. When available, changes apply to your next Cloud voice session.';
const AVAILABLE_HELPER =
  'Applies to your next Cloud voice session. Turn it off to use Gemini Live again.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isQwenRealtimeReady(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): boolean {
  return env[QWEN_REALTIME_READY_ENV] === 'true';
}

export function isQwenRealtimeEligible(userId: string): boolean {
  return userId === 'will';
}

export function readQwenRealtimeEnabledFromSettings(settings: unknown): boolean {
  if (!isRecord(settings)) return false;
  const experimental = settings.experimental;
  if (!isRecord(experimental)) return false;
  const qwenRealtime = experimental.qwenRealtime;
  if (!isRecord(qwenRealtime)) return false;
  return qwenRealtime.enabled === true;
}

export function writeQwenRealtimeEnabledToSettings(settings: unknown, enabled: boolean): unknown {
  const base = isRecord(settings) ? { ...settings } : {};
  const experimental = isRecord(base.experimental) ? { ...base.experimental } : {};
  experimental.qwenRealtime = { enabled };
  return { ...base, experimental };
}

export function mergeQwenRealtimeSettings(target: unknown, source: unknown): unknown {
  if (!readQwenRealtimeEnabledFromSettings(source)) return target;
  return writeQwenRealtimeEnabledToSettings(target, true);
}

export function qwenRealtimeStatus(
  userId: string,
  storedEnabled: boolean,
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): QwenRealtimeStatus {
  const eligible = isQwenRealtimeEligible(userId);
  const ready = isQwenRealtimeReady(env);
  const enabled = eligible && storedEnabled;
  return {
    enabled,
    eligible,
    ready,
    canEnable: eligible && ready,
    helper: ready && eligible ? AVAILABLE_HELPER : UNAVAILABLE_HELPER,
  };
}

export function resolveQwenRealtimeDispatchMode({
  userId,
  requestedMode,
  storedEnabled,
  env = process.env,
}: ResolveQwenRealtimeDispatchOptions): DashboardDispatchMode {
  if (requestedMode !== 'cloud') return requestedMode;
  const status = qwenRealtimeStatus(userId, storedEnabled, env);
  return status.enabled && status.ready ? 'qwen-realtime' : 'cloud';
}

export async function readUserQwenRealtimeEnabled(userId: string): Promise<boolean> {
  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  return readQwenRealtimeEnabledFromSettings(user?.speechProviders);
}

export async function writeUserQwenRealtimeEnabled(
  userId: string,
  enabled: boolean,
): Promise<void> {
  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  const next = writeQwenRealtimeEnabledToSettings(user?.speechProviders, enabled);
  await db.update(users).set({ speechProviders: next }).where(eq(users.id, userId));
}
