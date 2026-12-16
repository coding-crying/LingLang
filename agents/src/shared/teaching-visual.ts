// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
export interface VisualCard {
  kind: 'word' | 'sentence'; title: string; text: string; translation: string;
  focus: string; imageTopic: string;
}
export interface VisualImage { url: string; source: string }
export interface VisualEvent { id: number; turnSeq: number; card: VisualCard; image?: VisualImage }
export function parseVisual(raw: unknown): VisualCard | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Record<string, unknown>;
  if (v.kind !== 'word' && v.kind !== 'sentence') return null;
  for (const [key, max] of Object.entries({title:100,text:400,translation:400,focus:120,imageTopic:100})) {
    if (typeof v[key] !== 'string' || (v[key] as string).length > max) return null;
  }
  if (!(v.text as string).trim() || !(v.title as string).trim()) return null;
  if (v.focus && !(v.text as string).includes(v.focus as string)) return null;
  return {kind:v.kind,title:v.title as string,text:v.text as string,translation:v.translation as string,focus:v.focus as string,imageTopic:v.imageTopic as string};
}
export function safeVisualImage(raw: unknown): VisualImage | undefined {
  if (!raw || typeof raw !== 'object') return;
  const v = raw as VisualImage;
  try {
    const image = new URL(v.url); const source = new URL(v.source);
    if (image.protocol !== 'https:' || !['upload.wikimedia.org','thumb.wikimedia.org'].includes(image.hostname) || source.protocol !== 'https:' || source.hostname !== 'en.wikipedia.org' || !source.pathname.startsWith('/wiki/')) return;
    return {url:image.href,source:source.href};
  } catch { return; }
}
export function visualToOpenUI(card: VisualCard, image?: VisualImage): string {
  const safe = safeVisualImage(image);
  return `root = TeachingCard(${[card.kind,card.title,card.text,card.translation,card.focus,safe?.url || '',safe?.source || ''].map(x=>JSON.stringify(x)).join(', ')})`;
}
/** Per-session controller: text never waits for a picture, latest request wins. */
export class TeachingVisuals {
  private version = 0; private closed = false;
  constructor(private turn: () => number, private emit: (event: VisualEvent) => void, private lookup: (topic: string) => Promise<VisualImage | null>, private diagnostic: (status: string) => void = () => {}) {}
  show(raw: unknown) {
    const card = parseVisual(raw);
    if (!card || this.closed) return {status:'unavailable'};
    const id = ++this.version; const turnSeq = this.turn();
    this.emit({id,turnSeq,card});
    if (card.kind === 'word' && card.imageTopic.trim()) {
      void this.lookup(card.imageTopic).then(image => {
        const safe = safeVisualImage(image);
        if (safe && !this.closed && id === this.version && turnSeq === this.turn()) { this.emit({id,turnSeq,card,image:safe}); this.diagnostic('attached'); }
        else this.diagnostic(!safe ? 'unavailable' : `stale version=${id}/${this.version} turn=${turnSeq}/${this.turn()}`);
      }).catch(error => { this.diagnostic(`failed: ${String(error).slice(0,150)}`); });
    }
    return {status:'shown',picture:card.kind === 'word' && card.imageTopic ? 'optional background lookup' : 'none'};
  }
  invalidate() { this.version++; }
  close() { this.closed = true; this.invalidate(); }
}
