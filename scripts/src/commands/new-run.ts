import { createRun } from '../lib/run.js';
import type { ParsedArgs } from '../cli.js';

export async function run(args: ParsedArgs): Promise<void> {
  const ctx = await createRun(args.project);
  console.log(JSON.stringify({ runId: ctx.runId }));
}
