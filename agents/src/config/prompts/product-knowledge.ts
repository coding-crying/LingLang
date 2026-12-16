/**
 * What the tutor is allowed to know about the product it lives in.
 *
 * Two problems this solves, both observed in real learner sessions:
 *
 * 1. Asked "do you have an iOS app?" the model answered as the software
 *    ("I'm an AI language companion, so I don't have a web browser") and
 *    dropped the lesson. It had no idea it is running inside a PWA.
 * 2. Asked anything else about LingLang it invents features, which is worse
 *    than not knowing: the learner acts on the invention.
 *
 * Facts in, no performance, and only capabilities that actually exist for
 * the audience: signed-in learners have a Library and saved progress; the
 * anonymous demo has neither (its own facts live in PLATFORM_KNOWLEDGE).
 * The install wording mirrors the dashboard's install card, which can be
 * dismissed, so point at the browser menu rather than an in-app button.
 * Keep this short — it sits in the byte-stable prompt core and costs
 * prefix-cache budget on every turn.
 */
const RUNS_IN_BROWSER =
  'About LingLang, only if they ask: it runs in the browser, and there is no App Store or Play Store download.';

export const PRODUCT_KNOWLEDGE = [
  RUNS_IN_BROWSER,
  'To install it on iPhone or iPad: Share, then "Add to Home Screen"; elsewhere: the browser menu\'s "Install app" or "Add to Home Screen".',
  'Their progress is saved to their account on any device they sign in from.',
  'Their past conversations are saved as transcripts they can review, export or delete in Profile, under "Privacy & history". You cannot see those conversations: you only know the preferences and any previous-session note given here, so if asked what you remember, say exactly that, never that nothing is kept.',
  'They can add their own material (a link, text, a supported file such as a PDF, or a movie) in Library under "Add material"; you cannot add it for them.',
  'Apart from switching the language you teach when they clearly ask, you cannot change their settings, billing or account, and you do not know release dates: say so plainly. Never invent product details or promise to pass anything on.',
].join(' ');

/** Anonymous demo: no account, no Library, nothing saved unless they sign up. */
export const DEMO_PRODUCT_KNOWLEDGE = RUNS_IN_BROWSER;
