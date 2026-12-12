import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ParsedArgs } from '../cli.js';
import { UsageError } from '../cli.js';
import { openRun } from '../lib/run.js';
import { writeResult, type Finding, type ScanResult } from '../lib/result.js';

type Row = { scenario: string; persona: string; status: 'pass' | 'fail' | 'blocked'; notes?: string };
const STATUSES = new Set(['pass', 'fail', 'blocked']);

/** Merges one scenario × persona outcome (and its findings) into results/scenarios.json. */
export async function run(args: ParsedArgs): Promise<void> {
  if (!args.run) throw new UsageError('--run <id> is required');
  const str = (k: string) => (typeof args.flags[k] === 'string' && args.flags[k] ? (args.flags[k] as string) : undefined);
  const scenario = str('scenario');
  const persona = str('persona');
  const status = str('status');
  if (!scenario || !persona) throw new UsageError('--scenario <name> and --persona <name> are required');
  if (!status || !STATUSES.has(status)) throw new UsageError('--status must be pass, fail or blocked');
  const ctx = await openRun(args.project, args.run);

  const file = join(ctx.runDir, 'results', 'scenarios.json');
  const now = new Date().toISOString();
  const prev = await readFile(file, 'utf8').then((t) => JSON.parse(t) as ScanResult, () => null);
  const grid = ((prev?.data as { grid?: Row[] } | undefined)?.grid ?? []).filter((r) => !(r.scenario === scenario && r.persona === persona));
  const notes = str('notes');
  grid.push({ scenario, persona, status: status as Row['status'], ...(notes ? { notes } : {}) });

  let added: Finding[] = [];
  const findingsFile = str('findings');
  if (findingsFile) {
    const raw = JSON.parse(await readFile(findingsFile, 'utf8')) as Finding[] | { findings: Finding[] };
    added = (Array.isArray(raw) ? raw : raw.findings).map((f) => ({ ...f, persona, tags: [...new Set([...(f.tags ?? []), `scenario:${scenario}`])] }));
  }
  const findings = [...(prev?.findings ?? []).filter((f) => !(f.persona === persona && f.tags.includes(`scenario:${scenario}`))), ...added]
    .map((f, i) => ({ ...f, id: `scenario-${i + 1}` }));
  await writeResult(ctx.runDir, {
    scan: 'scenarios', status: 'ok', startedAt: prev?.startedAt ?? now, finishedAt: now, findings, data: { grid },
  });
  console.log(JSON.stringify({ rows: grid.length, findings: findings.length }));
}
