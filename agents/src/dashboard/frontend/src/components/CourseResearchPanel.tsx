// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { Button } from '@heroui/react';
import { BookOpen, Check, Search } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type {
  CourseResearchConfirmation,
  CourseResearchInput,
  CourseResearchPage,
  CourseResearchRecord,
} from '../../../../shared/course-research';
import '../course-research.css';
import { apiFetch } from '../lib/api';

interface Props {
  userId: string;
  language: string;
  sourceId?: string;
}

const STATUS_LABELS = {
  queued: 'Research queued',
  researching: 'Research in progress',
  needs_input: 'A little more information',
  ready: 'Review your course coverage',
  confirmed: 'Coverage confirmed',
  failed: 'Research could not finish',
};
const isPending = (record: CourseResearchRecord | null) =>
  record?.status === 'queued' || record?.status === 'researching';
const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'Could not reach course research. Please try again.';

class ResearchRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

// An appended page must not replace an already displayed evidence snapshot.
function appendRecords(existing: CourseResearchRecord[], incoming: CourseResearchRecord[]) {
  const ids = new Set(existing.map((item) => item.id));
  return [
    ...existing,
    ...incoming.filter((item) => {
      if (ids.has(item.id)) return false;
      ids.add(item.id);
      return true;
    }),
  ];
}

