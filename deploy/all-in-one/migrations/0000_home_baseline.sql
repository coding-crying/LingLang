-- LingLang Home baseline schema (0000). Generated 2026-11-29 from agents/src/db/schema.ts (drizzle-kit push)
-- + agents/src/lib/pipecat-session-schema.sql + agents/drizzle/0020..0031 (raw-SQL tables not in schema.ts).
-- Regenerate only via deploy/all-in-one/test_migrations.py --regenerate-baseline; never edit by hand.
--
-- PostgreSQL database dump
--



SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: vector; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;


--
-- Name: course_research_json_string_bytes(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.course_research_json_string_bytes(value text) RETURNS integer
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$ SELECT octet_length(to_json(value)::text) $$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: active_goals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.active_goals (
    id integer NOT NULL,
    user_id text NOT NULL,
    language_code text,
    type text NOT NULL,
    target_id text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    priority integer DEFAULT 5 NOT NULL,
    grammar_context text,
    pattern text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: active_goals_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.active_goals ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.active_goals_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: call_review_observations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.call_review_observations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    review_id uuid NOT NULL,
    turn_id text NOT NULL,
    lemma text NOT NULL,
    form text NOT NULL,
    language text NOT NULL,
    kind text NOT NULL,
    assistance text NOT NULL,
    outcome text NOT NULL,
    error_domain text NOT NULL,
    pattern text,
    ambiguity text,
    evidence jsonb NOT NULL,
    heard text NOT NULL,
    occurred_at timestamp with time zone NOT NULL
);


--
-- Name: call_review_turns; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.call_review_turns (
    review_id uuid NOT NULL,
    turn_id text NOT NULL,
    role text NOT NULL,
    heard text,
    text text NOT NULL,
    sources jsonb,
    occurred_at timestamp with time zone NOT NULL,
    CONSTRAINT call_review_turns_heard_check CHECK ((heard = ANY (ARRAY['agreed'::text, 'reheard'::text, 'reconciled'::text, 'single'::text, 'unusable'::text]))),
    CONSTRAINT call_review_turns_role_check CHECK ((role = ANY (ARRAY['tutor'::text, 'learner'::text])))
);


--
-- Name: call_reviews; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.call_reviews (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    session_id text NOT NULL,
    language text NOT NULL,
    status text NOT NULL,
    contract_version text NOT NULL,
    model text,
    digest jsonb NOT NULL,
    turn_count integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT call_reviews_status_check CHECK ((status = ANY (ARRAY['ok'::text, 'partial'::text, 'empty'::text, 'error'::text])))
);


--
-- Name: chunk_lexemes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chunk_lexemes (
    chunk_id text NOT NULL,
    lexeme_id text NOT NULL,
    salience real DEFAULT 0.5 NOT NULL
);


--
-- Name: content_chunks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.content_chunks (
    id text NOT NULL,
    source_id text NOT NULL,
    ord integer NOT NULL,
    parent_title text,
    title text NOT NULL,
    body text NOT NULL,
    summary text,
    card text,
    grammar_points text,
    difficulty text,
    start_sec real,
    end_sec real,
    embedding public.vector(1024),
    distilled_at timestamp with time zone
);


--
-- Name: content_sources; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.content_sources (
    id text NOT NULL,
    owner_id text,
    language text NOT NULL,
    kind text NOT NULL,
    title text NOT NULL,
    original_ref text,
    status text DEFAULT 'uploaded'::text NOT NULL,
    ingest_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: conversation_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.conversation_events (
    seq bigint NOT NULL,
    id text NOT NULL,
    user_id text NOT NULL,
    session_id text NOT NULL,
    turn_id text NOT NULL,
    role text NOT NULL,
    language text NOT NULL,
    occurred_at timestamp with time zone NOT NULL,
    captured_at timestamp with time zone NOT NULL,
    status text NOT NULL,
    payload jsonb NOT NULL,
    recorded_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT conversation_events_role_check CHECK ((role = ANY (ARRAY['learner'::text, 'tutor'::text]))),
    CONSTRAINT conversation_events_status_check CHECK ((status = ANY (ARRAY['final'::text, 'corrected'::text, 'rejected'::text])))
);


--
-- Name: conversation_events_seq_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.conversation_events_seq_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: conversation_events_seq_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.conversation_events_seq_seq OWNED BY public.conversation_events.seq;


--
-- Name: conversation_tombstones; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.conversation_tombstones (
    user_id text NOT NULL,
    session_id text NOT NULL,
    deleted_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: course_research; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.course_research (
    id text NOT NULL,
    user_id text NOT NULL,
    language text NOT NULL,
    source_id text,
    input jsonb NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    stage text DEFAULT 'Queued'::text NOT NULL,
    summary text DEFAULT ''::text NOT NULL,
    citations jsonb DEFAULT '[]'::jsonb NOT NULL,
    coverage jsonb DEFAULT '[]'::jsonb NOT NULL,
    uncertainties jsonb DEFAULT '[]'::jsonb NOT NULL,
    questions jsonb DEFAULT '[]'::jsonb NOT NULL,
    selected_coverage_ids jsonb DEFAULT '[]'::jsonb NOT NULL,
    learner_note text DEFAULT ''::text NOT NULL,
    error text,
    generation integer DEFAULT 0 NOT NULL,
    run_token text,
    lease_until timestamp with time zone,
    lease_attempts integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    revision text DEFAULT (gen_random_uuid())::text NOT NULL,
    last_confirmation_revision text,
    last_confirmation_hash text,
    record_bytes integer GENERATED ALWAYS AS (((((((((((((1024 + public.course_research_json_string_bytes(id)) + octet_length((input)::text)) + public.course_research_json_string_bytes(status)) + public.course_research_json_string_bytes(stage)) + public.course_research_json_string_bytes(summary)) + octet_length((citations)::text)) + octet_length((coverage)::text)) + octet_length((uncertainties)::text)) + octet_length((questions)::text)) + octet_length((selected_coverage_ids)::text)) + public.course_research_json_string_bytes(learner_note)) + COALESCE(public.course_research_json_string_bytes(error), 4))) STORED,
    CONSTRAINT course_research_check CHECK (((input ->> 'language'::text) = language)),
    CONSTRAINT course_research_check1 CHECK ((NOT ((input ->> 'sourceId'::text) IS DISTINCT FROM source_id))),
    CONSTRAINT course_research_check2 CHECK (((run_token IS NULL) = (lease_until IS NULL))),
    CONSTRAINT course_research_citations_check CHECK ((jsonb_typeof(citations) = 'array'::text)),
    CONSTRAINT course_research_coverage_check CHECK ((jsonb_typeof(coverage) = 'array'::text)),
    CONSTRAINT course_research_input_check CHECK ((jsonb_typeof(input) = 'object'::text)),
    CONSTRAINT course_research_mapping_reference_limit CHECK ((jsonb_array_length(jsonb_path_query_array(coverage, '$[*]."chunkIds"[*]'::jsonpath)) <= 512)),
    CONSTRAINT course_research_questions_check CHECK ((jsonb_typeof(questions) = 'array'::text)),
    CONSTRAINT course_research_record_bytes_limit CHECK ((record_bytes <= 262144)),
    CONSTRAINT course_research_selected_coverage_ids_check CHECK ((jsonb_typeof(selected_coverage_ids) = 'array'::text)),
    CONSTRAINT course_research_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'researching'::text, 'needs_input'::text, 'ready'::text, 'confirmed'::text, 'failed'::text]))),
    CONSTRAINT course_research_uncertainties_check CHECK ((jsonb_typeof(uncertainties) = 'array'::text))
);


