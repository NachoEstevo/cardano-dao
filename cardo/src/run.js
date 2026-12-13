import { sandbox } from './lithic.js';
import { experiment } from './experiment.js';

try {
  await experiment(sandbox(process.env.LITHIC_SANDBOX_API_KEY), console.log, process.argv[2]);
} catch (error) {
  for (const e of error.errors ?? [error]) console.error(e.message);
  process.exitCode = 1;
}