async function request<T>(path: string, signal: AbortSignal, body?: unknown): Promise<T> {
  const response = await apiFetch(path, {
    signal,
    ...(body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok)
    throw new ResearchRequestError(
      data?.error || `Course research is unavailable (${response.status}). Try again.`,
      response.status,
    );
  if (!data) throw new Error('Course research returned an empty response. Try again.');
  return data as T;
}

function supportedIds(record: CourseResearchRecord): string[] {
  return record.coverage
    .filter(
      (item) =>
        item.citationIds.length > 0 &&
        item.citationIds.every((id) =>
          record.citations.some((citation) => citation.id === id && citation.excerpt.trim()),
        ),
    )
    .map((item) => item.id);
}

function citationUrl(value: string | null): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

// A scope change remounts all local drafts and aborts every in-flight request.
// Account identity is a UI boundary only; the API uses the authenticated session.
export default function CourseResearchPanel(props: Props) {
  return (
    <ResearchSession
      key={JSON.stringify([props.userId, props.language, props.sourceId])}
      {...props}
    />
  );
}

function ResearchSession({ userId, language, sourceId }: Props) {
  const headingId = useId();
  const [items, setItems] = useState<CourseResearchRecord[]>([]);
  const [record, setRecord] = useState<CourseResearchRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [pollAttempt, setPollAttempt] = useState(0);
  const [error, setError] = useState('');
  const [pollError, setPollError] = useState('');
  const [pageError, setPageError] = useState('');
  const [nextCursor, setNextCursor] = useState<string>();
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [editing, setEditing] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [earlierDraft, setEarlierDraft] = useState<{ note: string; labels: string[] } | null>(null);
  const [form, setForm] = useState({
    institution: '',
    courseCodes: '',
    term: '',
    syllabusUrl: '',
    syllabusText: '',
  });
  const mutation = useRef<AbortController | null>(null);
  const pollRequest = useRef<AbortController | null>(null);
  const pageRequest = useRef<AbortController | null>(null);
  const loadedCursors = useRef(new Set<string>());
  const selectionRef = useRef<HTMLHeadingElement>(null);

  const belongsHere = useCallback(
    (item: CourseResearchRecord) =>
      item.input.language === language && (item.input.sourceId ?? undefined) === sourceId,
    [language, sourceId],
  );

  const openRecord = useCallback((item: CourseResearchRecord | null, preserveReview = false) => {
    pollRequest.current?.abort();
    setRecord(item);
    if (!preserveReview) {
      setSelected(
        item ? (item.status === 'confirmed' ? item.selectedCoverageIds : supportedIds(item)) : [],
      );
      setNote(item?.learnerNote ?? '');
      setConflict(false);
      setEarlierDraft(null);
    }
    setForm({
      institution: item?.input.institution ?? '',
      courseCodes: item?.input.courseCodes.join(', ') ?? '',
      term: item?.input.term ?? '',
      syllabusUrl: item?.input.syllabusUrl ?? '',
      syllabusText: item?.input.syllabusText ?? '',
    });
    setEditing(false);
    setError('');
    setPollError('');
  }, []);

  const receive = useCallback(
    (item: CourseResearchRecord, requireSelection = false) => {
      if (!belongsHere(item))
        throw new Error(
          'This result belongs to another language or material. Reopen your background.',
        );
      setItems((previous) => [item, ...previous.filter((existing) => existing.id !== item.id)]);
      setRecord(item);
      if (!isPending(item)) {
        setSelected(
          requireSelection
            ? []
            : item.status === 'confirmed'
              ? item.selectedCoverageIds
              : supportedIds(item),
        );
        setNote(requireSelection ? '' : item.learnerNote);
      }
    },
    [belongsHere],
  );

  useEffect(() => {
    const controller = new AbortController();
    pageRequest.current?.abort();
    pageRequest.current = null;
    setLoadingOlder(false);
    setLoading(true);
    setError('');
    setPageError('');
    setNextCursor(undefined);
    loadedCursors.current.clear();
    const query = new URLSearchParams({ language });
    if (sourceId) query.set('sourceId', sourceId);
    void request<CourseResearchPage>(`/api/course-research?${query}`, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        const scoped = appendRecords([], data.items.filter(belongsHere));
        setItems(scoped);
        setNextCursor(data.nextCursor);
        openRecord(scoped[0] ?? null);
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(errorMessage(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [language, sourceId, userId, loadAttempt, belongsHere, openRecord]);

  useEffect(
    () => () => {
      mutation.current?.abort();
      pageRequest.current?.abort();
    },
    [],
  );

  // Poll only server-owned job states. No simulated progress or completion timer.
  useEffect(() => {
    if (!record || !isPending(record) || busy || editing || conflict) return;
    const controller = new AbortController();
    pollRequest.current = controller;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await request<CourseResearchRecord>(
          `/api/course-research/${encodeURIComponent(record.id)}`,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        receive(next, earlierDraft !== null);
        setPollError('');
        if (isPending(next)) timer = setTimeout(poll, 1800);
      } catch (reason) {
        if (!controller.signal.aborted) setPollError(errorMessage(reason));
      }
    };
    timer = setTimeout(poll, 1800);
    return () => {
      controller.abort();
      clearTimeout(timer);
      if (pollRequest.current === controller) pollRequest.current = null;
    };
  }, [record?.id, record?.status, pollAttempt, receive, busy, editing, conflict, earlierDraft]);

  const loadOlder = async () => {
    if (!nextCursor || pageRequest.current) return;
    const cursor = nextCursor;
    const controller = new AbortController();
    pageRequest.current = controller;
    setLoadingOlder(true);
    setPageError('');
    const query = new URLSearchParams({ language });
    if (sourceId) query.set('sourceId', sourceId);
    query.set('cursor', cursor);
    try {
      const page = await request<CourseResearchPage>(
        `/api/course-research?${query}`,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setItems((previous) => appendRecords(previous, page.items.filter(belongsHere)));
      loadedCursors.current.add(cursor);
      if (page.nextCursor && loadedCursors.current.has(page.nextCursor)) {
        setNextCursor(undefined);
        setPageError(
          'Older history repeated a page. Close and reopen this panel to reload history.',
        );
      } else setNextCursor(page.nextCursor);
    } catch (reason) {
      if (!controller.signal.aborted) setPageError(errorMessage(reason));
    } finally {
      if (!controller.signal.aborted) setLoadingOlder(false);
      if (pageRequest.current === controller) pageRequest.current = null;
    }
  };

  const reloadEvidence = async () => {
    if (!record || mutation.current) return;
    pollRequest.current?.abort();
    const controller = new AbortController();
    mutation.current = controller;
    setBusy(true);
    setError('');
    try {
      const latest = await request<CourseResearchRecord>(
        `/api/course-research/${encodeURIComponent(record.id)}`,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      receive(latest, true);
      // The previous draft remains separately visible. No selection or note is
      // carried onto new evidence, even when coverage IDs happen to be reused.
      setSelected([]);
      setNote('');
      setForm({
        institution: latest.input.institution,
        courseCodes: latest.input.courseCodes.join(', '),
        term: latest.input.term ?? '',
        syllabusUrl: latest.input.syllabusUrl ?? '',
        syllabusText: latest.input.syllabusText ?? '',
      });
      setConflict(false);
      setEditing(false);
      selectionRef.current?.focus();
    } catch (reason) {
      if (!controller.signal.aborted) setError(errorMessage(reason));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      if (mutation.current === controller) mutation.current = null;
    }
  };

  const mutate = async (path: string, body: unknown, focusResult = false) => {
    if (mutation.current) return;
    // A retry can keep the same id/status. Invalidate its older status read
    // synchronously, before it can overwrite the response to this mutation.
    pollRequest.current?.abort();
    const controller = new AbortController();
    mutation.current = controller;
    setBusy(true);
    setError('');
    try {
      const next = await request<CourseResearchRecord>(path, controller.signal, body);
      if (controller.signal.aborted) return;
      receive(next, !focusResult && earlierDraft !== null);
      setEditing(false);
      setConflict(false);
      if (focusResult) setEarlierDraft(null);
      if (focusResult) selectionRef.current?.focus();
    } catch (reason) {
      if (!controller.signal.aborted) {
        setError(errorMessage(reason));
        if (focusResult && reason instanceof ResearchRequestError && reason.status === 409) {
          setConflict(true);
          setEarlierDraft({
            note,
            labels:
              record?.coverage
                .filter((item) => selected.includes(item.id))
                .map((item) => item.label) ?? [],
          });
        }
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      if (mutation.current === controller) mutation.current = null;
    }
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const courseCodes = form.courseCodes
      .split(/[,;\n]+/)
      .map((code) => code.trim())
      .filter(Boolean);
    if (!form.institution.trim() || !courseCodes.length) {
      setError('Add an institution and at least one course code.');
      return;
    }
    // Empty strings on retry explicitly clear an earlier optional value.
    const details = {
      institution: form.institution.trim(),
      courseCodes,
      ...(record || form.term.trim() ? { term: form.term.trim() } : {}),
      ...(record || form.syllabusUrl.trim() ? { syllabusUrl: form.syllabusUrl.trim() } : {}),
      ...(record || form.syllabusText.trim() ? { syllabusText: form.syllabusText.trim() } : {}),
    };
    const input: CourseResearchInput = { language, ...details, ...(sourceId ? { sourceId } : {}) };
    void mutate(
      record
        ? `/api/course-research/${encodeURIComponent(record.id)}/retry`
        : '/api/course-research',
      record ? details : input,
    );
  };

  const reviewable = record?.status === 'ready' || record?.status === 'confirmed';
  const showForm =
    !record || editing || record.status === 'needs_input' || record.status === 'failed';
  const allowedIds = record ? supportedIds(record) : [];
  const validSelection = selected.filter((id) => allowedIds.includes(id));

  const confirmCoverage = () => {
    if (!record || !reviewable || editing || conflict || busy || !record.revision) return;
    // Use only the rendered record, never a list/poll cache or updatedAt. On
    // transport failure it remains unchanged, allowing an identical retry.
    const confirmation: CourseResearchConfirmation = {
      expectedRevision: record.revision,
      selectedCoverageIds: validSelection,
      learnerNote: note,
    };
    void mutate(
      `/api/course-research/${encodeURIComponent(record.id)}/confirm`,
      confirmation,
      true,
    );
  };

  return (
    <section className="course-research" aria-labelledby={headingId}>
      <div className="research-intro">
        <BookOpen size={20} aria-hidden="true" />
        <div>
          <h3 id={headingId}>Find it from my courses</h3>
          <p>
            {sourceId
              ? 'Find course coverage and compare it with this material.'
              : 'Bring your past courses into your next conversation. No textbook needed.'}
          </p>
        </div>
      </div>
      <p className="research-help">
        We look for public syllabi. You review the evidence before saving any coverage. Course
        exposure is background, not a measured level.
      </p>

      {loading ? (
        <div className="research-loading" role="status">
          <span className="research-skeleton" aria-hidden="true" />
          Loading saved course history…
        </div>
      ) : (
        <>
          {items.length > 0 && (
            <div className="research-history">
              <label className="research-field">
                <span>Saved course research</span>
                <select
                  value={record?.id ?? ''}
                  disabled={busy}
                  onChange={(event) =>
                    openRecord(items.find((item) => item.id === event.target.value) ?? null)
                  }
                >
                  <option value="">New courses</option>
                  {items.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.input.courseCodes.join(', ')} · {item.input.institution}
                      {item.input.term ? ` · ${item.input.term}` : ''} ·{' '}
                      {STATUS_LABELS[item.status]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          {nextCursor && (
            <Button
              variant="secondary"
              isDisabled={loadingOlder}
              isPending={loadingOlder}
              onPress={() => void loadOlder()}
            >
              Load older research
            </Button>
          )}
          {loadingOlder && <p role="status">Loading older research…</p>}
          {pageError && (
            <p className="research-error" role="alert">
              {pageError}
            </p>
          )}
          {record && (
            <>
              <div className="research-status" role="status" aria-live="polite" aria-atomic="true">
                {record.status === 'confirmed' ? (
                  <Check size={18} aria-hidden="true" />
                ) : (
                  <Search size={18} aria-hidden="true" />
                )}
                <div>
                  <h4 ref={selectionRef} tabIndex={-1}>
                    {STATUS_LABELS[record.status]}
                  </h4>
                  <p>{record.stage}</p>
                </div>
              </div>
              {isPending(record) && (
                <p className="research-help">
                  You can close this and keep talking. Reopen your background or this material in
                  Library to check the result.
                </p>
              )}
              {record.error && (
                <p className="research-error" role="alert">
                  {record.error}
                </p>
              )}
              {record.questions.length > 0 && (
                <ul className="research-questions">
                  {record.questions.map((question, index) => (
                    <li key={index}>{question}</li>
                  ))}
                </ul>
              )}
              {record.uncertainties.length > 0 && (
                <aside className="research-uncertainties" aria-label="Uncertainties">
                  <strong>What is still uncertain</strong>
                  <ul>
                    {record.uncertainties.map((uncertainty, index) => (
                      <li key={index}>{uncertainty}</li>
                    ))}
                  </ul>
                </aside>
              )}
            </>
          )}
          {pollError && (
            <div className="research-error" role="alert">
              <p>{pollError}</p>
              <Button
                variant="secondary"
                onPress={() => {
                  setPollError('');
                  setPollAttempt((attempt) => attempt + 1);
                }}
              >
                Check status again
              </Button>
            </div>
          )}

          {conflict && (
            <div className="research-conflict" role="alert">
              <p>
                The evidence changed. Reload and review it before confirming again. Your earlier
                draft is kept below.
              </p>
              <Button
                variant="secondary"
                isDisabled={busy}
                isPending={busy}
                onPress={() => void reloadEvidence()}
              >
                Reload and review latest evidence
              </Button>
            </div>
          )}
          {earlierDraft && (
            <aside
              className="research-draft"
              aria-label="Earlier draft, not applied to latest evidence"
            >
              <strong>Your earlier draft · not applied</strong>
              <p>
                Earlier selection:{' '}
                {earlierDraft.labels.length ? earlierDraft.labels.join('; ') : 'None'}.
              </p>
              <label className="research-field">
                <span>Your earlier note (not applied)</span>
                <textarea rows={3} value={earlierDraft.note} readOnly />
              </label>
              <p className="research-help">
                Review the latest sources and choose coverage again. You can copy your earlier note
                if it still applies.
              </p>
            </aside>
          )}

          {showForm && (
            <form onSubmit={submit} className="research-form">
              <fieldset disabled={busy}>
                <legend className="sr-only">Course details</legend>
                <label className="research-field">
                  <span>Institution</span>
                  <input
                    required
                    maxLength={240}
                    autoComplete="organization"
                    value={form.institution}
                    onChange={(event) => setForm({ ...form, institution: event.target.value })}
                    placeholder="University or school name"
                  />
                </label>
                <div className="research-form-row">
                  <label className="research-field">
                    <span>Course codes</span>
                    <input
                      required
                      maxLength={600}
                      value={form.courseCodes}
                      onChange={(event) => setForm({ ...form, courseCodes: event.target.value })}
                      placeholder="e.g. SPAN 101, SPAN 102"
                      aria-describedby={`${headingId}-codes`}
                    />
                  </label>
                  <label className="research-field">
                    <span>Term (optional)</span>
                    <input
                      maxLength={160}
                      value={form.term}
                      onChange={(event) => setForm({ ...form, term: event.target.value })}
                      placeholder="e.g. Fall 2024"
                    />
                  </label>
                </div>
                <p className="research-help" id={`${headingId}-codes`}>
                  Separate course codes with commas. The term helps us check the right syllabus.
                </p>
                <details
                  className="research-fallback"
                  open={
                    record?.status === 'needs_input' || record?.status === 'failed' || undefined
                  }
                >
                  <summary>Have a syllabus? Add a link or paste text</summary>
                  <p className="research-help">
                    Useful if public search cannot find your course. Use a public HTTPS link or
                    paste the relevant syllabus text.
                  </p>
                  <label className="research-field">
                    <span>Syllabus URL (optional)</span>
                    <input
                      type="url"
                      pattern="https://.*"
                      title="Use a public HTTPS syllabus URL"
                      value={form.syllabusUrl}
                      onChange={(event) => setForm({ ...form, syllabusUrl: event.target.value })}
                      placeholder="https://…"
                    />
                  </label>
                  <label className="research-field">
                    <span>Syllabus text (optional)</span>
                    <textarea
                      rows={5}
                      value={form.syllabusText}
                      onChange={(event) => setForm({ ...form, syllabusText: event.target.value })}
                      placeholder="Course topics, readings, dates, or weekly schedule"
                    />
                  </label>
                </details>
              </fieldset>
              <Button type="submit" isPending={busy} isDisabled={busy}>
                {busy ? 'Sending…' : record ? 'Retry research' : 'Find course coverage'}
              </Button>
              {record && editing && (
                <Button variant="ghost" isDisabled={busy} onPress={() => openRecord(record, true)}>
                  Cancel update
                </Button>
              )}
              {record && (
                <p className="research-help">
                  Researching again replaces the proposed coverage. Review and confirm the new
                  result.
                </p>
              )}
            </form>
          )}

          {record && reviewable && !editing && (
            <div className="research-review">
              <p>{record.summary}</p>
              <fieldset disabled={busy || conflict} className="research-coverage">
                <legend>Select what you actually studied</legend>
                {record.coverage.length === 0 && (
                  <p className="research-help">
                    No supported coverage was found. You can confirm an empty selection or update
                    the syllabus.
                  </p>
                )}
                {record.coverage.map((item) => {
                  const supported = allowedIds.includes(item.id);
                  return (
                    <div key={item.id} className="research-coverage-item">
                      <label>
                        <input
                          type="checkbox"
                          aria-label={item.label}
                          checked={validSelection.includes(item.id)}
                          disabled={!supported || busy || conflict}
                          onChange={(event) =>
                            setSelected((previous) =>
                              event.target.checked
                                ? [...previous, item.id]
                                : previous.filter((id) => id !== item.id),
                            )
                          }
                        />
                        <span>
                          <strong>{item.label}</strong>
                          <span className="research-confidence">{item.confidence} confidence</span>
                        </span>
                      </label>
                      <p>{item.description}</p>
                      <p className="research-help">
                        {supported
                          ? `Evidence: ${item.citationIds.map((id) => record.citations.find((citation) => citation.id === id)?.title).join('; ')}`
                          : 'No supporting citation — unavailable for confirmation.'}
                      </p>
                      {sourceId && (
                        <p className="research-help">
                          {item.chunkIds.length
                            ? 'Matched to this material'
                            : 'No section match in this material'}
                        </p>
                      )}
                    </div>
                  );
                })}
              </fieldset>
              <details className="research-sources" open={earlierDraft ? true : undefined}>
                <summary>Sources ({record.citations.length})</summary>
                {record.citations.map((citation) => (
                  <figure key={citation.id}>
                    <figcaption>
                      {citationUrl(citation.url) ? (
                        <a
                          href={citationUrl(citation.url)}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {citation.title}
                        </a>
                      ) : (
                        <strong>{citation.title}</strong>
                      )}
                    </figcaption>
                    <blockquote>{citation.excerpt}</blockquote>
                    <p className="research-help">
                      {citation.url ? 'Retrieved' : 'Provided syllabus'} ·{' '}
                      {citation.retrievedAt.slice(0, 10)}
                    </p>
                  </figure>
                ))}
              </details>
              <label className="research-field">
                <span>Corrections or context (optional)</span>
                <textarea
                  rows={3}
                  value={note}
                  disabled={busy || conflict}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder="What did you skip, forget, or study elsewhere?"
                />
              </label>
              <p className="research-help">
                {validSelection.length} selected. It is fine to select none. This saves course
                exposure; it does not mark material complete or calibrate your level.
              </p>
              <Button
                isDisabled={busy || conflict || !record.revision}
                isPending={busy}
                onPress={confirmCoverage}
              >
                {record.status === 'confirmed'
                  ? 'Save confirmation changes'
                  : 'Confirm selected coverage'}
              </Button>
            </div>
          )}
          {record && !showForm && (
            <Button
              variant="ghost"
              isDisabled={busy || conflict}
              onPress={() => {
                pollRequest.current?.abort();
                setEditing(true);
              }}
            >
              Update course or syllabus
            </Button>
          )}
          {error && (
            <div className="research-error" role="alert">
              <p>{error}</p>
              {!record && (
                <Button
                  variant="secondary"
                  isDisabled={busy}
                  onPress={() => setLoadAttempt((attempt) => attempt + 1)}
                >
                  Reload saved history
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
