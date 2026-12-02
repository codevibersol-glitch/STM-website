import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const on = (process.env.CONTEXT ?? '').trim().toLowerCase() === 'production';
const body = `/** Written during the Netlify build. Committed value stays false. */\nexport const liveStripeBuildAllowed = ${on};\n`;
const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'api', 'src', 'lib', 'liveStripeBuild.ts');
await writeFile(file, body);
console.log(`live stripe build flag ${on ? 'on' : 'off'}`);
