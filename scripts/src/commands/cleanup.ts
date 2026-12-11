import { listCreated, markDeleted } from '../lib/approval.js';
import { openRun } from '../lib/run.js';
import type { ParsedArgs } from '../cli.js';

export async function run(args: ParsedArgs): Promise<void> {
  if (!args.run) throw new Error('cleanup requires --run <id>');
  const ctx = await openRun(args.project, args.run);
  const md = args.flags['mark-deleted'];
  if (md !== undefined) {
    if (typeof md !== 'string') throw new Error('--mark-deleted requires a locator');
    await markDeleted(ctx.runDir, md);
  }
  console.log(JSON.stringify(await listCreated(ctx.runDir), null, 2));
}
