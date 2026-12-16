// Schill, arXiv:2610.10548, equations 1–9. Full fit, reference code precision.
// Shadow only. S is a scale, NOT the interval until 90% recall.
const root = 1.739235, exponent = 0.529839;
const ratio = Math.exp((1.386926 + 2.803101) / 3);
export type Memory = { s: number; b: number; d: number };
const shape = (m: Memory) => Math.exp(-1.819954) * m.d ** exponent;
export function recall(m: Memory, days: number) {
  if (!Number.isFinite(days) || days < 0) throw Error('Invalid review gap');
  return (1 + (Math.max(days, 1e-9) ** (1 / root) + Math.sqrt(m.b * m.s)) / m.s) ** -shape(m);
}
export function interval(m: Memory, target = 0.9) {
  if (!(target > 0 && target < 1)) throw Error('Invalid retention');
  return Math.max(0, m.s * (target ** (-1 / shape(m)) - 1) - Math.sqrt(m.s * m.b)) ** root;
}
export function step(m: Memory | undefined, days: number, grade: 1 | 2 | 3) {
  const r = m ? recall(m, days) : 0;
  const s = !m ? Math.exp(-2.803101) * ratio ** (grade - 1)
    : m.s * (grade === 1 ? (1 - r) ** exponent : r ** (-1 / shape(m)));
  const base = Math.exp(-1.393709);
  return { s: Math.min(36500, Math.max(0.001, s)), b: Math.exp(-2 * 0.886052 / root) * ratio ** (1 - grade),
    d: Math.min(base + 50, (m?.d ?? base) + (3 - grade) / 2) };
}
export type Card = { memory: Memory; last: number; due: number; assistedCall?: string };
const day = 86400000;
// Only settled retrieval evidence resets the recall clock. An echo earns a
// bounded increase once per call, without pretending the old gap disappeared.
export function update(card: Card | undefined, now: number, call: string, signal: 'pass'|'fail'|'assist'|'unknown'): Card | undefined {
  if (!Number.isFinite(now) || (card && now < card.last)) throw Error('Invalid event time');
  if (signal === 'unknown' || (!card && signal === 'fail')) return card;
  const days = card ? (now - card.last) / day : 0;
  if (card && signal === 'assist' && call === card.assistedCall) return card;
  const memory = step(card?.memory, days, signal === 'pass' ? 3 : signal === 'fail' ? 1 : 2);
  if (card && signal === 'assist') {
    const s = Math.min(memory.s, card.memory.s * 1.2);
    return { ...card, memory: { ...card.memory, s }, assistedCall: call,
      due: card.due > now ? card.due : now + Math.min(1, interval(memory)) * day };
  }
  return { memory, last: now, due: now + Math.min(signal === 'assist' ? 1 : 36500, interval(memory)) * day,
    assistedCall: signal === 'assist' ? call : card?.assistedCall };
}
