// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
// SPDX-License-Identifier: Apache-2.0
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isIP } from 'node:net';
import { Reader } from 'maxmind';
import type { CountryResponse } from 'maxmind';
import { suggestLearningLanguage } from '../config/language-discovery.js';

export interface DiscoveryRequestContext { peerAddress?: string | null; realIp?: string | null; acceptLanguage?: string | null }
const normalizedIp = (ip?: string | null) => ip?.trim().replace(/^::ffff:/i, '') ?? '';
export function resolveLanguageClientIp(context: DiscoveryRequestContext): string | null {
  const peer = normalizedIp(context.peerAddress);
  if (!isIP(peer)) return null;
  // Deployment nginx connects over loopback and overwrites X-Real-IP with
  // $remote_addr. Never trust arbitrary forwarded/country headers from clients.
  if (peer === '127.0.0.1' || peer === '::1') {
    const original = normalizedIp(context.realIp);
    if (isIP(original)) return original;
  }
  return peer;
}
export const LANGUAGE_COUNTRY_DB_PATH = process.env.LINGLANG_GEOIP_COUNTRY_DB ?? join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'), 'linglang', 'geoip', 'country.mmdb');
let database: Reader<CountryResponse> | null = null;
let loadedMtime = 0;
export function getLanguageDiscoveryContext(context: DiscoveryRequestContext) {
  const ip = resolveLanguageClientIp(context);
  let country: string | undefined;
  if (ip && !['127.0.0.1', '::1'].includes(ip)) {
    try {
      const mtime = statSync(LANGUAGE_COUNTRY_DB_PATH).mtimeMs;
      if (!database || mtime !== loadedMtime) {
        database = new Reader<CountryResponse>(readFileSync(LANGUAGE_COUNTRY_DB_PATH));
        loadedMtime = mtime;
      }
      country = database.get(ip)?.country?.iso_code;
    } catch {
      // A missing/corrupt database is not an onboarding failure. No raw IPs
      // are logged, returned, sent to another service, or saved to a profile.
      database = null;
    }
  }
  return suggestLearningLanguage({ country, acceptLanguage: context.acceptLanguage });
}
