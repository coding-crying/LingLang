// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { Button, Input, Label, Modal, TextField } from '@heroui/react';
import { useEffect, useRef, useState } from 'react';
import '../course-research.css';
import { apiFetch } from '../lib/api';
import CourseResearchPanel from './CourseResearchPanel';

interface ProfileQuestion {
  id: string;
  label: string;
  spoken: string;
  type: 'enum' | 'position' | 'boolean' | 'text';
  options?: { value: string; label: string }[];
  required: boolean;
}
interface ProfileState {
  title: string;
  kind: string;
  chunkCount: number;
  sections?: { id: string; title: string; chunkIds: string[] }[];
  status: 'needed' | 'complete' | 'skipped';
  experienceIntake?: 'course_research' | 'legacy_profile' | 'optional';
  needsProfile?: boolean;
  hasCourseResearch?: boolean;
  answers: Record<string, unknown>;
  questions: ProfileQuestion[];
  missing: string[];
  next: ProfileQuestion | null;
  manualNext: ProfileQuestion | null;
}
interface Props {
  sourceId: string | null;
  userId: string;
  language: string;
  isOpen: boolean;
  onClose: () => void;
  onCompleted: () => void;
}
type ProfileSaveResponse = Partial<Pick<ProfileState, 'status' | 'next' | 'manualNext'>> & {
  error?: string;
};

export default function ContentProfileSheet({ isOpen, sourceId, ...props }: Props) {
  return isOpen && sourceId ? (
    <ProfileSession
      key={JSON.stringify([props.userId, props.language, sourceId])}
      sourceId={sourceId}
      {...props}
    />
  ) : null;
}

