import type postgres from 'postgres';
import { tutorSupply } from '../legacy-evidence-qualification.js';
import { REVIEW_CONTRACT_VERSION } from '../review/contract.js';
import { constructionEvidence, type ConstructionSnapshot } from './construction-state.js';
import { type OpportunityPlan, activities, isFiller } from './opportunity.js';

import { packFor } from './registry.mjs';

// Older reviews have lexical evidence but no construction annotations. A surface
// match can suggest familiar input, never independent use or a harder contrast.
function surfaceCue(history: ConstructionSnapshot[], partial = false): OpportunityPlan['surfaceCue'] {
  const pack = packFor('pt');
  for (const {review} of history) {
    if (!review) continue;
    for (const row of [...review.rows].reverse()) {
      if (row.kind !== 'production' || row.assistance !== 'none' || row.ambiguity ||
          row.outcome !== 'succeeded' || row.errorDomain !== 'none' ||
          !['agreed','reheard'].includes(row.heard)) continue;
      const tag = row.lemma === 'gostar' ? 'gostar_de' :
        row.lemma === 'querer' ? 'querer_infinitive' : undefined;
      if (!tag) continue;
      const turn = review.turns.find(t => t.id === row.turnId);
      if (!turn || turn.role !== 'learner' || turn.heard !== row.heard) continue;
      // A partial observer window can support familiar input only. Insist on
      // a self-contained activity, not a model's interpretation of a tag.
      if (partial) {
        const span = row.evidence[0];
        const phrase = /^(?:eu )?(?:não )?(gosto de|quero) (\p{L}+)[.!]?$/u.exec(turn.text.toLowerCase());
        if (!phrase || !activities.has(phrase[2]!) || row.pattern ||
            row.occurredAt !== turn.occurredAt || row.evidence.length !== 1 ||
            span?.turnId !== turn.id || span.quote !== turn.text ||
            (span.successes ?? []).some(s => s !== `pt.${tag}`)) continue;
        const prior = review.turns.filter(t => t.role === 'tutor' && t.occurredAt <= turn.occurredAt);
        if (prior.some(t => tutorSupply(row, t.text, 'pt'))) continue;
      }
      const hits = pack.match(turn.text);
      if (hits.length !== 1 || hits[0]?.id !== `pt:construction:${tag}` ||
          hits[0].form !== row.form.toLowerCase()) continue;
      if (row.evidence.some(e => e.turnId === turn.id && (partial || !e.successes?.length) &&
          turn.text.includes(e.quote) && pack.match(e.quote).some(h => h.id === hits[0]!.id && h.form === hits[0]!.form))) return tag;
    }
  }
}

