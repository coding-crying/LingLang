/** BGE-M3 embeddings. Missing service evidence stays absent, never a zero vector. */

/** Embed one text. Configuration is resolved after the entrypoint loads dotenv. */
export async function embedText(text: string): Promise<number[]> {
  return (await embedBatch([text]))[0] ?? [];
}

/** Embed in input order; failures stay absent and requests have a bounded lifetime. */
export async function embedBatch(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const empty = () => texts.map(() => [] as number[]);
  const key = process.env.EMBED_KEY || '';
  const timeout = Number(process.env.EMBED_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(timeout) && timeout >= 1 ? Math.min(Math.round(timeout), 60_000) : 10_000;
  try {
    const response = await fetch(process.env.EMBED_URL || 'http://localhost:8094/v1/embeddings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ model: process.env.EMBED_MODEL || 'bge-m3', input: texts }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      console.warn(`[Embed] API error ${response.status}; embedding unavailable`);
      return empty();
    }
    const data = await response.json() as { data?: { index: number; embedding: number[] }[] };
    const rows = data.data;
    if (!Array.isArray(rows) || rows.length !== texts.length) return empty();
    const sorted = [...rows].sort((a, b) => a.index - b.index);
    // All persistence columns are vector(1024). Reject incomplete batches,
    // reordered/missing indices, non-finite coordinates and zero vectors.
    if (sorted.some((row, i) => row.index !== i || !Array.isArray(row.embedding)
      || row.embedding.length !== 1024
      || !row.embedding.every(x => typeof x === 'number' && Number.isFinite(x))
      || !row.embedding.some(x => x !== 0))) return empty();
    return sorted.map(row => row.embedding);
  } catch {
    console.warn('[Embed] Request failed; embedding unavailable');
    return empty();
  }
}

/** Canonical text used for both storage and retrieval. */
export function lexemeEmbedText(lemma: string, language: string, translation: string): string {
  return `${lemma} (${language}): ${translation}`;
}
