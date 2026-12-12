import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run as runA11y, slugOf } from '../src/commands/a11y.js';
import { writeResult, type Finding, type ScanResult } from '../src/lib/result.js';
import { createRun } from '../src/lib/run.js';
import { FIXTURE_PASSWORD, startFixtureServer } from './fixtures/server.js';
import { makeProject, minimalConfig } from './helpers.js';

let server: Awaited<ReturnType<typeof startFixtureServer>>;
beforeAll(async () => { server = await startFixtureServer(); });
afterAll(async () => { await server.close(); });

async function scan(routes?: string, discover?: Record<string, string[]>, config: Record<string, unknown> = {}, env?: string) {
  const dir = await makeProject(minimalConfig({ baseUrl: server.url, ...config }), env ? { '.qa/.env': env } : {});
  const ctx = await createRun(dir);
  if (discover) {
    const byRole = Object.fromEntries(Object.entries(discover).map(([k, r]) => [k, { routes: r, forms: [], api: [] }]));
    await writeResult(ctx.runDir, { scan: 'discover', status: 'ok', startedAt: '', finishedAt: '', findings: [], data: { byRole, warnings: [] } });
  }
  await runA11y({ command: 'a11y', project: dir, run: ctx.runId, flags: routes ? { routes } : {}, positionals: [] });
  const res = JSON.parse(await readFile(join(ctx.runDir, 'results', 'a11y.json'), 'utf8')) as ScanResult;
  return { ctx, res };
}
const on = (fs: Finding[], vp: string) => fs.filter((f) => f.viewport === vp);

describe('a11y', () => {
  it('reports a P2 contrast finding with the worst ratio and a screenshot', async () => {
    const { ctx, res } = await scan('/low-contrast');
    expect(res.status).toBe('ok');
    const f = res.findings.filter((x) => x.tags.includes('contrast'));
    expect(f).toHaveLength(2); // one per viewport
    expect(f[0]).toMatchObject({ severity: 'P2', category: 'a11y', verified: true, route: '/low-contrast' });
    expect(f[0].evidence.computed?.ratio).toBe('1.48');
    const shot = f[0].evidence.screenshots?.[0];
    expect(shot).toMatch(/^evidence\/a11y-low-contrast-[0-9a-f]{6}-mobile\.png$/);
    expect((await readFile(join(ctx.runDir, shot!))).length).toBeGreaterThan(100);
  });

  it('reports overflow on mobile only', async () => {
    const { res } = await scan('/wide');
    const f = res.findings.filter((x) => x.tags.includes('overflow'));
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: 'P2', viewport: 'mobile', route: '/wide' });
  });

  it('reports axe button-name and a target-size finding on /tiny-buttons', async () => {
    const { res } = await scan('/tiny-buttons');
    const axe = res.findings.filter((x) => x.tags.includes('axe:button-name'));
    expect(axe).toHaveLength(2);
    expect(axe[0]).toMatchObject({ severity: 'P1' });
    expect(axe[0].evidence.selector).toBeTruthy();
    const size = on(res.findings, 'mobile').filter((x) => x.tags.includes('target-size'));
    expect(size).toHaveLength(1);
    expect(size[0].severity).toBe('P3');
    expect(on(res.findings, 'desktop').some((x) => x.tags.includes('target-size'))).toBe(false);
  });

  it('produces zero findings for the clean home page', async () => {
    const { res } = await scan('/');
    expect(res.findings).toEqual([]);
  });

  it('uses discover routes once per route, tagged with the first role', async () => {
    const { res } = await scan(undefined, { anonymous: ['/wide'], user: ['/wide', '/low-contrast'] });
    const wide = res.findings.filter((x) => x.route === '/wide');
    expect(wide).toHaveLength(1);
    expect(wide[0].tags).toContain('role:anonymous');
    expect(res.findings.some((x) => x.route === '/low-contrast' && x.tags.includes('role:user'))).toBe(false);
  });

  it('falls back to / with a warning when nothing was discovered', async () => {
    const { res } = await scan();
    expect(res.findings).toEqual([]);
    expect((res.data as { warnings: string[] }).warnings.join(' ')).toMatch(/discover/i);
  });

  it('never writes field values into the result file', async () => {
    const { ctx, res } = await scan('/secret-field');
    const f = res.findings.find((x) => x.tags.includes('contrast'));
    expect(f?.actual).toContain('<form field>');
    expect(await readFile(join(ctx.runDir, 'results', 'a11y.json'), 'utf8')).not.toContain('sk_live_SECRET123');
  });

  it('reports small tap targets once per page and viewport, not again through axe', async () => {
    const { res } = await scan('/tiny-buttons');
    expect(res.findings.filter((x) => x.tags.includes('axe:target-size'))).toEqual([]);
    expect(res.findings.filter((x) => x.tags.includes('target-size'))).toHaveLength(1);
  });
  it('ignores visually hidden inputs and skip links for target size', async () => {
    const { res } = await scan('/hidden-inputs');
    expect(res.findings.filter((x) => x.tags.includes('target-size'))).toEqual([]);
  });

  it('ignores hidden off-canvas overflow but still reports real overflow', async () => {
    expect((await scan('/offcanvas')).res.findings.filter((x) => x.tags.includes('overflow'))).toEqual([]);
    expect((await scan('/wide')).res.findings.filter((x) => x.tags.includes('overflow'))).toHaveLength(1);
  });

  it('gives /a/b and /a-b, and / and /home, different screenshot names', async () => {
    expect(slugOf('/a/b')).not.toBe(slugOf('/a-b'));
    expect(slugOf('/')).not.toBe(slugOf('/home'));
    const { res } = await scan('/a/b,/a-b,/wide');
    const shots = new Set(res.findings.flatMap((f) => f.evidence.screenshots ?? []));
    expect(shots.size).toBe(1); // only /wide (mobile) has findings; /a/b and /a-b are clean
  });

  it('turns text over a gradient into an unverified finding', async () => {
    const { res } = await scan('/gradient');
    const f = res.findings.filter((x) => x.tags.includes('manual-check'));
    expect(f.length).toBeGreaterThan(0);
    expect(f[0].verified).toBe(false);
  });

  it('scans a role-only route with the session on both viewports', async () => {
    const { res } = await scan(
      undefined,
      { user: ['/members'] },
      { auth: { pages: { login: '/login' }, modules: [] }, roles: [{ name: 'user', auth: 'ui-form', usernameEnv: 'QA_USER', passwordEnv: 'QA_PASS', home: '/dashboard' }] },
      `QA_USER=u@example.com\nQA_PASS=${FIXTURE_PASSWORD}\n`,
    );
    const f = res.findings.filter((x) => x.route === '/members' && x.tags.includes('contrast'));
    expect(f.map((x) => x.viewport).sort()).toEqual(['desktop', 'mobile']);
    expect(f.every((x) => x.tags.includes('role:user'))).toBe(true);
  });

  it('skips pages that answer 4xx or bounce a role to login, with a warning', async () => {
    const { res } = await scan('/no-such-page');
    expect(res.findings).toEqual([]);
    expect((res.data as { warnings: string[] }).warnings.join(' ')).toMatch(/HTTP 404/);
  });
});