--
-- Name: course_research_attempts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.course_research_attempts (
    id bigint NOT NULL,
    user_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: course_research_attempts_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.course_research_attempts ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.course_research_attempts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: dashboard_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dashboard_sessions (
    token_hash text NOT NULL,
    user_id text NOT NULL,
    created_at timestamp with time zone NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT dashboard_sessions_check CHECK ((expires_at > created_at)),
    CONSTRAINT dashboard_sessions_token_hash_check CHECK ((token_hash ~ '^[a-f0-9]{64}$'::text))
);


--
-- Name: demo_budget; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.demo_budget (
    id text DEFAULT 'global'::text NOT NULL,
    spent_micros integer DEFAULT 0 NOT NULL,
    limit_micros integer DEFAULT 500000 NOT NULL,
    period_start timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: error_observations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.error_observations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    language text NOT NULL,
    rule_id text,
    rule_text text NOT NULL,
    lexeme_id text,
    snippet text,
    utterance_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: grammar_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.grammar_rules (
    id text NOT NULL,
    rule text NOT NULL,
    description text,
    example text,
    unit_id text,
    embedding public.vector(1024)
);


--
-- Name: learning_evidence_assessments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.learning_evidence_assessments (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    event_id text NOT NULL,
    revision_key text NOT NULL,
    model text NOT NULL,
    fingerprint text NOT NULL,
    prompt_version text NOT NULL,
    contract_version text NOT NULL,
    example_version text NOT NULL,
    status text NOT NULL,
    history jsonb DEFAULT '[]'::jsonb NOT NULL,
    result jsonb,
    projections jsonb DEFAULT '[]'::jsonb NOT NULL,
    attempt_token text DEFAULT (gen_random_uuid())::text NOT NULL,
    attempts integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT learning_evidence_assessments_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'accepted'::text, 'rejected'::text, 'error'::text])))
);


--
-- Name: learning_evidence_capabilities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.learning_evidence_capabilities (
    fingerprint text NOT NULL,
    model text NOT NULL,
    language text NOT NULL,
    prompt_version text NOT NULL,
    approved boolean DEFAULT false NOT NULL,
    capabilities jsonb DEFAULT '[]'::jsonb NOT NULL,
    report text DEFAULT ''::text NOT NULL,
    expires_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT learning_evidence_capabilities_check CHECK (((NOT approved) OR (length(TRIM(BOTH FROM report)) > 0)))
);


