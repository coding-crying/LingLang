// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
// SPDX-License-Identifier: Apache-2.0
import { BookOpen, Flame, Mail, MessageCircle } from 'lucide-react';
import React from 'react';
import { CountUp } from './CountUp';
import { LANGUAGE_CATALOG, isBetaLanguage } from '../../../../config/language-catalog';
import { languageFlag } from '../../../../config/language-discovery';

interface ProfileUser {
  username: string;
  email: string | null;
  targetLanguage: string | null;
  nativeLanguage: string | null;
  proficiencyLevel: string;
  createdAt: string | null;
}
interface ProfileSummary {
  streak: number;
  wordsDue: number;
  talkTimeHours: number;
}

/** Presentation only: the source duration and all learning scores stay unchanged. */
export function formatTalkTime(hours: number): string {
  if (!Number.isFinite(hours) || hours < 0) return '—';
  const minutes = Math.round(hours * 60);
  if (hours > 0 && minutes === 0) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  const remainder = minutes % 60;
  return `${Math.floor(minutes / 60)}h${remainder ? ` ${remainder}m` : ''}`;
}

function languageName(code: string | null | undefined): string {
  return code ? LANGUAGE_CATALOG[code]?.name || code : 'Not set';
}
function memberSince(iso: string | null | undefined): string {
  if (!iso || !Number.isFinite(new Date(iso).getTime())) return '—';
  return new Date(iso).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}
function selfRating(level: string | undefined): string {
  if (!level || level === 'unknown') return 'Not set';
  return /^[abc][12]$/i.test(level)
    ? level.toUpperCase()
    : level[0]!.toUpperCase() + level.slice(1);
}
function count(value: number): string {
  return Number.isFinite(value) && value >= 0 ? value.toLocaleString() : '—';
}

export function ProfileOverview({
  user,
  summary,
  progressLoading = false,
}: {
  user: ProfileUser | null;
  summary: ProfileSummary | null;
  progressLoading?: boolean;
}) {
  const initial = Array.from(user?.username || '?')[0]?.toUpperCase();
  return (
    <>
      <section className="profile-overview" aria-label="Profile overview">
        <header className="profile-hero">
          <div className="profile-identity">
            <span className="profile-avatar" aria-hidden="true">
              {initial}
            </span>
            <div className="profile-identity-copy">
              <h1>{user?.username || 'Your profile'}</h1>
            </div>
          </div>
          <div className="profile-course">
            <span className="profile-course-label">Learning</span>
            <div className="profile-course-name">
              {user?.targetLanguage && (
                <span className="profile-flag" aria-hidden="true">
                  {languageFlag(user.targetLanguage)}
                </span>
              )}
              <strong>{languageName(user?.targetLanguage)}</strong>
              {user?.targetLanguage && isBetaLanguage(user.targetLanguage) && (
                <span className="profile-beta">Beta</span>
              )}
            </div>
          </div>
        </header>
      </section>
      <section className="profile-progress" aria-label="Your progress" aria-busy={progressLoading}>
        <dl className="profile-stats">
          <div className="profile-stat">
            <span className="profile-stat-icon profile-stat-icon--streak">
              <Flame size={21} aria-hidden="true" />
            </span>
            <dt>Day streak</dt>
            <dd>{summary && Number.isFinite(summary.streak) && summary.streak >= 0 ? <CountUp value={summary.streak} /> : summary ? count(summary.streak) : '—'}</dd>
          </div>
          <div className="profile-stat">
            <span className="profile-stat-icon profile-stat-icon--words">
              <BookOpen size={21} aria-hidden="true" />
            </span>
            <dt>Words ready to review</dt>
            <dd>{summary && Number.isFinite(summary.wordsDue) && summary.wordsDue >= 0 ? <CountUp value={summary.wordsDue} /> : summary ? count(summary.wordsDue) : '—'}</dd>
          </div>
          <div className="profile-stat">
            <span className="profile-stat-icon profile-stat-icon--talk">
              <MessageCircle size={21} aria-hidden="true" />
            </span>
            <dt>Time talking</dt>
            <dd>{summary ? formatTalkTime(summary.talkTimeHours) : '—'}</dd>
          </div>
        </dl>
        <p className="profile-progress-note" role={!summary ? 'status' : undefined}>
          {summary
            ? 'Review happens naturally in conversation.'
            : progressLoading
              ? 'Loading your progress…'
              : 'Progress unavailable. Your conversation settings are still here.'}
        </p>
      </section>
      <section className="profile-details" aria-label="Account details">
        <div className="profile-meta">
          {user && (
            <p className="profile-email">
              <Mail size={15} aria-hidden="true" />
              <span>{user.email || 'No email on file'}</span>
            </p>
          )}
          <dl className="profile-facts">
            <div>
              <dt>Native language</dt>
              <dd>
                {user?.nativeLanguage && (
                  <span aria-hidden="true">{languageFlag(user.nativeLanguage)} </span>
                )}
                {languageName(user?.nativeLanguage)}
              </dd>
            </div>
            <div>
              <dt>Self-rated level</dt>
              <dd>{selfRating(user?.proficiencyLevel)}</dd>
            </div>
            <div>
              <dt>Member since</dt>
              <dd>{memberSince(user?.createdAt)}</dd>
            </div>
          </dl>
        </div>
      </section>
    </>
  );
}
