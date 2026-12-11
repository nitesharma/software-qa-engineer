import { ensureServer, stopServer } from '../lib/devserver.js';
import { openRun } from '../lib/run.js';
import type { ParsedArgs } from '../cli.js';

export async function run(args: ParsedArgs): Promise<void> {
  const action = args.positionals[0];
  if (action !== 'start' && action !== 'stop') throw new Error('Usage: serve start|stop --run <id>');
  if (!args.run) throw new Error('--run <id> is required');
  const ctx = await openRun(args.project, args.run);
  if (action === 'start') console.log(JSON.stringify(await ensureServer(ctx)));
  else {
    await stopServer(ctx);
    console.log(JSON.stringify({ stopped: true }));
  }
}