// One consistent read of retained current reviews. No cached projection survives
// a replacement. No raw turn text crosses the projection boundary.
export async function readPlan(sql: postgres.Sql, userId: string, language: string,
  known: readonly {lemma:string}[], enabled: boolean): Promise<OpportunityPlan | undefined> {
  if (!enabled || !userId || language !== 'pt') return;
  const topicLemma = known.map(w => w.lemma.normalize('NFC').toLowerCase()).find(isFiller);
  if (!topicLemma) return;
  // Separate budgets: failed calls must not evict complete history. For
  // partials require two finals. Complete reviews also accept an explicitly
  // superseded, byte-identical preview paired with a unique accepted final;
  // proximity pairing or a surviving unrelated archive event is insufficient.
  const query = sql<{id:string; session_id:string; status:string; turns:any[]; observations:any[]}[]>`
    SELECT r.id, r.session_id, r.status,
      (SELECT json_agg(json_build_object('id',t.turn_id,'role',t.role,'heard',t.heard,
        'text',t.text,'sources',t.sources,'occurredAt',t.occurred_at) ORDER BY t.occurred_at,t.turn_id)
        FROM call_review_turns t LEFT JOIN (
          SELECT e.turn_id,
            min(trim(e.payload->>'text')) FILTER (WHERE e.payload->>'source' IN
              ('gemini-live-input-transcription','qwen-realtime-input-transcription')) AS caption,
            min(trim(e.payload->>'text')) FILTER (WHERE e.payload->>'source'='qwen3-asr-openrouter') AS stt,
            min(date_trunc('milliseconds',e.occurred_at)) FILTER (WHERE e.payload->>'source' IN
              ('gemini-live-input-transcription','qwen-realtime-input-transcription')) AS caption_at
          FROM conversation_events e WHERE e.user_id=r.user_id
            AND e.session_id=r.session_id AND e.language=r.language
          GROUP BY e.turn_id
          HAVING count(*)=2 AND count(*) FILTER (WHERE e.role='learner' AND (
              e.status='final' OR (r.status='ok' AND e.status='rejected'
                AND e.payload->>'source'='gemini-live-input-transcription'
                AND e.payload->'provisionalCaption'='true'::jsonb))
            AND coalesce(e.payload->>'interrupted','false')='false' AND e.payload->>'text' IS NOT NULL)=2
            AND (bool_and(e.status='final') OR (
              min(e.payload->>'text')=max(e.payload->>'text') AND
              count(*) FILTER (WHERE e.status='final' AND e.payload->>'source'='qwen3-asr-openrouter'
                AND e.payload->'singleCaptionClaim'='true'::jsonb)=1))
            AND (r.status='ok' OR min(e.payload->>'text')=max(e.payload->>'text'))
            AND count(*) FILTER (WHERE e.payload->>'source'='qwen3-asr-openrouter')=1
        ) a ON a.turn_id=t.turn_id AND a.caption_at=t.occurred_at
          AND a.caption=t.sources->>'caption' AND a.stt=t.sources->>'stt'
        WHERE t.review_id=r.id AND (t.role='tutor' OR (t.role='learner' AND a.turn_id IS NOT NULL
          AND ((t.heard='agreed' AND t.text=a.stt)
            OR (r.status='ok' AND t.heard='reheard' AND t.text=t.sources->>'reheard'))))) turns,
      (SELECT json_agg(json_build_object('turnId',o.turn_id,'lemma',o.lemma,'form',o.form,
        'kind',o.kind,'assistance',o.assistance,'outcome',o.outcome,'errorDomain',o.error_domain,
        'pattern',o.pattern,'ambiguity',o.ambiguity,'evidence',o.evidence,'heard',o.heard,
        'occurredAt',o.occurred_at) ORDER BY o.occurred_at,o.id)
        FROM call_review_observations o WHERE o.review_id=r.id AND o.language=r.language) observations
    FROM (VALUES ('ok'), ('partial')) AS bucket(status) CROSS JOIN LATERAL (
      SELECT * FROM call_reviews r WHERE r.user_id=${userId} AND r.language=${language}
      AND r.contract_version=${REVIEW_CONTRACT_VERSION} AND r.status=bucket.status
      AND EXISTS (SELECT 1 FROM conversation_events e WHERE e.user_id=r.user_id
        AND e.session_id=r.session_id AND e.language=r.language)
      ORDER BY r.created_at DESC,r.id LIMIT 8
    ) r ORDER BY r.created_at DESC,r.id`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const rows = await Promise.race([query, new Promise<undefined>(resolve => {
      timer = setTimeout(() => { resolve(undefined); void query.cancel(); }, 100);
    })]);
    if (!rows?.length) return;
    const snapshot = (r: typeof rows[number]): ConstructionSnapshot => {
      const scope = {userId,language,sessionId:r.session_id,reviewId:r.id};
      // Retraction is turn-local. Never feed an orphan to the strict adapter,
      // where one missing reference would invalidate the entire history.
      const turns = (r.turns ?? []).map(t=>({...t,...scope}));
      const byId = new Map(turns.map(t=>[t.id,t]));
      return {...scope, revision:1, review:{
        turns,
        rows:(r.observations ?? []).filter(o => {
          const t = byId.get(o.turnId);
          return t?.role === 'learner' && t.heard === o.heard && t.occurredAt === o.occurredAt &&
            Array.isArray(o.evidence) && o.evidence.every((e:{turnId:string}) => byId.has(e.turnId));
        }).map(o=>({...o,...scope})),
      }};
    };
    const complete = rows.filter(r => r.status === 'ok');
    const history = complete.map(snapshot);
    const current = {userId, language, generation: complete.map(r=>r.id).join(':')};
    const nowMs = Date.now();
    const { constructions, sources } = constructionEvidence(current, history);
    // Review completion order can differ from conversation order.
    const times = new Map(history.map(h => [h.reviewId,
      new Map(h.review?.turns.map(t => [t.id, Date.parse(t.occurredAt)]))]));
    const pairs = new Map<string, {id:string; slot:string; at:number}>();
    for (const {id, slot, outcome, reviewId, turnId} of sources) {
      if (outcome !== 'independent' || !slot || !isFiller(slot)) continue;
      const at = times.get(reviewId)?.get(turnId);
      const key = `${id}:${slot}`;
      if (at !== undefined && at > (pairs.get(key)?.at ?? -Infinity)) pairs.set(key,{id,slot,at});
    }
    const recent = [...pairs.values()].sort((a,b) => b.at-a.at).map(({id,slot}) => ({id,slot}));
    let cue = constructions.length ? undefined : surfaceCue(history);
    if (!constructions.length && !cue) {
      for (const row of rows) {
        if (row.status !== 'partial') continue;
        cue = surfaceCue([snapshot(row)], true);
        if (cue) {
          current.generation += `:partial:${row.id}:${cue}`;
          break;
        }
      }
    }
    if (!current.generation) return;
    return {enabled:true, current, nowMs, topicLemma, recent,
      surfaceCue: cue,
      snapshot:{...current, asOfMs:nowMs, constructions}};
  } catch { return; } finally { clearTimeout(timer); }
}
