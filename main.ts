// Grader entrypoint for the crypto week-02 race (Node 22, stdlib only).
// The sandbox hands us the repository at /bot and collects /output; the
// only scored artefact is the bind receipt, copied across verbatim.
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const repoDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(outputDir, { recursive: true });
copyFileSync(join(repoDir, 'PREDICTED.json'), join(outputDir, 'PREDICTED.json'));
console.log('PREDICTED.json copied to', outputDir);
