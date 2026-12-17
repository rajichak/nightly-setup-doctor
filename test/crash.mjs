import { runJob } from '../src/workflow.mjs';
const [, , dir, input] = process.argv;
const job = JSON.parse(input);
await runJob(dir, job, [job], true, checkpoint => {
  if (checkpoint.completedNodeIds.includes('handoff')) process.exit(71);
});
