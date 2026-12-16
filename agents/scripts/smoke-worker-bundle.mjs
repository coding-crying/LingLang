// Load the built worker bundle (dist/tutor-event-driven.js) WITHOUT starting
// the LiveKit CLI and check it is the agent definition the runtime expects.
// This proves every external npm import in the bundle links under plain Node
// ESM resolution from the installed node_modules. It does not join a room,
// contact a provider or touch a database: DATABASE_URL is forced to a closed
// loopback fixture port so an accidental connection fails instead of reaching
// a live database.
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

process.env.DATABASE_URL = 'postgresql://fixture:fixture@127.0.0.1:1/linglang_fixture';

const bundle = fileURLToPath(new URL('../dist/tutor-event-driven.js', import.meta.url));
if (!existsSync(bundle)) {
  console.error(`smoke:worker: ${bundle} is missing; run \`npm run build\` first`);
  process.exit(1);
}

// The entry only calls cli.runApp() when it is process.argv[1]; importing it
// from here evaluates the module graph and returns the agent definition.
const mod = await import(pathToFileURL(bundle).href);
const agent = mod.default;
if (!agent || typeof agent.entry !== 'function' || typeof agent.prewarm !== 'function') {
  console.error('smoke:worker: default export is not a defineAgent({ prewarm, entry }) definition');
  process.exit(1);
}
console.log('smoke:worker: OK — bundle linked; default export has prewarm() and entry()');
// Imported modules may hold timers or idle sockets; the check is complete.
process.exit(0);
