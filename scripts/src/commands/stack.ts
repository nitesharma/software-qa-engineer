import { execFile } from 'node:child_process';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ParsedArgs } from '../cli.js';
import { UsageError } from '../cli.js';
import { openRun, type Ctx } from '../lib/run.js';
import { runScan, type Finding, type ScanOutput } from '../lib/result.js';

const run$ = promisify(execFile);

const exists = (p: string) => stat(p).then(() => true, () => false);

/** True when `cmd` is an executable on PATH (no shell, no execution). */
async function onPath(cmd: string): Promise<boolean> {
  for (const dir of (process.env.PATH ?? '').split(':').filter(Boolean)) {
    if (await exists(join(dir, cmd))) return true;
  }
  return false;
}

type ThemeOffense = { check: string; severity: number | string; message: string; start_row?: number; start?: { line?: number } };
type ThemeFile = { path: string; offenses: ThemeOffense[] };

export async function stackScan(ctx: Ctx): Promise<ScanOutput> {
  const data: { framework?: string; shopifyTheme?: boolean } = {};
  const names = await readdir(ctx.projectDir).catch(() => [] as string[]);
  if (names.some((n) => /^next\.config\.(js|mjs|cjs|ts)$/.test(n))) data.framework = 'nextjs';

  const isTheme = await exists(join(ctx.projectDir, 'layout', 'theme.liquid'));
  if (!isTheme) return { findings: [], data };
  data.shopifyTheme = true;
  if (!(await onPath('shopify'))) return { findings: [], data, skippedReason: 'shopify CLI not installed' };

  let stdout = '';
  try {
    ({ stdout } = await run$('shopify', ['theme', 'check', '--output', 'json', '--path', ctx.projectDir], { maxBuffer: 32 * 1024 * 1024 }));
  } catch (e) {
    // theme check exits non-zero when it finds offenses; its JSON is still on stdout.
    stdout = (e as { stdout?: string }).stdout ?? '';
    if (!stdout) throw e;
  }
  const files = JSON.parse(stdout) as ThemeFile[];
  const findings: Finding[] = [];
  for (const f of files) {
    for (const o of f.offenses) {
      const error = o.severity === 0 || o.severity === 'error';
      const line = o.start_row ?? o.start?.line;
      findings.push({
        id: `stack-${findings.length + 1}`,
        title: `${o.check}: ${o.message}`.slice(0, 160),
        severity: error ? 'P2' : 'P3', category: 'functional', verified: true,
        steps: ['Run shopify theme check --output json'],
        expected: 'No theme check offenses', actual: `${f.path}${line !== undefined ? `:${line + 1}` : ''} ${o.message}`,
        evidence: { computed: { check: o.check, file: f.path } },
        tags: ['stack', 'shopify', `check:${o.check}`],
      });
    }
  }
  return { findings, data };
}

export async function run(args: ParsedArgs): Promise<void> {
  if (!args.run) throw new UsageError('--run <id> is required');
  const ctx = await openRun(args.project, args.run);
  const result = await runScan('stack', ctx, stackScan);
  console.log(JSON.stringify({
    status: result.status,
    ...(result.skippedReason ? { skippedReason: result.skippedReason } : {}),
    ...(result.error ? { error: result.error } : {}),
    findings: result.findings.length,
    data: result.data ?? {},
  }));
}
