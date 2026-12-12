import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ParsedArgs } from '../cli.js';
import { UsageError } from '../cli.js';
import { can, readApproval } from '../lib/approval.js';
import { openRun, type Ctx } from '../lib/run.js';
import { runScan, type Finding, type ScanOutput } from '../lib/result.js';

const TIMEOUT_MS = 15 * 60_000;
const toolRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

type JsonResult = { status: string; error?: { message?: string } };
type JsonTest = { results: JsonResult[]; status?: string };
type JsonSpec = { title: string; ok: boolean; file?: string; line?: number; tests: JsonTest[] };
type JsonSuite = { title: string; specs?: JsonSpec[]; suites?: JsonSuite[] };

function failedSpecs(suites: JsonSuite[], path: string[] = []): { title: string; file?: string; message: string }[] {
  const out: { title: string; file?: string; message: string }[] = [];
  for (const s of suites) {
    const here = s.title ? [...path, s.title] : path;
    for (const spec of s.specs ?? []) {
      if (spec.ok) continue;
      const results = spec.tests.flatMap((t) => t.results);
      const err = results.map((r) => r.error?.message).find(Boolean) ?? 'test failed';
      out.push({ title: [...here.filter((x) => !/\.spec\.ts$/.test(x)), spec.title].join(' › '), file: spec.file, message: err });
    }
    out.push(...failedSpecs(s.suites ?? [], here));
  }
  return out;
}

// Playwright colours its error text; keep the report readable.
const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, '');

/** Re-runs the saved Playwright suite with the tool's own Playwright (ruling R6) and turns each failure into a REGRESSION finding. */
export async function replayScan(ctx: Ctx): Promise<ScanOutput> {
  const testDir = join(ctx.projectDir, '.qa', 'tests', 'web');
  const specs = (await readdir(testDir).catch(() => [] as string[])).filter((n) => n.endsWith('.spec.ts'));
  if (!specs.length) return { findings: [], skippedReason: 'no saved tests' };

  // Saved flows that change data are tagged @changes-data; they replay only with create, edit and delete approved.
  const approval = await readApproval(ctx.runDir);
  const denied = (['create', 'edit', 'delete'] as const).map((c) => can(ctx, approval, c)).find((r) => !r.ok);
  const skipChanging = denied ? `@changes-data tests skipped (${(denied as { reason: string }).reason})` : null;
  const cli = createRequire(join(toolRoot, 'package.json')).resolve('@playwright/test/cli');
  const stdout = await new Promise<string>((resolve, reject) => {
    const argv = [cli, 'test', '--config', join(testDir, 'playwright.config.ts'), '--reporter=json', ...(skipChanging ? ['--grep-invert', '@changes-data'] : [])];
    execFile(process.execPath, argv, {
      cwd: ctx.projectDir,
      env: { ...process.env, NODE_PATH: join(toolRoot, 'node_modules'), QA_BASE_URL: ctx.config.baseUrl, FORCE_COLOR: '0' },
      maxBuffer: 64 * 1024 * 1024,
      timeout: TIMEOUT_MS,
    }, (err, out, errOut) => {
      // A failing test exits 1 with the report on stdout; anything else without a report is a real error.
      if (out.trim().startsWith('{')) resolve(out);
      else reject(new Error(`playwright test failed to run: ${(errOut || err?.message || '').split('\n').slice(0, 3).join(' ')}`));
    });
  });
  const report = JSON.parse(stdout) as { suites: JsonSuite[]; stats?: { expected: number; unexpected: number; flaky: number; skipped: number } };
  const failed = failedSpecs(report.suites);
  const findings: Finding[] = failed.map((f, i) => ({
    id: `replay-${i + 1}`,
    title: f.title,
    severity: 'P1', category: 'regression', verified: true,
    steps: [`Run the saved test ${f.file ?? ''} › ${f.title}`.trim()],
    expected: 'The saved test passes, as it did when it was recorded',
    actual: stripAnsi(f.message).split('\n').slice(0, 6).join('\n'),
    evidence: {},
    tags: ['REGRESSION'],
  }));
  return { findings, data: { specs: specs.length, stats: report.stats ?? null, ...(skipChanging ? { note: skipChanging } : {}) } };
}

export async function run(args: ParsedArgs): Promise<void> {
  if (!args.run) throw new UsageError('--run <id> is required');
  const ctx = await openRun(args.project, args.run);
  const result = await runScan('replay', ctx, replayScan);
  console.log(JSON.stringify({
    status: result.status,
    ...(result.skippedReason ? { skippedReason: result.skippedReason } : {}),
    ...(result.error ? { error: result.error } : {}),
    regressions: result.findings.length,
  }));
}