function ProfileSession({
  sourceId,
  userId,
  language,
  onClose,
  onCompleted,
}: Omit<Props, 'isOpen' | 'sourceId'> & { sourceId: string }) {
  const [state, setState] = useState<ProfileState | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [sectionId, setSectionId] = useState('');
  const [textInput, setTextInput] = useState('');
  const [mode, setMode] = useState<'auto' | 'research' | 'manual'>('auto');
  const research = mode === 'research';
  const [attempt, setAttempt] = useState(0);
  const mutation = useRef<AbortController | null>(null);
  const questionHeading = useRef<HTMLHeadingElement>(null);
  const readiness = useRef<string | undefined>(undefined);
  const path = `/api/content-sources/${encodeURIComponent(sourceId)}/profile`;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void apiFetch(path, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok)
          throw new Error(
            'Could not load learning details. If this is a new upload, it may still be processing.',
          );
        const data: ProfileState = await response.json();
        if (!controller.signal.aborted) {
          setState(data);
          readiness.current = data.experienceIntake;
          setMode((current) =>
            current === 'auto'
              ? data.hasCourseResearch || data.experienceIntake === 'course_research'
                ? 'research'
                : 'manual'
              : current,
          );
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted)
          setError(reason instanceof Error ? reason.message : 'Could not load learning details.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [path, attempt]);
  // The research panel owns its mutations. Re-read server readiness while it
  // is open, including confirmation edits/retries; never PUT legacy answers
  // or treat an unconfirmed research result as completed intake.
  useEffect(() => {
    if (!research) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const response = await apiFetch(path, { signal: controller.signal });
        if (!response.ok)
          throw new Error('Could not refresh learning details. Reopen to try again.');
        const data: ProfileState = await response.json();
        if (controller.signal.aborted) return;
        setState(data);
        if (readiness.current !== data.experienceIntake) {
          readiness.current = data.experienceIntake;
          onCompleted();
        }
      } catch (reason) {
        if (!controller.signal.aborted)
          setError(
            reason instanceof Error ? reason.message : 'Could not refresh learning details.',
          );
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void refresh(), 2000);
      }
    };
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [research, path, onCompleted]);
  useEffect(() => () => mutation.current?.abort(), []);
  useEffect(() => {
    if (state) questionHeading.current?.focus();
  }, [state?.next?.id, state?.manualNext?.id, research]);

  const save = async (body: { answers?: Record<string, unknown>; skip?: boolean }) => {
    if (mutation.current) return;
    const controller = new AbortController();
    mutation.current = controller;
    setSaving(true);
    setError('');
    try {
      const response = await apiFetch(path, {
        method: 'PUT',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const result: ProfileSaveResponse = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'That did not save — try again.');
      if (controller.signal.aborted) return;
      setSectionId('');
      setTextInput('');
      const next = mode === 'manual' ? (result.manualNext ?? result.next) : result.next;
      if (body.skip || !next || result.status === 'skipped') {
        onCompleted();
        onClose();
      } else {
        setState(null);
        setAttempt((value) => value + 1);
      }
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(reason instanceof Error ? reason.message : 'That did not save — try again.');
    } finally {
      if (!controller.signal.aborted) setSaving(false);
      if (mutation.current === controller) mutation.current = null;
    }
  };
  const answer = (questionId: string, value: unknown) =>
    void save({ answers: { [questionId]: value } });
  const question = mode === 'manual' ? (state?.manualNext ?? state?.next) : state?.next;
  const sections = state?.sections ?? [];

  return (
    <Modal.Backdrop isOpen onOpenChange={(open) => !open && onClose()}>
      <Modal.Container placement="auto">
        <Modal.Dialog className="background-dialog content-profile-dialog">
          <Modal.CloseTrigger />
          <Modal.Header>
            <span className="dialog-eyebrow">YOUR MATERIAL</span>
            <Modal.Heading>{state?.title ?? 'Learning details'}</Modal.Heading>
            <p className="research-help">
              Choose a starting point, or find your course history. You can return to these details
              from Library.
            </p>
          </Modal.Header>
          <Modal.Body>
            {error && (
              <div role="alert" className="research-error">
                <p>{error}</p>
                {!state && (
                  <Button variant="secondary" onPress={() => setAttempt((value) => value + 1)}>
                    Retry learning details
                  </Button>
                )}
              </div>
            )}
            {!state && loading ? (
              <div className="research-loading" role="status">
                <span className="research-skeleton" aria-hidden="true" />
                Loading learning details…
              </div>
            ) : !state ? (
              <p className="research-help">
                Learning details have not loaded. Retry or come back later.
              </p>
            ) : (
              <>
                {state.kind === 'textbook' && (
                  <div className="profile-research-choice">
                    <Button
                      variant="secondary"
                      isDisabled={saving}
                      onPress={() => setMode(research ? 'manual' : 'research')}
                      aria-expanded={research}
                    >
                      {research ? 'Choose a section instead' : 'Find it from my courses'}
                    </Button>
                    {!research && (
                      <p className="research-help">
                        Remember the course, but not the chapter? Start with its institution and
                        course code.
                      </p>
                    )}
                  </div>
                )}
                {research ? (
                  <CourseResearchPanel userId={userId} language={language} sourceId={sourceId} />
                ) : !question ? (
                  <p className="research-help">
                    Learning details saved. Course history can be added or revised above.
                  </p>
                ) : (
                  <div className="profile-question">
                    <h3 ref={questionHeading} tabIndex={-1}>
                      {question.label}
                    </h3>
                    {question.type === 'enum' && (
                      <div className="profile-options">
                        {question.options?.map((option) => (
                          <Button
                            key={option.value}
                            variant="secondary"
                            isDisabled={saving}
                            onPress={() => answer(question.id, option.value)}
                          >
                            {option.label}
                          </Button>
                        ))}
                      </div>
                    )}
                    {question.type === 'boolean' && (
                      <div className="background-actions">
                        <Button
                          variant="secondary"
                          isDisabled={saving}
                          onPress={() => answer(question.id, true)}
                        >
                          Yes
                        </Button>
                        <Button
                          variant="secondary"
                          isDisabled={saving}
                          onPress={() => answer(question.id, false)}
                        >
                          No
                        </Button>
                      </div>
                    )}
                    {question.type === 'position' && (
                      <div className="profile-position">
                        {sections.length ? (
                          <>
                            <label className="research-field">
                              <span>Last chapter or section studied</span>
                              <select
                                value={sectionId}
                                disabled={saving}
                                onChange={(event) => setSectionId(event.target.value)}
                              >
                                <option value="">Choose a section</option>
                                {sections.map((section) => (
                                  <option key={section.id} value={section.id}>
                                    {section.title}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <p className="research-help">
                              This marks everything through the selected section as previously
                              studied. Use course research for topics studied out of order.
                            </p>
                            <Button
                              isDisabled={
                                saving || !sections.some((section) => section.id === sectionId)
                              }
                              isPending={saving}
                              onPress={() => answer(question.id, { sectionId })}
                            >
                              Save starting point
                            </Button>
                          </>
                        ) : (
                          <p className="research-help">
                            Chapter and section titles are not available yet.
                          </p>
                        )}
                        <div className="background-actions">
                          <Button
                            variant="secondary"
                            isDisabled={saving}
                            onPress={() => answer(question.id, 'none')}
                          >
                            Just starting
                          </Button>
                          <Button
                            variant="secondary"
                            isDisabled={saving}
                            onPress={() => answer(question.id, 'all')}
                          >
                            Studied all of it
                          </Button>
                        </div>
                        <p className="research-help">Unsure? Choose Later and keep talking.</p>
                      </div>
                    )}
                    {question.type === 'text' && (
                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          answer(question.id, textInput.trim());
                        }}
                      >
                        <TextField value={textInput} onChange={setTextInput} isDisabled={saving}>
                          <Label>{question.label}</Label>
                          <Input placeholder="A sentence is plenty" />
                        </TextField>
                        <Button
                          type="submit"
                          isDisabled={saving || (question.required && !textInput.trim())}
                        >
                          Save
                        </Button>
                      </form>
                    )}
                  </div>
                )}
              </>
            )}
          </Modal.Body>
          <Modal.Footer>
            {!research && question && (
              <Button variant="ghost" isDisabled={saving} onPress={() => void save({ skip: true })}>
                Use default details
              </Button>
            )}
            <Button variant="secondary" onPress={onClose}>
              Later
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
