import { CATEGORIES, writeApproval, type Approval } from '../lib/approval.js';
import { openRun } from '../lib/run.js';
import type { ParsedArgs } from '../cli.js';

export async function run(args: ParsedArgs): Promise<void> {
  if (!args.run) throw new Error('approve requires --run <id>');
  const ctx = await openRun(args.project, args.run);
  const a: Approval = { create: false, edit: false, delete: false, fuzz: false, security: false };
  for (const c of CATEGORIES) if (args.flags[c] === true || args.flags[c] === 'true') a[c] = true;
  const host = args.flags['production-host'];
  if (host !== undefined) {
    if (typeof host !== 'string') throw new Error('--production-host requires a value');
    a.productionHost = host;
  }
  a.approvedAt = new Date().toISOString();
  await writeApproval(ctx.runDir, a);
  console.log(JSON.stringify(a));
}
