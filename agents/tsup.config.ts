import { defineConfig } from 'tsup';

// Self-contained app build. This used to spread `../tsup.config`, the LiveKit
// agents-js SDK monorepo's library preset (dual CJS/ESM per-file transpile +
// declaration copying), which does not exist in a LingLang checkout and never
// described this app.
//
// What it builds: the optional isolated analyzer and the voice-tutor worker entry that every runtime unit
// starts (src/tutor-event-driven.ts), bundled with its local source graph into
// one ESM file. npm packages stay external so @livekit/* and the rest resolve
// from the installed node_modules at runtime, exactly as under tsx. The
// dashboard, scripts and frontend are not part of this artifact.
//
// dist/ sits beside src/, so the entry's `import.meta.url`-relative
// runtime_state.json path (one level up) is unchanged.
export default defineConfig({
  entry: { 'tutor-event-driven': 'src/tutor-event-driven.ts', 'turn-worker': 'src/lib/knowledge/turn-worker.ts' },
  outDir: 'dist',
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  tsconfig: 'tsconfig.json',
  bundle: true,
  splitting: false,
  skipNodeModulesBundle: true,
  sourcemap: true,
  dts: false,
  clean: true,
});
