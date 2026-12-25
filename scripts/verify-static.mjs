import { fileURLToPath } from 'node:url';
import { runSteps, stopOnInterrupt } from './quality/run-steps.mjs';
import { staticSteps } from './quality/static-checks.mjs';

stopOnInterrupt();
process.exitCode = await runSteps(staticSteps(), { cwd: fileURLToPath(new URL('..', import.meta.url)) });
