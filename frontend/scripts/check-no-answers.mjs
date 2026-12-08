// "No exposed answer keys" (tracker CM-14-GA-1): the website players download must
// not contain challenge answers. The browser mock (src/api/mockApi.ts) holds demo
// answers, so a production build must leave it out unless VITE_USE_MOCK_API=true.
//
// Runs after `vite build` (see the "build" script) and reads the files in dist/.
// Plain Node on purpose: it runs outside the jsdom test setup and outside tsc.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');

// Same flag source as vite.config.ts (.env files, then the shell environment).
const env = loadEnv('production', root, 'VITE_');
if (env.VITE_USE_MOCK_API === 'true') {
  console.warn('check-no-answers: VITE_USE_MOCK_API=true, so this build includes the demo mock on purpose. Skipped.');
  process.exit(0);
}

// Answers that appear only in the mock's answer data, never in prompts or UI text.
// Matched as quoted string literals so minified library code can't cause a false hit.
const ANSWER_ONLY = ['2K7A', 'HELLO', '1,2,4'];
const asLiteral = (answer) => new RegExp(`["'\`]${answer}["'\`]`);

function jsFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return jsFiles(path);
    return name.endsWith('.js') ? [path] : [];
  });
}

const files = jsFiles(dist);
if (files.length === 0) {
  console.error(`check-no-answers: no .js files in ${dist}. Run vite build first.`);
  process.exit(1);
}

const leaks = files.flatMap((file) => {
  const code = readFileSync(file, 'utf8');
  return ANSWER_ONLY.filter((answer) => asLiteral(answer).test(code)).map((answer) => `${answer} in ${file}`);
});

if (leaks.length > 0) {
  console.error('check-no-answers: challenge answers found in the production build:');
  for (const leak of leaks) console.error(`  ${leak}`);
  console.error('Players could read these in DevTools. Is the mock API bundled? (src/api/index.ts)');
  process.exit(1);
}
console.log(`check-no-answers: OK, no answers in ${files.length} built file(s).`);
