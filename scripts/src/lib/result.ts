import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Ctx } from './run.js';

export type Severity = 'P0' | 'P1' | 'P2' | 'P3';
export type Category =
  | 'functional' | 'ui' | 'ux' | 'a11y' | 'security' | 'auth'
  | 'performance' | 'persona-content' | 'regression';

export type Finding = {
  id: string;
  title: string;
  severity: Severity;
  category: Category;
  verified: boolean;
  route?: string;
  viewport?: string;
  persona?: string;
  steps: string[];
  expected: string;
  actual: string;
  evidence: {
    screenshots?: string[];
    requests?: { method: string; url: string; status?: number }[];
    console?: string[];
    selector?: string;
    computed?: Record<string, string>;
  };
  suggestedFix?: string;
  tags: string[];
};

export type ScanResult = {
  scan: string;
  status: 'ok' | 'skipped' | 'error';
  skippedReason?: string;
  error?: string;
  startedAt: string;
  finishedAt: string;
  findings: Finding[];
  data?: unknown;
};

export type ScanOutput = { findings: Finding[]; data?: unknown; skippedReason?: string };

export async function writeResult(runDir: string, result: ScanResult): Promise<void> {
  const dir = join(runDir, 'results');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${result.scan}.json`), JSON.stringify(result, null, 2));
}

export async function readResults(runDir: string): Promise<ScanResult[]> {
  const dir = join(runDir, 'results');
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('.json')).sort();
  } catch {
    return [];
  }
  return Promise.all(names.map(async (n) => JSON.parse(await readFile(join(dir, n), 'utf8')) as ScanResult));
}

/** Runs a scan, never throws: errors become status 'error', a skippedReason becomes status 'skipped'. Always writes results/<name>.json. */
export async function runScan(name: string, ctx: Ctx, fn: (ctx: Ctx) => Promise<ScanOutput>): Promise<ScanResult> {
  const startedAt = new Date().toISOString();
  let result: ScanResult;
  try {
    const out = await fn(ctx);
    result = {
      scan: name,
      status: out.skippedReason ? 'skipped' : 'ok',
      ...(out.skippedReason ? { skippedReason: out.skippedReason } : {}),
      startedAt,
      finishedAt: new Date().toISOString(),
      findings: out.findings,
      ...(out.data !== undefined ? { data: out.data } : {}),
    };
  } catch (e) {
    result = {
      scan: name,
      status: 'error',
      error: e instanceof Error ? e.message : String(e),
      startedAt,
      finishedAt: new Date().toISOString(),
      findings: [],
    };
  }
  await writeResult(ctx.runDir, result);
  return result;
}
