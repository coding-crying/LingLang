/**
 * Realtime voice selection.
 *
 * One list, one default, shared by the anonymous demo and the signed-in
 * app. Before this, the demo used DEMO_GEMINI_VOICE (Charon) while the app
 * took whatever the target language's config specified (Leda for pt), so
 * the same person got two different voices either side of signing up. The
 * handoff read as a different product.
 *
 * Gemini Live fixes the voice in the setup message. A change made in the
 * settings screen applies to the user's NEXT session, and anything
 * user-facing has to say so rather than appear broken. A change the learner
 * asks the tutor for during a call can be applied on that call by
 * reconnecting without the resumption handle (lib/voice-switch.ts,
 * LINGLANG_LIVE_VOICE_SWITCH=1); the plugin's own updateOptions({ voice })
 * reconnects but keeps the old voice.
 */

export interface VoiceOption {
  id: string;
  /** What it actually sounds like, for a settings UI. */
  label: string;
}

/** The voices Gemini Live accepts. A name outside this set is a hard
 *  connect failure (WS 1007), not a silent fallback, so user input is
 *  validated against it before it ever reaches the provider. */
export const REALTIME_VOICES: VoiceOption[] = [
  { id: 'Charon', label: 'Charon — deeper, dry, unhurried' },
  { id: 'Orus', label: 'Orus — firm and level' },
  { id: 'Puck', label: 'Puck — light and quick' },
  { id: 'Kore', label: 'Kore — firm, even' },
  { id: 'Aoede', label: 'Aoede — bright, breathy' },
  { id: 'Leda', label: 'Leda — younger, softer' },
  { id: 'Fenrir', label: 'Fenrir — energetic' },
  { id: 'Zephyr', label: 'Zephyr — bright, airy' },
  { id: 'Achernar', label: 'Achernar' },
  { id: 'Algenib', label: 'Algenib' },
  { id: 'Achird', label: 'Achird' },
  { id: 'Algieba', label: 'Algieba' },
  { id: 'Alnilam', label: 'Alnilam' },
  { id: 'Autonoe', label: 'Autonoe' },
  { id: 'Callirrhoe', label: 'Callirrhoe' },
  { id: 'Enceladus', label: 'Enceladus' },
  { id: 'Despina', label: 'Despina' },
  { id: 'Erinome', label: 'Erinome' },
  { id: 'Laomedeia', label: 'Laomedeia' },
  { id: 'Gacrux', label: 'Gacrux' },
  { id: 'Iapetus', label: 'Iapetus' },
  { id: 'Pulcherrima', label: 'Pulcherrima' },
  { id: 'Sadachbia', label: 'Sadachbia' },
  { id: 'Rasalgethi', label: 'Rasalgethi' },
  { id: 'Schedar', label: 'Schedar' },
  { id: 'Sadaltager', label: 'Sadaltager' },
  { id: 'Sulafat', label: 'Sulafat' },
  { id: 'Vindemiatrix', label: 'Vindemiatrix' },
  { id: 'Zubenelgenubi', label: 'Zubenelgenubi' },
  { id: 'Umbriel', label: 'Umbriel' },
];

/**
 * What each voice is like, for a tutor that has to pick one from "something
 * deeper" or "less chirpy". The style word is Google's own descriptor
 * (speech-generation docs, Dec 2026). The pitch word is measured: median
 * pitch of one fixed sentence on gemini-3.8-live, 11 Dec 2026 (lower is
 * under 140 Hz, higher is over 185 Hz). One sentence and a crude estimator,
 * so it is a hint for choosing, not a label for the settings screen.
 */
export const VOICE_HINTS: Record<string, string> = {
  Charon: 'lower, informative', Iapetus: 'lower, clear', Enceladus: 'lower, breathy', Sadaltager: 'lower, knowledgeable',
  Algenib: 'lower, gravelly', Schedar: 'lower, even', Algieba: 'lower, smooth', Puck: 'lower, upbeat',
  Alnilam: 'lower, firm', Orus: 'lower, firm', Pulcherrima: 'lower, forward', Achird: 'lower, friendly',
  Fenrir: 'lower, excitable', Rasalgethi: 'mid, informative', Umbriel: 'mid, easy-going', Gacrux: 'mid, mature',
  Sadachbia: 'mid, lively', Zubenelgenubi: 'mid, casual', Laomedeia: 'mid, upbeat', Aoede: 'mid, breezy',
  Zephyr: 'higher, bright', Leda: 'higher, youthful', Kore: 'higher, firm', Vindemiatrix: 'higher, gentle',
  Callirrhoe: 'higher, easy-going', Autonoe: 'higher, bright', Achernar: 'higher, soft', Erinome: 'higher, clear',
  Sulafat: 'higher, warm', Despina: 'higher, smooth',
};

/**
 * Default voice, demo and app alike.
 *
 * Charon because the prompt asks for dry and understated over enthusiastic
 * (see VOICE_RULES); the brighter voices actively fight that instruction,
 * which is what made the old default read as, in the user's words, an
 * annoying woman. Overridable per-deployment, then per-user.
 */
export const DEFAULT_REALTIME_VOICE =
  process.env.DEMO_GEMINI_VOICE?.trim() || process.env.GEMINI_VOICE?.trim() || 'Charon';

export function isValidVoice(v: string | null | undefined): boolean {
  return !!v && REALTIME_VOICES.some((o) => o.id === v);
}

/**
 * Pick the voice for a session: the user's setting when it's one we can
 * actually send, otherwise the default. An unknown stored value is ignored
 * rather than passed through, because the failure mode downstream is the
 * session refusing to open at all.
 */
export function resolveVoice(userVoice?: string | null): string {
  return isValidVoice(userVoice) ? userVoice! : DEFAULT_REALTIME_VOICE;
}