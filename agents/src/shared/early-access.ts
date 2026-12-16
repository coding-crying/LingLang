// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
export interface SessionFeatures {
  version: 1;
  userId: string;
  srsFeedback: boolean;
}
export interface EarlyAccessStatus {
  enabled: boolean;
  appliesTo: 'next-conversation';
  features: { id: 'srs-feedback'; title: string; description: string; available: boolean; enabled: boolean }[];
}
export function stableSessionFeatures(userId: string): SessionFeatures {
  return { version: 1, userId, srsFeedback: false };
}
/** Dispatch metadata is written by the authenticated server, never by the browser. */
export function sessionFeaturesFromMetadata(metadata: string | undefined, userId: string): SessionFeatures {
  try {
    const data = JSON.parse(metadata || '{}');
    const flags = data.sessionFeatures;
    return { ...stableSessionFeatures(userId), srsFeedback: data.userId === userId && flags?.version === 1 && flags?.userId === userId && flags?.srsFeedback === true };
  } catch { return stableSessionFeatures(userId); }
}
