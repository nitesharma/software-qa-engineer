import { spawn } from 'node:child_process';
import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Ctx } from './run.js';

const POLL_MS = 500;
const START_TIMEOUT_MS = 60_000;

async function responds(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2000), redirect: 'manual' });
    return true; // any HTTP status counts as "up"
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    try { process.kill(pid, signal); } catch { /* already gone */ }
  }
}

/** Starts the project's local dev script if the local baseUrl is not already serving. Never touches remote hosts. */
export async function ensureServer(ctx: Ctx): Promise<{ started: boolean; pid?: number }> {
  if (ctx.env !== 'local') throw new Error('refusing to start a server for a non-local baseUrl');
  if (await responds(ctx.config.baseUrl)) return { started: false };
  const cmd = ctx.config.devCommand;
  if (!cmd) throw new Error(`${ctx.config.baseUrl} is not responding and no devCommand is configured`);

  await mkdir(ctx.runDir, { recursive: true });
  const log = await open(join(ctx.runDir, 'devserver.log'), 'a');
  const child = spawn(cmd, { shell: true, cwd: ctx.projectDir, detached: true, stdio: ['ignore', log.fd, log.fd] });
  await log.close();
  child.unref();
  const pid = child.pid;
  if (!pid) throw new Error(`Failed to spawn dev command: ${cmd}`);
  let exited = false;
  child.on('exit', () => { exited = true; });
  await writeFile(join(ctx.runDir, 'devserver.pid'), String(pid));

  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await responds(ctx.config.baseUrl)) return { started: true, pid };
    if (exited) {
      await rm(join(ctx.runDir, 'devserver.pid'), { force: true });
      throw new Error(`Dev command exited before ${ctx.config.baseUrl} responded (see devserver.log in the run dir)`);
    }
    await sleep(POLL_MS);
  }
  killGroup(pid, 'SIGTERM');
  await rm(join(ctx.runDir, 'devserver.pid'), { force: true });
  throw new Error(`Dev server did not respond at ${ctx.config.baseUrl} within ${START_TIMEOUT_MS / 1000}s`);
}

/** Stops the dev server this run started (whole process group, so `npm run dev` children die too). */
export async function stopServer(ctx: Ctx): Promise<void> {
  const file = join(ctx.runDir, 'devserver.pid');
  let pid: number;
  try {
    pid = Number((await readFile(file, 'utf8')).trim());
  } catch {
    return;
  }
  if (Number.isInteger(pid) && pid > 1) killGroup(pid, 'SIGTERM');
  await rm(file, { force: true });
}