--
-- Name: learning_evidence_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.learning_evidence_events (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    user_id text NOT NULL,
    session_id text NOT NULL,
    turn_id text NOT NULL,
    language text NOT NULL,
    occurred_at timestamp with time zone NOT NULL,
    packet_hash text NOT NULL,
    packet jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: learning_evidence_vectors; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.learning_evidence_vectors (
    event_id text NOT NULL,
    model text NOT NULL,
    format_version text NOT NULL,
    embedding jsonb NOT NULL,
    CONSTRAINT learning_evidence_vectors_embedding_check CHECK ((jsonb_typeof(embedding) = 'array'::text))
);


--
-- Name: lexemes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.lexemes (
    id text NOT NULL,
    lemma text NOT NULL,
    pos text NOT NULL,
    language text NOT NULL,
    translation text NOT NULL,
    gender text,
    morph_features text,
    unit_id text,
    embedding public.vector(1024),
    frequency_rank integer,
    native_lemma text
);


--
-- Name: livekit_calls; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.livekit_calls (
    user_id text NOT NULL,
    call_id uuid NOT NULL,
    mode text NOT NULL,
    ended boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    ended_at timestamp with time zone,
    CONSTRAINT livekit_calls_check CHECK ((ended = (ended_at IS NOT NULL))),
    CONSTRAINT livekit_calls_mode_check CHECK ((mode = ANY (ARRAY['cloud'::text, 'local'::text])))
);


--
-- Name: model_alignment_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.model_alignment_jobs (
    id text NOT NULL,
    user_id text NOT NULL,
    profile_key text NOT NULL,
    status text NOT NULL,
    report jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: model_prompt_versions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.model_prompt_versions (
    user_id text NOT NULL,
    profile_key text NOT NULL,
    revision integer NOT NULL,
    guidance text,
    evaluation_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT model_prompt_versions_guidance_check CHECK ((length(guidance) <= 2000))
);


--
-- Name: pattern_knowledge; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pattern_knowledge (
    user_id text NOT NULL,
    language text NOT NULL,
    pattern text NOT NULL,
    attempts integer NOT NULL,
    successes integer NOT NULL,
    data jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: pipecat_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pipecat_events (
    session_id text NOT NULL,
    event_id text NOT NULL,
    user_id text NOT NULL,
    language text NOT NULL,
    payload jsonb NOT NULL,
    payload_hash text NOT NULL,
    processing_status text DEFAULT 'pending'::text NOT NULL,
    accepted_at timestamp with time zone DEFAULT now() NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    last_error text,
    claimed_by text,
    claimed_at timestamp with time zone,
    next_attempt_at timestamp with time zone,
    processed_at timestamp with time zone,
    srs_updates integer
);


--
-- Name: pipecat_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pipecat_sessions (
    id text NOT NULL,
    user_id text NOT NULL,
    language text NOT NULL,
    transport text NOT NULL,
    expires_at bigint NOT NULL,
    worker_hash text,
    closed_at timestamp with time zone,
    CONSTRAINT pipecat_sessions_transport_check CHECK ((transport = ANY (ARRAY['smallwebrtc'::text, 'livekit'::text])))
);


--
-- Name: provider_api_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provider_api_keys (
    user_id text NOT NULL,
    key_name text NOT NULL,
    key_encrypted text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: review_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.review_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_vocabulary_id uuid NOT NULL,
    user_id text NOT NULL,
    grade integer NOT NULL,
    review_date timestamp with time zone DEFAULT now() NOT NULL,
    state integer NOT NULL,
    stability real NOT NULL,
    difficulty real NOT NULL,
    elapsed_days integer NOT NULL,
    scheduled_days integer NOT NULL,
    escalation_level_used integer,
    pronunciation_score real,
    duration_ms integer,
    provenance text DEFAULT 'conversation'::text NOT NULL
);


--
-- Name: session_summaries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session_summaries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    language_code text,
    started_at timestamp with time zone NOT NULL,
    ended_at timestamp with time zone NOT NULL,
    duration_minutes integer NOT NULL,
    topics_covered text,
    words_worked text,
    errors_pattern text,
    summary text NOT NULL,
    next_session_hint text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: telemetry_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.telemetry_events (
    id bigint NOT NULL,
    ts timestamp with time zone DEFAULT now() NOT NULL,
    name text NOT NULL,
    uid text,
    build text,
    props jsonb DEFAULT '{}'::jsonb NOT NULL
);


--
-- Name: telemetry_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.telemetry_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: telemetry_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.telemetry_events_id_seq OWNED BY public.telemetry_events.id;


--
-- Name: units; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.units (
    id text NOT NULL,
    title text NOT NULL,
    description text,
    language text NOT NULL,
    "order" integer NOT NULL,
    difficulty text,
    estimated_hours integer,
    prerequisites text
);


--
-- Name: user_content_progress; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_content_progress (
    user_id text NOT NULL,
    chunk_id text NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    coverage real DEFAULT 0 NOT NULL,
    card_override text,
    activated_at timestamp with time zone,
    completed_at timestamp with time zone
);


--
-- Name: user_feature_preferences; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_feature_preferences (
    user_id text NOT NULL,
    beta_enabled boolean DEFAULT false NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: user_language_levels; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_language_levels (
    user_id text NOT NULL,
    language_code text NOT NULL,
    proficiency_level text DEFAULT 'pre_a1'::text NOT NULL,
    confidence real DEFAULT 0 NOT NULL,
    source text DEFAULT 'inferred'::text NOT NULL,
    inferred_at timestamp with time zone DEFAULT now() NOT NULL,
    estimator_version text DEFAULT 'legacy-srs-v1'::text NOT NULL,
    estimator_basis text DEFAULT 'legacy_record'::text NOT NULL,
    independent_evidence_count integer DEFAULT 0 NOT NULL,
    independent_session_count integer DEFAULT 0 NOT NULL
);


--
-- Name: user_notes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_notes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    category text NOT NULL,
    content text NOT NULL,
    source text NOT NULL,
    superseded_by_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: user_onboarding; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_onboarding (
    user_id text NOT NULL,
    language_code text NOT NULL,
    ui_complete boolean DEFAULT false NOT NULL,
    voice_complete boolean DEFAULT false NOT NULL,
    prior_study text,
    study_details text,
    goals text[],
    goal_details text,
    self_rated_level text,
    anchored_level text,
    anchor_confidence real,
    anchor_evidence text,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone
);


--
-- Name: user_persona; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_persona (
    user_id text NOT NULL,
    language_code text NOT NULL,
    persona_override text,
    tone text,
    correction_style text,
    teaching_mode text,
    extra_instructions text,
    voice text,
    explicit_preferences jsonb DEFAULT '{}'::jsonb NOT NULL,
    inferred_preferences jsonb DEFAULT '{}'::jsonb NOT NULL,
    source text DEFAULT 'system'::text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    preferences_migrated boolean DEFAULT true NOT NULL
);


--
-- Name: user_source_profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_source_profiles (
    user_id text NOT NULL,
    source_id text NOT NULL,
    intent text DEFAULT 'study'::text NOT NULL,
    status text DEFAULT 'needed'::text NOT NULL,
    answers jsonb DEFAULT '{}'::jsonb NOT NULL,
    known_through_ord integer,
    last_studied_at timestamp with time zone,
    intensity text,
    profiled_at timestamp with time zone,
    reconciled_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: user_style; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_style (
    user_id text NOT NULL,
    style_key text NOT NULL,
    style_value text NOT NULL,
    confidence real DEFAULT 0 NOT NULL,
    sample_size integer DEFAULT 0 NOT NULL,
    last_updated timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: user_vocabulary; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_vocabulary (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    lexeme_id text NOT NULL,
    state integer DEFAULT 0 NOT NULL,
    due timestamp with time zone DEFAULT now() NOT NULL,
    stability real DEFAULT 0 NOT NULL,
    difficulty real DEFAULT 0 NOT NULL,
    elapsed_days integer DEFAULT 0 NOT NULL,
    scheduled_days integer DEFAULT 0 NOT NULL,
    reps integer DEFAULT 0 NOT NULL,
    lapses integer DEFAULT 0 NOT NULL,
    scaffolded_count integer DEFAULT 0 NOT NULL,
    native_substitution_count integer DEFAULT 0 NOT NULL,
    last_review timestamp with time zone,
    avg_pronunciation_score real,
    receptive_exposures integer DEFAULT 0 NOT NULL,
    last_exposure timestamp with time zone,
    comprehension_signal real DEFAULT 0 NOT NULL,
    origin text DEFAULT 'conversation'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    target_language text,
    native_language text DEFAULT 'en'::text NOT NULL,
    proficiency_level text DEFAULT 'beginner'::text,
    username text,
    password_hash text,
    email text,
    google_api_key_encrypted text,
    google_usage_micros integer DEFAULT 0 NOT NULL,
    google_usage_limit_micros integer,
    google_usage_period_start timestamp with time zone DEFAULT now() NOT NULL,
    speech_providers jsonb,
    retention_notice_version text,
    retention_notice_acknowledged_at timestamp with time zone,
    retention_banner_dismissed_version text,
    retention_banner_dismissed_at timestamp with time zone
);


--
-- Name: utterances; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.utterances (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    session_id text NOT NULL,
    turn_seq integer NOT NULL,
    language text NOT NULL,
    transcript text NOT NULL,
    analysis text,
    embedding public.vector(1024),
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: word_knowledge; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.word_knowledge (
    user_id text NOT NULL,
    language text NOT NULL,
    lemma text NOT NULL,
    stage text NOT NULL,
    data jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT word_knowledge_stage_check CHECK ((stage = ANY (ARRAY['met'::text, 'assisted'::text, 'unaided'::text, 'automatic'::text])))
);


--
-- Name: conversation_events seq; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversation_events ALTER COLUMN seq SET DEFAULT nextval('public.conversation_events_seq_seq'::regclass);


--
-- Name: telemetry_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telemetry_events ALTER COLUMN id SET DEFAULT nextval('public.telemetry_events_id_seq'::regclass);


--
-- Name: active_goals active_goals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.active_goals
    ADD CONSTRAINT active_goals_pkey PRIMARY KEY (id);


--
-- Name: call_review_observations call_review_observations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.call_review_observations
    ADD CONSTRAINT call_review_observations_pkey PRIMARY KEY (id);


--
-- Name: call_review_turns call_review_turns_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.call_review_turns
    ADD CONSTRAINT call_review_turns_pkey PRIMARY KEY (review_id, turn_id);


--
-- Name: call_reviews call_reviews_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.call_reviews
    ADD CONSTRAINT call_reviews_pkey PRIMARY KEY (id);


--
-- Name: call_reviews call_reviews_user_id_session_id_contract_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.call_reviews
    ADD CONSTRAINT call_reviews_user_id_session_id_contract_version_key UNIQUE (user_id, session_id, contract_version);


--
-- Name: chunk_lexemes chunk_lexemes_chunk_id_lexeme_id_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chunk_lexemes
    ADD CONSTRAINT chunk_lexemes_chunk_id_lexeme_id_pk PRIMARY KEY (chunk_id, lexeme_id);


--
-- Name: content_chunks content_chunks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.content_chunks
    ADD CONSTRAINT content_chunks_pkey PRIMARY KEY (id);


--
-- Name: content_sources content_sources_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.content_sources
    ADD CONSTRAINT content_sources_pkey PRIMARY KEY (id);


--
-- Name: conversation_events conversation_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversation_events
    ADD CONSTRAINT conversation_events_pkey PRIMARY KEY (id);


--
-- Name: conversation_events conversation_events_seq_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversation_events
    ADD CONSTRAINT conversation_events_seq_key UNIQUE (seq);


--
-- Name: conversation_tombstones conversation_tombstones_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversation_tombstones
    ADD CONSTRAINT conversation_tombstones_pkey PRIMARY KEY (user_id, session_id);


--
-- Name: course_research_attempts course_research_attempts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.course_research_attempts
    ADD CONSTRAINT course_research_attempts_pkey PRIMARY KEY (id);


--
-- Name: course_research course_research_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.course_research
    ADD CONSTRAINT course_research_pkey PRIMARY KEY (id);


--
-- Name: dashboard_sessions dashboard_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dashboard_sessions
    ADD CONSTRAINT dashboard_sessions_pkey PRIMARY KEY (token_hash);


--
-- Name: demo_budget demo_budget_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.demo_budget
    ADD CONSTRAINT demo_budget_pkey PRIMARY KEY (id);


--
-- Name: error_observations error_observations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.error_observations
    ADD CONSTRAINT error_observations_pkey PRIMARY KEY (id);


--
-- Name: grammar_rules grammar_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grammar_rules
    ADD CONSTRAINT grammar_rules_pkey PRIMARY KEY (id);


--
-- Name: learning_evidence_assessments learning_evidence_assessments_event_id_revision_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.learning_evidence_assessments
    ADD CONSTRAINT learning_evidence_assessments_event_id_revision_key_key UNIQUE (event_id, revision_key);


--
-- Name: learning_evidence_assessments learning_evidence_assessments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.learning_evidence_assessments
    ADD CONSTRAINT learning_evidence_assessments_pkey PRIMARY KEY (id);


--
-- Name: learning_evidence_capabilities learning_evidence_capabilities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.learning_evidence_capabilities
    ADD CONSTRAINT learning_evidence_capabilities_pkey PRIMARY KEY (fingerprint, model, language, prompt_version);


--
-- Name: learning_evidence_events learning_evidence_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.learning_evidence_events
    ADD CONSTRAINT learning_evidence_events_pkey PRIMARY KEY (id);


--
-- Name: learning_evidence_events learning_evidence_events_user_id_session_id_turn_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.learning_evidence_events
    ADD CONSTRAINT learning_evidence_events_user_id_session_id_turn_id_key UNIQUE (user_id, session_id, turn_id);


--
-- Name: learning_evidence_vectors learning_evidence_vectors_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.learning_evidence_vectors
    ADD CONSTRAINT learning_evidence_vectors_pkey PRIMARY KEY (event_id, model, format_version);


--
-- Name: lexemes lexemes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lexemes
    ADD CONSTRAINT lexemes_pkey PRIMARY KEY (id);


--
-- Name: livekit_calls livekit_calls_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.livekit_calls
    ADD CONSTRAINT livekit_calls_pkey PRIMARY KEY (user_id, call_id);


--
-- Name: model_alignment_jobs model_alignment_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.model_alignment_jobs
    ADD CONSTRAINT model_alignment_jobs_pkey PRIMARY KEY (id);


--
-- Name: model_prompt_versions model_prompt_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.model_prompt_versions
    ADD CONSTRAINT model_prompt_versions_pkey PRIMARY KEY (user_id, profile_key, revision);


--
-- Name: pattern_knowledge pattern_knowledge_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pattern_knowledge
    ADD CONSTRAINT pattern_knowledge_pkey PRIMARY KEY (user_id, language, pattern);


--
-- Name: pipecat_events pipecat_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pipecat_events
    ADD CONSTRAINT pipecat_events_pkey PRIMARY KEY (session_id, event_id);


--
-- Name: pipecat_sessions pipecat_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pipecat_sessions
    ADD CONSTRAINT pipecat_sessions_pkey PRIMARY KEY (id);


--
-- Name: provider_api_keys provider_api_keys_user_id_key_name_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_api_keys
    ADD CONSTRAINT provider_api_keys_user_id_key_name_pk PRIMARY KEY (user_id, key_name);


--
-- Name: review_logs review_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.review_logs
    ADD CONSTRAINT review_logs_pkey PRIMARY KEY (id);


--
-- Name: session_summaries session_summaries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_summaries
    ADD CONSTRAINT session_summaries_pkey PRIMARY KEY (id);


--
-- Name: telemetry_events telemetry_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telemetry_events
    ADD CONSTRAINT telemetry_events_pkey PRIMARY KEY (id);


--
-- Name: units units_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.units
    ADD CONSTRAINT units_pkey PRIMARY KEY (id);


--
-- Name: user_content_progress user_content_progress_user_id_chunk_id_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_content_progress
    ADD CONSTRAINT user_content_progress_user_id_chunk_id_pk PRIMARY KEY (user_id, chunk_id);


--
-- Name: user_feature_preferences user_feature_preferences_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_feature_preferences
    ADD CONSTRAINT user_feature_preferences_pkey PRIMARY KEY (user_id);


--
-- Name: user_language_levels user_language_levels_user_id_language_code_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_language_levels
    ADD CONSTRAINT user_language_levels_user_id_language_code_pk PRIMARY KEY (user_id, language_code);


--
-- Name: user_notes user_notes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_notes
    ADD CONSTRAINT user_notes_pkey PRIMARY KEY (id);


--
-- Name: user_onboarding user_onboarding_user_id_language_code_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_onboarding
    ADD CONSTRAINT user_onboarding_user_id_language_code_pk PRIMARY KEY (user_id, language_code);


--
-- Name: user_persona user_persona_user_id_language_code_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_persona
    ADD CONSTRAINT user_persona_user_id_language_code_pk PRIMARY KEY (user_id, language_code);


--
-- Name: user_source_profiles user_source_profiles_user_id_source_id_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_source_profiles
    ADD CONSTRAINT user_source_profiles_user_id_source_id_pk PRIMARY KEY (user_id, source_id);


--
-- Name: user_style user_style_user_id_style_key_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_style
    ADD CONSTRAINT user_style_user_id_style_key_pk PRIMARY KEY (user_id, style_key);


--
-- Name: user_vocabulary user_vocabulary_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_vocabulary
    ADD CONSTRAINT user_vocabulary_pkey PRIMARY KEY (id);


--
-- Name: users users_email_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_email_unique UNIQUE (email);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: users users_username_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_username_unique UNIQUE (username);


--
-- Name: utterances utterances_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.utterances
    ADD CONSTRAINT utterances_pkey PRIMARY KEY (id);


--
-- Name: word_knowledge word_knowledge_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.word_knowledge
    ADD CONSTRAINT word_knowledge_pkey PRIMARY KEY (user_id, language, lemma);


--
-- Name: call_review_observations_review; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX call_review_observations_review ON public.call_review_observations USING btree (review_id);


--
-- Name: call_reviews_user_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX call_reviews_user_time ON public.call_reviews USING btree (user_id, language, created_at DESC);


--
-- Name: content_chunks_embedding_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX content_chunks_embedding_idx ON public.content_chunks USING hnsw (embedding public.vector_cosine_ops);


--
-- Name: content_chunks_source_ord_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX content_chunks_source_ord_idx ON public.content_chunks USING btree (source_id, ord);


--
-- Name: conversation_events_owner_session; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX conversation_events_owner_session ON public.conversation_events USING btree (user_id, session_id, seq);


--
-- Name: conversation_events_owner_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX conversation_events_owner_time ON public.conversation_events USING btree (user_id, occurred_at DESC);


--
-- Name: course_research_attempts_owner_time_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX course_research_attempts_owner_time_idx ON public.course_research_attempts USING btree (user_id, created_at);


--
-- Name: course_research_owner_language_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX course_research_owner_language_idx ON public.course_research USING btree (user_id, language, created_at DESC);


--
-- Name: course_research_queue_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX course_research_queue_idx ON public.course_research USING btree (status, lease_until, created_at) WHERE (status = ANY (ARRAY['queued'::text, 'researching'::text]));


--
-- Name: course_research_source_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX course_research_source_idx ON public.course_research USING btree (source_id);


--
-- Name: dashboard_sessions_expiry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX dashboard_sessions_expiry_idx ON public.dashboard_sessions USING btree (expires_at);


--
-- Name: dashboard_sessions_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX dashboard_sessions_user_idx ON public.dashboard_sessions USING btree (user_id);


--
-- Name: error_observations_user_rule_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX error_observations_user_rule_idx ON public.error_observations USING btree (user_id, rule_id);


--
-- Name: learning_evidence_assessment_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX learning_evidence_assessment_status ON public.learning_evidence_assessments USING btree (status, updated_at);


--
-- Name: learning_evidence_user_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX learning_evidence_user_time ON public.learning_evidence_events USING btree (user_id, language, occurred_at DESC);


--
-- Name: lexemes_embedding_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX lexemes_embedding_idx ON public.lexemes USING hnsw (embedding public.vector_cosine_ops);


--
-- Name: model_alignment_one_active; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX model_alignment_one_active ON public.model_alignment_jobs USING btree (user_id) WHERE (status = ANY (ARRAY['queued'::text, 'running'::text]));


--
-- Name: model_alignment_owner; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX model_alignment_owner ON public.model_alignment_jobs USING btree (user_id, created_at DESC);


--
-- Name: pipecat_events_inflight; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pipecat_events_inflight ON public.pipecat_events USING btree (claimed_at) WHERE (processing_status = ANY (ARRAY['claimed'::text, 'processing'::text]));


--
-- Name: pipecat_events_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pipecat_events_pending ON public.pipecat_events USING btree (accepted_at) WHERE (processing_status = 'pending'::text);


--
-- Name: pipecat_sessions_expiry; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pipecat_sessions_expiry ON public.pipecat_sessions USING btree (expires_at);


--
-- Name: pipecat_sessions_owner; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pipecat_sessions_owner ON public.pipecat_sessions USING btree (user_id);


--
-- Name: review_logs_vocab_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX review_logs_vocab_idx ON public.review_logs USING btree (user_vocabulary_id);


--
-- Name: session_summaries_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX session_summaries_user_idx ON public.session_summaries USING btree (user_id);


--
-- Name: session_summaries_user_lang_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX session_summaries_user_lang_idx ON public.session_summaries USING btree (user_id, language_code);


--
-- Name: telemetry_events_name_ts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX telemetry_events_name_ts ON public.telemetry_events USING btree (name, ts);


--
-- Name: telemetry_events_uid_ts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX telemetry_events_uid_ts ON public.telemetry_events USING btree (uid, ts) WHERE (uid IS NOT NULL);


--
-- Name: user_content_progress_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_content_progress_active_idx ON public.user_content_progress USING btree (user_id, status);


--
-- Name: user_language_levels_estimator_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_language_levels_estimator_idx ON public.user_language_levels USING btree (user_id, language_code, estimator_version);


--
-- Name: user_notes_user_category_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_notes_user_category_idx ON public.user_notes USING btree (user_id, category);


--
-- Name: user_source_profiles_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_source_profiles_pending_idx ON public.user_source_profiles USING btree (user_id, status);


--
-- Name: user_vocabulary_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_vocabulary_due_idx ON public.user_vocabulary USING btree (user_id, due);


--
-- Name: user_vocabulary_user_lexeme_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX user_vocabulary_user_lexeme_idx ON public.user_vocabulary USING btree (user_id, lexeme_id);


--
-- Name: utterances_embedding_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX utterances_embedding_idx ON public.utterances USING hnsw (embedding public.vector_cosine_ops);


--
-- Name: utterances_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX utterances_user_idx ON public.utterances USING btree (user_id, created_at);


--
-- Name: active_goals active_goals_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.active_goals
    ADD CONSTRAINT active_goals_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: call_review_observations call_review_observations_review_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.call_review_observations
    ADD CONSTRAINT call_review_observations_review_id_fkey FOREIGN KEY (review_id) REFERENCES public.call_reviews(id) ON DELETE CASCADE;


--
-- Name: call_review_turns call_review_turns_review_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.call_review_turns
    ADD CONSTRAINT call_review_turns_review_id_fkey FOREIGN KEY (review_id) REFERENCES public.call_reviews(id) ON DELETE CASCADE;


--
-- Name: call_reviews call_reviews_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.call_reviews
    ADD CONSTRAINT call_reviews_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: chunk_lexemes chunk_lexemes_chunk_id_content_chunks_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chunk_lexemes
    ADD CONSTRAINT chunk_lexemes_chunk_id_content_chunks_id_fk FOREIGN KEY (chunk_id) REFERENCES public.content_chunks(id);


--
-- Name: chunk_lexemes chunk_lexemes_lexeme_id_lexemes_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chunk_lexemes
    ADD CONSTRAINT chunk_lexemes_lexeme_id_lexemes_id_fk FOREIGN KEY (lexeme_id) REFERENCES public.lexemes(id);


--
-- Name: content_chunks content_chunks_source_id_content_sources_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.content_chunks
    ADD CONSTRAINT content_chunks_source_id_content_sources_id_fk FOREIGN KEY (source_id) REFERENCES public.content_sources(id);


--
-- Name: content_sources content_sources_owner_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.content_sources
    ADD CONSTRAINT content_sources_owner_id_users_id_fk FOREIGN KEY (owner_id) REFERENCES public.users(id);


--
-- Name: conversation_events conversation_events_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversation_events
    ADD CONSTRAINT conversation_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: conversation_tombstones conversation_tombstones_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversation_tombstones
    ADD CONSTRAINT conversation_tombstones_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: course_research_attempts course_research_attempts_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.course_research_attempts
    ADD CONSTRAINT course_research_attempts_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: course_research course_research_source_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.course_research
    ADD CONSTRAINT course_research_source_id_fkey FOREIGN KEY (source_id) REFERENCES public.content_sources(id) ON DELETE CASCADE;


--
-- Name: course_research course_research_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.course_research
    ADD CONSTRAINT course_research_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: dashboard_sessions dashboard_sessions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dashboard_sessions
    ADD CONSTRAINT dashboard_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: error_observations error_observations_lexeme_id_lexemes_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.error_observations
    ADD CONSTRAINT error_observations_lexeme_id_lexemes_id_fk FOREIGN KEY (lexeme_id) REFERENCES public.lexemes(id);


--
-- Name: error_observations error_observations_rule_id_grammar_rules_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.error_observations
    ADD CONSTRAINT error_observations_rule_id_grammar_rules_id_fk FOREIGN KEY (rule_id) REFERENCES public.grammar_rules(id);


--
-- Name: error_observations error_observations_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.error_observations
    ADD CONSTRAINT error_observations_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: error_observations error_observations_utterance_id_utterances_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.error_observations
    ADD CONSTRAINT error_observations_utterance_id_utterances_id_fk FOREIGN KEY (utterance_id) REFERENCES public.utterances(id);


--
-- Name: grammar_rules grammar_rules_unit_id_units_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grammar_rules
    ADD CONSTRAINT grammar_rules_unit_id_units_id_fk FOREIGN KEY (unit_id) REFERENCES public.units(id);


--
-- Name: learning_evidence_assessments learning_evidence_assessments_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.learning_evidence_assessments
    ADD CONSTRAINT learning_evidence_assessments_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.learning_evidence_events(id) ON DELETE CASCADE;


--
-- Name: learning_evidence_events learning_evidence_events_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.learning_evidence_events
    ADD CONSTRAINT learning_evidence_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: learning_evidence_vectors learning_evidence_vectors_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.learning_evidence_vectors
    ADD CONSTRAINT learning_evidence_vectors_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.learning_evidence_events(id) ON DELETE CASCADE;


--
-- Name: lexemes lexemes_unit_id_units_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lexemes
    ADD CONSTRAINT lexemes_unit_id_units_id_fk FOREIGN KEY (unit_id) REFERENCES public.units(id);


--
-- Name: livekit_calls livekit_calls_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.livekit_calls
    ADD CONSTRAINT livekit_calls_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: model_alignment_jobs model_alignment_jobs_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.model_alignment_jobs
    ADD CONSTRAINT model_alignment_jobs_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: model_prompt_versions model_prompt_versions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.model_prompt_versions
    ADD CONSTRAINT model_prompt_versions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: pattern_knowledge pattern_knowledge_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pattern_knowledge
    ADD CONSTRAINT pattern_knowledge_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: pipecat_events pipecat_events_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pipecat_events
    ADD CONSTRAINT pipecat_events_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.pipecat_sessions(id) ON DELETE CASCADE;


--
-- Name: pipecat_events pipecat_events_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pipecat_events
    ADD CONSTRAINT pipecat_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: pipecat_sessions pipecat_sessions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pipecat_sessions
    ADD CONSTRAINT pipecat_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: provider_api_keys provider_api_keys_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_api_keys
    ADD CONSTRAINT provider_api_keys_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: review_logs review_logs_user_vocabulary_id_user_vocabulary_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.review_logs
    ADD CONSTRAINT review_logs_user_vocabulary_id_user_vocabulary_id_fk FOREIGN KEY (user_vocabulary_id) REFERENCES public.user_vocabulary(id) ON DELETE CASCADE;


--
-- Name: session_summaries session_summaries_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_summaries
    ADD CONSTRAINT session_summaries_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: user_content_progress user_content_progress_chunk_id_content_chunks_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_content_progress
    ADD CONSTRAINT user_content_progress_chunk_id_content_chunks_id_fk FOREIGN KEY (chunk_id) REFERENCES public.content_chunks(id);


--
-- Name: user_content_progress user_content_progress_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_content_progress
    ADD CONSTRAINT user_content_progress_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: user_feature_preferences user_feature_preferences_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_feature_preferences
    ADD CONSTRAINT user_feature_preferences_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: user_language_levels user_language_levels_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_language_levels
    ADD CONSTRAINT user_language_levels_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: user_notes user_notes_superseded_by_id_user_notes_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_notes
    ADD CONSTRAINT user_notes_superseded_by_id_user_notes_id_fk FOREIGN KEY (superseded_by_id) REFERENCES public.user_notes(id);


--
-- Name: user_notes user_notes_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_notes
    ADD CONSTRAINT user_notes_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: user_onboarding user_onboarding_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_onboarding
    ADD CONSTRAINT user_onboarding_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: user_persona user_persona_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_persona
    ADD CONSTRAINT user_persona_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: user_source_profiles user_source_profiles_source_id_content_sources_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_source_profiles
    ADD CONSTRAINT user_source_profiles_source_id_content_sources_id_fk FOREIGN KEY (source_id) REFERENCES public.content_sources(id);


--
-- Name: user_source_profiles user_source_profiles_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_source_profiles
    ADD CONSTRAINT user_source_profiles_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: user_style user_style_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_style
    ADD CONSTRAINT user_style_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: user_vocabulary user_vocabulary_lexeme_id_lexemes_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_vocabulary
    ADD CONSTRAINT user_vocabulary_lexeme_id_lexemes_id_fk FOREIGN KEY (lexeme_id) REFERENCES public.lexemes(id);


--
-- Name: user_vocabulary user_vocabulary_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_vocabulary
    ADD CONSTRAINT user_vocabulary_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: utterances utterances_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.utterances
    ADD CONSTRAINT utterances_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: word_knowledge word_knowledge_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.word_knowledge
    ADD CONSTRAINT word_knowledge_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- PostgreSQL database dump complete
--


