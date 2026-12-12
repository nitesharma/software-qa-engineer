import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { run as runFuzz } from '../src/commands/fuzz.js';
import type { FormInfo } from '../src/commands/discover.js';
import { writeApproval } from '../src/lib/approval.js';
import { writeResult, type ScanResult } from '../src/lib/result.js';
import { createRun } from '../src/lib/run.js';
import { fixtureContacts, startFixtureServer } from './fixtures/server.js';
import { makeProject, minimalConfig } from './helpers.js';

let server: Awaited<ReturnType<typeof startFixtureServer>>;
beforeAll(async () => { server = await startFixtureServer(); });
afterAll(async () => { await server.close(); });
beforeEach(() => { fixtureContacts.length = 0; });

const f = (name: string, type = 'text', required = false) => ({ name, label: name, type, required, autocomplete: null });
const FORMS: FormInfo[] = [
  { route: '/contact', selector: '#contact', action: '/contact', method: 'post', inForm: true,
    fields: [f('name'), f('email', 'email', true), f('message', 'textarea'), f('topic')] },
  { route: '/search', selector: '#search', action: '/search', method: 'get', inForm: true, fields: [f('q', 'search')] },
  { route: '/checkout', selector: '#pay', action: '/checkout', method: 'post', inForm: true, fields: [f('cardNumber'), f('zip')] },
];

async function scan(approved: boolean) {
  const dir = await makeProject(minimalConfig({ baseUrl: server.url }));
  const ctx = await createRun(dir);
  await writeResult(ctx.runDir, { scan: 'discover', status: 'ok', startedAt: '', finishedAt: '', findings: [],
    data: { byRole: { anonymous: { routes: ['/contact', '/search', '/checkout'], forms: FORMS, api: [] } }, warnings: [] } });
  if (approved) await writeApproval(ctx.runDir, { create: true, edit: false, delete: false, fuzz: true, security: false });
  await runFuzz({ command: 'fuzz', project: dir, run: ctx.runId, flags: {}, positionals: [] });
  return JSON.parse(await readFile(join(ctx.runDir, 'results', 'fuzz.json'), 'utf8')) as ScanResult;
}

describe('fuzz', () => {
  it('is skipped without approval and submits nothing', async () => {
    const res = await scan(false);
    expect(res.status).toBe('skipped');
    expect(res.skippedReason).toMatch(/not approved: fuzz/);
    expect(fixtureContacts).toHaveLength(0);
  });

  it('finds the XSS and the 500, keeps going after the dialog, and leaves /search clean', async () => {
    const res = await scan(true);
    expect(res.status).toBe('ok');
    const xss = res.findings.filter((x) => x.tags.includes('xss'));
    expect(xss).toHaveLength(1);
    expect(xss[0]).toMatchObject({ severity: 'P0', category: 'security', route: '/contact' });
    expect(xss[0].tags).toContain('field:message');
    expect(xss[0].steps.join(' ')).toContain('qa-xss-7f3a');
    const err = res.findings.filter((x) => x.tags.includes('5xx'));
    expect(err).toHaveLength(1);
    expect(err[0]).toMatchObject({ severity: 'P1', category: 'functional' });
    expect(err[0].tags).toContain('field:name');
    expect(err[0].evidence.computed?.category).toBe('long');
    // the field after `message` was still fuzzed: its submissions reached the server
    expect(fixtureContacts.some((c) => c.topic === '{{7*7}}')).toBe(true);
    expect(res.findings.filter((x) => x.route === '/search')).toEqual([]);
    const data = res.data as { skippedForms: { route: string; reason: string }[] };
    expect(data.skippedForms).toContainEqual(expect.objectContaining({ route: '/checkout', reason: 'payment field' }));
  }, 120_000);
});
