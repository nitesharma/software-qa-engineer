import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ParsedArgs } from '../cli.js';
import { UsageError } from '../cli.js';
import { listCreated, readApproval } from '../lib/approval.js';
import { openRun, type Ctx } from '../lib/run.js';
import { readResults, type Category, type Finding, type ScanResult, type Severity } from '../lib/result.js';

export type ScoreKey = 'security' | 'accessibility' | 'performance' | 'ux' | 'reliability';
const BUCKETS: Record<ScoreKey, Category[]> = {
  security: ['security', 'auth'],
  accessibility: ['a11y'],
  performance: ['performance'],
  ux: ['ui', 'ux', 'persona-content'],
  reliability: ['functional', 'regression'],
};
const WEIGHT: Record<Severity, number> = { P0: 25, P1: 10, P2: 4, P3: 1 };
const SEVERITY_NAME: Record<Severity, string> = { P0: 'P0 Blocker', P1: 'P1 Critical', P2: 'P2 Major', P3: 'P3 Minor' };
const ORDER: Severity[] = ['P0', 'P1', 'P2', 'P3'];
const round1 = (n: number) => Math.round(n * 10) / 10;

/** Scores out of 10 per area from verified findings only: max(0, 100 - 25·P0 - 10·P1 - 4·P2 - 1·P3) / 10. */
export function computeScores(findings: Finding[]): Record<ScoreKey | 'overall', number> {
  const verified = findings.filter((f) => f.verified);
  const out = {} as Record<ScoreKey | 'overall', number>;
  for (const [key, cats] of Object.entries(BUCKETS) as [ScoreKey, Category[]][]) {
    const penalty = verified.filter((f) => cats.includes(f.category)).reduce((s, f) => s + WEIGHT[f.severity], 0);
    out[key] = round1(Math.max(0, 100 - penalty) / 10);
  }
  const keys = Object.keys(BUCKETS) as ScoreKey[];
  out.overall = round1(keys.reduce((s, k) => s + out[k], 0) / keys.length);
  return out;
}

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** Defensive: no configured secret value may reach the report, whatever a scan wrote. */
function scrub(text: string, secrets: Record<string, string>): string {
  let out = text;
  for (const v of Object.values(secrets)) if (v && v.length >= 4) out = out.split(v).join('<redacted>');
  return out;
}

function defectBlock(f: Finding, n: number): string {
  const ev: string[] = [];
  if (f.evidence.requests?.length) ev.push(`- **Network**: ${f.evidence.requests.map((r) => `\`${r.method} ${r.url}\`${r.status !== undefined ? ` → ${r.status}` : ''}`).join(', ')}`);
  if (f.evidence.selector) ev.push(`- **Element Selector**: \`${f.evidence.selector}\``);
  if (f.evidence.computed && Object.keys(f.evidence.computed).length) ev.push(`- **Computed**: ${Object.entries(f.evidence.computed).map(([k, v]) => `${k}=\`${v}\``).join(', ')}`);
  if (f.evidence.console?.length) ev.push(`- **Console**: ${f.evidence.console.map((c) => `\`${c}\``).join('; ')}`);
  for (const s of f.evidence.screenshots ?? []) ev.push(`- **Screenshot**: \`${s}\``);
  const env = [f.viewport, f.route ? `Route: \`${f.route}\`` : null, f.persona ? `Persona: ${f.persona}` : null].filter(Boolean).join(', ');
  return [
    `### [DEFECT-${String(n).padStart(3, '0')}] [${f.severity}] ${f.title}`,
    `- **Severity**: ${SEVERITY_NAME[f.severity]}`,
    `- **Category**: ${f.category}${f.tags.length ? ` (${f.tags.join(', ')})` : ''}`,
    ...(env ? [`- **Environment**: ${env}`] : []),
    '',
    '#### Steps to Reproduce',
    ...(f.steps.length ? f.steps.map((s, i) => `${i + 1}. ${s}`) : ['1. (no steps recorded)']),
    '',
    '#### Expected Behavior',
    f.expected,
    '',
    '#### Actual Behavior',
    f.actual,
    '',
    '#### Technical Evidence',
    ...(ev.length ? ev : ['- (none recorded)']),
    ...(f.suggestedFix ? ['', '#### Suggested Fix', f.suggestedFix] : []),
    '',
    '---',
  ].join('\n');
}

