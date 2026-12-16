import React from 'react';

/**
 * What the tutor has picked up about how this learner likes to be taught
 * (the planner's inferred preferences), shown so the learner can see it and
 * remove it. Explicit choices are edited in the form above and always outrank
 * these.
 */
const LABELS: Record<string, string> = {
  tone: 'Tone',
  correctionStyle: 'Corrections',
  teachingMode: 'Teaching mode',
  extraInstructions: 'Requests',
  personaOverride: 'Persona',
  positivity: 'Praise',
  responseLength: 'Reply length',
  feedbackGuidance: 'Feedback',
  tutorName: 'Tutor name',
  voice: 'Voice',
};

export function observedEntries(observed: Record<string, unknown> | null | undefined): [string, string][] {
  return Object.entries(observed ?? {})
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim() !== '')
    .map(([key, value]) => [key, value.trim()]);
}

export function ObservedStyle({
  observed,
  busy,
  onForget,
}: {
  observed: Record<string, unknown> | null | undefined;
  busy: boolean;
  onForget: (keys: string[]) => void;
}) {
  const entries = observedEntries(observed);
  if (entries.length === 0) return null;
  return (
    <div className="settings-observed" role="group" aria-label="Picked up from your calls">
      <h3>Picked up from your calls</h3>
      <p>
        The tutor noted these from how you talk with it. Your own choices above always win. Remove anything you
        don&apos;t want.
      </p>
      <ul>
        {entries.map(([key, value]) => {
          const text = `${LABELS[key] || key}: ${value}`;
          return (
            <li key={key}>
              <span>{text}</span>
              <button className="btn-text" disabled={busy} aria-label={`Remove ${text}`} onClick={() => onForget([key])}>
                Remove
              </button>
            </li>
          );
        })}
      </ul>
      {entries.length > 1 && (
        <button className="btn-text" disabled={busy} onClick={() => onForget(entries.map(([key]) => key))}>
          Remove all
        </button>
      )}
    </div>
  );
}
