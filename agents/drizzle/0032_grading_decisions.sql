-- Per-word grading decision log: for EVERY lexeme the processor returns, what the pipeline decided and why
-- (graded, exposure, display-only, or dropped at which gate), with the exact context the decision saw.
-- Additive; nothing reads it except tools and the dashboard admin. Written only when LINGLANG_GRADING_DECISION_LOG=1.
-- Contains learner text (like call_review_turns); removed with the account (lib/account-delete.ts).
-- Rollback: DROP TABLE grading_decisions;
CREATE TABLE IF NOT EXISTS grading_decisions (
  id uuid PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  user_id text NOT NULL,
  session_id text,
  turn_seq integer,
  lexeme_index integer NOT NULL,
  target_iso text,
  native_iso text,
  provenance text,
  modality text,
  transcript_verification text,
  -- what the processor said about the word (lemma, form, pos, language, performance, tutorForm, namePhrase, ...)
  item jsonb NOT NULL,
  learner_text text,
  tutor_recent_text text,
  prior_learner_texts jsonb,
  -- the code qualifier's verdict
  q_action text,
  q_reason text,
  q_recycled boolean,
  q_grade_as text,
  q_structured_error boolean,
  -- ordered pipeline notes: qualifier_display, dedupe, dictionary_gate, echo_gate, echo_cap, grade_null, ...
  stages jsonb NOT NULL DEFAULT '[]'::jsonb,
  tracking text,
  -- the FSRS outcome when a review was written (grade, old/new state, before/after receipt)
  graded boolean NOT NULL DEFAULT false,
  grade integer,
  fsrs jsonb,
  -- decision-model verdict, shadow only (null unless LINGLANG_DECISION_CRITERIA_SHADOW=1): model, ms, cost, answers, rule version
  dm jsonb,
  dm_would_block boolean,
  build text,
  flags jsonb
);
CREATE INDEX IF NOT EXISTS grading_decisions_user_created ON grading_decisions (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS grading_decisions_session_turn ON grading_decisions (session_id, turn_seq);
CREATE INDEX IF NOT EXISTS grading_decisions_created ON grading_decisions (created_at);
