/**
 * Data-retention notice: config + acknowledgment rules.
 *
 * The hosted service keeps conversation transcripts (and, where enabled,
 * short-lived call audio) to improve the tutor, so signup asks for an explicit
 * acknowledgment and existing users get a one-time banner. Deployments whose
 * audio never leaves the device (the on-device edge app, some self-hosted
 * builds) switch the whole thing off, or reword it, with env vars:
 *
 *   LINGLANG_RETENTION_NOTICE          on (default) | off
 *   LINGLANG_RETENTION_NOTICE_TEXT     wording shown at signup, in the banner
 *                                      and in Settings (plain text)
 *   LINGLANG_RETENTION_NOTICE_VERSION  bump when the meaning changes, so
 *                                      people are asked again
 *   LINGLANG_PRIVACY_URL               http(s) URL or site-relative path of
 *                                      the privacy policy ("Learn more")
 *
 * Like LINGLANG_PROVIDER_POLICY, a bad value throws instead of quietly
 * falling back: a typo must not silently disable a privacy notice.
 */

export const DEFAULT_RETENTION_TEXT =
  'LingLang keeps recordings and transcripts of your conversations to improve the tutor.';
export const DEFAULT_RETENTION_VERSION = '2026-11-23';
export const DEFAULT_PRIVACY_URL = 'https://linglang.app/privacy.html';

const MAX_TEXT = 400;
const MAX_VERSION = 40;

export interface RetentionNoticeConfig {
  enabled: boolean;
  /** Identifier stored on the user row when they acknowledge or dismiss. */
  version: string;
  text: string;
  learnMoreUrl: string;
}

/** What /api/retention-notice returns: the disabled form carries no copy. */
export type PublicRetentionNotice = { enabled: false } | (RetentionNoticeConfig & { enabled: true });

function safeUrl(raw: string): string {
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('LINGLANG_PRIVACY_URL must be an http(s) URL or a /path');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('LINGLANG_PRIVACY_URL must be an http(s) URL or a /path');
  }
  return url.toString();
}

export function retentionNoticeConfig(env: NodeJS.ProcessEnv = process.env): RetentionNoticeConfig {
  const mode = (env.LINGLANG_RETENTION_NOTICE ?? 'on').trim().toLowerCase();
  if (mode !== 'on' && mode !== 'off') {
    throw new Error('LINGLANG_RETENTION_NOTICE must be on or off');
  }
  const text = (env.LINGLANG_RETENTION_NOTICE_TEXT ?? '').trim() || DEFAULT_RETENTION_TEXT;
  if (text.length > MAX_TEXT) {
    throw new Error(`LINGLANG_RETENTION_NOTICE_TEXT is longer than ${MAX_TEXT} characters`);
  }
  const version = (env.LINGLANG_RETENTION_NOTICE_VERSION ?? '').trim() || DEFAULT_RETENTION_VERSION;
  if (version.length > MAX_VERSION) {
    throw new Error(`LINGLANG_RETENTION_NOTICE_VERSION is longer than ${MAX_VERSION} characters`);
  }
  const learnMoreUrl = safeUrl((env.LINGLANG_PRIVACY_URL ?? '').trim() || DEFAULT_PRIVACY_URL);
  return { enabled: mode === 'on', version, text, learnMoreUrl };
}

export function publicRetentionNotice(env: NodeJS.ProcessEnv = process.env): PublicRetentionNotice {
  const config = retentionNoticeConfig(env);
  return config.enabled ? { ...config, enabled: true } : { enabled: false };
}

export type SignupAckResult =
  | { ok: true; ack: { acknowledgedAt: Date; version: string } | null }
  | { ok: false; code: 'RETENTION_ACK_REQUIRED' | 'RETENTION_NOTICE_CHANGED'; error: string };

/**
 * Validates the signup/claim body against the current notice. When the notice
 * is off nothing is required or stored. When on, the client must say it
 * acknowledged the notice, and name the version it showed — a stale page that
 * displayed old wording cannot record consent to the new one.
 */
export function checkSignupAcknowledgment(
  body: { retentionAck?: unknown; retentionVersion?: unknown } | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
  now: Date = new Date(),
): SignupAckResult {
  const config = retentionNoticeConfig(env);
  if (!config.enabled) return { ok: true, ack: null };
  if (body?.retentionAck !== true) {
    return {
      ok: false,
      code: 'RETENTION_ACK_REQUIRED',
      error: 'Please confirm you have read the data-retention notice to create an account.',
    };
  }
  if (body.retentionVersion !== config.version) {
    return {
      ok: false,
      code: 'RETENTION_NOTICE_CHANGED',
      error: 'The data-retention notice was updated. Reload the page and review it again.',
    };
  }
  return { ok: true, ack: { acknowledgedAt: now, version: config.version } };
}

export interface RetentionUserState {
  retentionNoticeVersion?: string | null;
  retentionNoticeAcknowledgedAt?: Date | string | null;
  retentionBannerDismissedVersion?: string | null;
}

/**
 * Banner shows once per notice version, only to people who have neither
 * acknowledged (signup) nor dismissed that version.
 */
export function shouldShowRetentionBanner(
  config: RetentionNoticeConfig,
  user: RetentionUserState,
): boolean {
  if (!config.enabled) return false;
  if (user.retentionNoticeAcknowledgedAt && user.retentionNoticeVersion === config.version) return false;
  if (user.retentionBannerDismissedVersion === config.version) return false;
  return true;
}
