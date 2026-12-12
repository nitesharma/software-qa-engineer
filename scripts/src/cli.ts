import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export type ParsedArgs = {
  command: string;
  /** Absolute project directory (--project, default cwd). */
  project: string;
  /** Run id (--run), if given. */
  run?: string;
  /** All other --flag [value] pairs; bare flags are `true`. */
  flags: Record<string, string | boolean>;
  positionals: string[];
};

/** Register a command by adding `name: () => import('./commands/name.js')`. Each module exports run(args). */
export const commands: Record<string, () => Promise<{ run(args: ParsedArgs): Promise<void> }>> = {
  'new-run': () => import('./commands/new-run.js'),
  a11y: () => import('./commands/a11y.js'),
  approve: () => import('./commands/approve.js'),
  'auth-detect': () => import('./commands/auth-detect.js'),
  'auth-flows': () => import('./commands/auth-flows.js'),
  'auth-matrix': () => import('./commands/auth-matrix.js'),
  cleanup: () => import('./commands/cleanup.js'),
  discover: () => import('./commands/discover.js'),
  fuzz: () => import('./commands/fuzz.js'),
  headers: () => import('./commands/headers.js'),
  perf: () => import('./commands/perf.js'),
  personas: () => import('./commands/personas.js'),
  'record-scenario': () => import('./commands/record-scenario.js'),
  replay: () => import('./commands/replay.js'),
  report: () => import('./commands/report.js'),
  rls: () => import('./commands/rls.js'),
  stack: () => import('./commands/stack.js'),
  init: () => import('./commands/init.js'),
  serve: () => import('./commands/serve.js'),
};

export class UsageError extends Error {}

export function parseCliArgs(argv: string[]): ParsedArgs {
  // Hand-rolled so any later command can take `--flag value`, `--flag=value` or a bare `--flag`.
  const flags: Record<string, string | boolean> = {};
  const positionals: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { positionals.push(a); continue; }
    const eq = a.indexOf('=');
    if (eq > 0) { flags[a.slice(2, eq)] = a.slice(eq + 1); continue; }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) { flags[a.slice(2)] = next; i++; }
    else flags[a.slice(2)] = true;
  }
  for (const k of ['project', 'run']) {
    if (flags[k] === true) throw new UsageError(`--${k} requires a value`);
  }
  const { project, run, ...rest } = flags;
  return {
    command: positionals[0] ?? '',
    project: resolve(typeof project === 'string' ? project : process.cwd()),
    run: typeof run === 'string' ? run : undefined,
    flags: rest,
    positionals: positionals.slice(1),
  };
}

export async function main(argv: string[]): Promise<number> {
  let args: ParsedArgs;
  try {
    args = parseCliArgs(argv);
  } catch (e) {
    if (e instanceof UsageError) { console.error(e.message); return 2; }
    throw e;
  }
  const load = Object.hasOwn(commands, args.command) ? commands[args.command] : undefined;
  if (!load) {
    console.error(`Unknown command: ${args.command || '(none)'}`);
    console.error(`Usage: tsx scripts/src/cli.ts <command> --project <dir> [--run <id>] [flags]`);
    console.error(`Commands:\n  ${Object.keys(commands).join('\n  ')}`);
    return 2;
  }
  try {
    await (await load()).run(args);
    return 0;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return e instanceof UsageError ? 2 : 1;
  }
}

// No top-level await here: command modules import UsageError from this file, and a pending
// top-level await would leave that import unresolved (Node exits with code 13).
// Compare real paths: the skill is installed as a symlink (~/.claude/skills/qa), so argv[1] is the
// link path while import.meta.url is the resolved one.
const invokedDirectly = (() => {
  try { return !!process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; }
})();
if (invokedDirectly) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