export async function buildReport(ctx: Ctx): Promise<string> {
  const results = await readResults(ctx.runDir);
  const all = results.flatMap((r) => r.findings);
  const verified = all.filter((f) => f.verified).sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity));
  const unverified = all.filter((f) => !f.verified);
  const scores = computeScores(all);
  const out: string[] = [];
  const host = new URL(ctx.config.baseUrl).host;

  out.push(`# QA Audit Report: ${host}`, '', `- **Date**: ${new Date().toISOString().slice(0, 10)}`, `- **Target**: ${ctx.config.baseUrl} (${ctx.env})`, `- **Run**: ${ctx.runId}`, '');

  // 1. Production banner
  if (ctx.env === 'production') {
    const a = await readApproval(ctx.runDir);
    const approved = (['create', 'edit', 'delete', 'fuzz', 'security'] as const).filter((k) => a[k]);
    out.push(`> ⚠️ Run against PRODUCTION (${host}). Approved: ${approved.length ? approved.join(', ') : 'none (read-only)'}.`, '');
  }

  // 2. Summary
  const count = (s: Severity) => verified.filter((f) => f.severity === s).length;
  out.push('## Summary', '', '| P0 Blockers | P1 Critical | P2 Major | P3 Minor | Unverified |', '| :--- | :--- | :--- | :--- | :--- |',
    `| ${count('P0')} | ${count('P1')} | ${count('P2')} | ${count('P3')} | ${unverified.length} |`, '',
    '### Scorecard (out of 10, verified findings only)', '', '| Security | Accessibility | Performance | UX | Reliability | Overall |',
    '| :--- | :--- | :--- | :--- | :--- | :--- |',
    `| ${scores.security} | ${scores.accessibility} | ${scores.performance} | ${scores.ux} | ${scores.reliability} | **${scores.overall}** |`, '');

  // 3. Persona × scenario grid
  const scen = results.find((r) => r.scan === 'scenarios');
  const grid = (scen?.data as { grid?: { scenario: string; persona: string; status: string; notes?: string }[] } | undefined)?.grid;
  if (grid?.length) {
    out.push('## Persona × Scenario Grid', '', '| Scenario | Persona | Status | Notes |', '| :--- | :--- | :--- | :--- |',
      ...grid.map((g) => `| ${cell(g.scenario)} | ${cell(g.persona)} | ${g.status.toUpperCase()} | ${cell(g.notes ?? '')} |`), '');
  }

  // 4. Auth modules
  const auth = results.find((r) => r.scan === 'auth-flows');
  const ad = auth?.data as { tested?: string[]; skipped?: { module: string; reason: string }[]; manual?: string[] } | undefined;
  out.push('## Auth Modules', '');
  if (!auth) out.push('Not run.', '');
  else {
    out.push(`- **Tested**: ${ad?.tested?.length ? ad.tested.join(', ') : 'none'}`);
    for (const s of ad?.skipped ?? []) out.push(`- **Skipped** ${s.module}: ${s.reason}`);
    if (ad?.manual?.length) out.push('- **Needs a manual check**:', ...ad.manual.map((m) => `  - ${m}`));
    out.push('');
  }

  // 5. Defect log
  out.push('## Defect Log', '');
  if (!verified.length) out.push('No verified defects.', '');
  verified.forEach((f, i) => out.push(defectBlock(f, i + 1), ''));

  // 6. Unverified
  out.push('## Unverified: needs a check', '');
  if (!unverified.length) out.push('None.', '');
  for (const f of unverified) {
    out.push(`- **[${f.severity}] ${f.title}**${f.route ? ` (\`${f.route}\`)` : ''}: ${f.actual}`,
      `  - To confirm: ${f.steps.length ? f.steps.join(' → ') : 'reproduce by hand'}; expected: ${f.expected}`);
  }
  out.push('');

  // 7. Scans skipped or errored
  const notOk = results.filter((r: ScanResult) => r.status !== 'ok');
  out.push('## Scans Skipped or Errored', '');
  if (!notOk.length) out.push('None.', '');
  for (const r of notOk) out.push(`- **${r.scan}**: ${r.status}: ${r.skippedReason ?? r.error ?? 'no reason recorded'}`);
  out.push('');

  // 8. Leftover test data
  const left = (await listCreated(ctx.runDir)).filter((c) => !c.deleted);
  out.push('## Test Data Created and Not Deleted', '');
  if (!left.length) out.push('None.', '');
  else out.push('| Kind | Label | Locator | Via |', '| :--- | :--- | :--- | :--- |',
    ...left.map((c) => `| ${cell(c.kind)} | ${cell(c.label)} | ${cell(c.locator)} | ${c.via} |`), '',
    'Run `cleanup` to remove these (it asks before deleting).', '');

  const text = scrub(out.join('\n'), ctx.secrets);
  const file = join(ctx.runDir, 'report.md');
  await writeFile(file, text);
  return file;
}

export async function run(args: ParsedArgs): Promise<void> {
  if (!args.run) throw new UsageError('--run <id> is required');
  const ctx = await openRun(args.project, args.run);
  console.log(await buildReport(ctx));
}
