import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { buildReport, computeScores } from '../src/commands/report.js';
import { recordCreated, markDeleted, writeApproval } from '../src/lib/approval.js';
import { writeResult, type Finding } from '../src/lib/result.js';
import { createRun } from '../src/lib/run.js';
import { makeProject, minimalConfig } from './helpers.js';

const baseFinding: Finding = { id: 'x', title: 't', severity: 'P3', category: 'ui', verified: true, steps: ['a'], expected: 'e', actual: 'a', evidence: {}, tags: [] };
const f = (severity: Finding['severity'], category: Finding['category'], verified = true, title = `${severity} ${category}`): Finding =>
  ({ ...baseFinding, severity, category, verified, title });

const SECRET = 'super-secret-pass-71';

async function seeded(config: Record<string, unknown> = {}) {
  const dir = await makeProject(minimalConfig(config), { '.qa/.env': `QA_PASS=${SECRET}\n` });
  const ctx = await createRun(dir);
  const t = { startedAt: '', finishedAt: '' };
  await writeResult(ctx.runDir, { scan: 'a11y', status: 'ok', ...t, findings: [f('P2', 'a11y', true, 'Low contrast'), f('P3', 'a11y', false, 'Text over gradient')] });
  await writeResult(ctx.runDir, { scan: 'headers', status: 'ok', ...t, findings: [{ ...f('P0', 'security', true, 'CORS reflects any Origin'), actual: `leaked ${SECRET}` }] });
  await writeResult(ctx.runDir, { scan: 'rls', status: 'skipped', skippedReason: 'no supabase config', ...t, findings: [] });
  await writeResult(ctx.runDir, { scan: 'auth-flows', status: 'ok', ...t, findings: [],
    data: { tested: ['email-password'], skipped: [{ module: 'signup', reason: 'not approved: create' }], manual: ['Try a real password manager by hand.'] } });
  await writeResult(ctx.runDir, { scan: 'scenarios', status: 'ok', ...t, findings: [], data: { grid: [{ scenario: 'Order food', persona: 'Cat parent', status: 'pass' }] } });
  await recordCreated(ctx, { kind: 'account', label: 'qa-test-x', locator: 'user:a@example.test', via: 'ui' });
  await recordCreated(ctx, { kind: 'form submission', label: 'qa-test-x', locator: 'POST /contact', via: 'ui' });
  await markDeleted(ctx.runDir, 'POST /contact');
  return ctx;
}

describe('report', () => {
  it('score formula', () => {
    const s = computeScores([f('P0', 'security'), f('P2', 'a11y'), f('P2', 'a11y'), f('P1', 'security', false)]);
    expect(s.security).toBe(7.5);
    expect(s.accessibility).toBe(9.2);
    expect(s.performance).toBe(10);
    expect(s.overall).toBe(9.3);
  });

  it('writes the sections in order with DEFECT-001 as the P0 and keeps unverified out of the defect log', async () => {
    const ctx = await seeded();
    const text = await readFile(await buildReport(ctx), 'utf8');
    const heads = ['## Summary', '## Persona × Scenario Grid', '## Auth Modules', '## Defect Log', '## Unverified: needs a check', '## Scans Skipped or Errored', '## Test Data Created and Not Deleted'];
    const at = heads.map((h) => text.indexOf(h));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(text).toMatch(/\[DEFECT-001\] \[P0\] CORS reflects any Origin/);
    expect(text).toMatch(/\[DEFECT-002\] \[P2\] Low contrast/);
    const log = text.slice(text.indexOf('## Defect Log'), text.indexOf('## Unverified'));
    expect(log).not.toContain('Text over gradient');
    expect(text.slice(text.indexOf('## Unverified'))).toContain('Text over gradient');
    expect(text).toContain('rls**: skipped: no supabase config');
    expect(text).toContain('Skipped** signup: not approved: create');
    expect(text).not.toContain('PRODUCTION');
  });

  it('lists only leftover created items', async () => {
    const ctx = await seeded();
    const left = (await readFile(await buildReport(ctx), 'utf8')).split('## Test Data Created and Not Deleted')[1];
    expect(left).toContain('user:a@example.test');
    expect(left).not.toContain('POST /contact');
  });

  it('shows the production banner only on production and never prints a secret', async () => {
    const ctx = await seeded({ baseUrl: 'https://shop.example.com', environment: 'production' });
    await writeApproval(ctx.runDir, { create: false, edit: false, delete: false, fuzz: false, security: true, productionHost: 'shop.example.com' });
    const text = await readFile(await buildReport(ctx), 'utf8');
    expect(text).toContain('> ⚠️ Run against PRODUCTION (shop.example.com). Approved: security.');
    expect(text).not.toContain(SECRET);
  });
});
