import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { matchGlob, run as runMatrix } from '../src/commands/auth-matrix.js';
import { UsageError } from '../src/cli.js';
import { writeResult, type ScanResult } from '../src/lib/result.js';
import { createRun } from '../src/lib/run.js';
import { FIXTURE_PASSWORD, startFixtureServer } from './fixtures/server.js';
import { makeProject, minimalConfig } from './helpers.js';

let server: Awaited<ReturnType<typeof startFixtureServer>>;
beforeAll(async () => { server = await startFixtureServer(); });
afterAll(async () => { await server.close(); });

type Row = { role: string; route: string; expected: string; actual: string };

async function matrixRun(access: unknown[], withDiscover = true, extraRoutes: string[] = []) {
  const dir = await makeProject(
    minimalConfig({
      baseUrl: server.url,
      auth: { pages: { login: '/login' }, modules: [] },
      roles: [{ name: 'user', auth: 'ui-form', usernameEnv: 'QA_USER', passwordEnv: 'QA_PASS', home: '/dashboard' }],
      access,
    }),
    { '.qa/.env': `QA_USER=u@example.com\nQA_PASS=${FIXTURE_PASSWORD}\n` },
  );
  const ctx = await createRun(dir);
  if (withDiscover) {
    const routes = ['/dashboard', '/admin', '/billing', '/about', ...extraRoutes];
    await writeResult(ctx.runDir, {
      scan: 'discover', status: 'ok', startedAt: '', finishedAt: '', findings: [],
      data: { byRole: { user: { routes, forms: [], api: [] }, anonymous: { routes: ['/about', '/login'], forms: [], api: [] } }, warnings: [] },
    });
  }
  const args = { command: 'auth-matrix', project: dir, run: ctx.runId, flags: {}, positionals: [] };
  return { ctx, args };
}

describe('auth-matrix', () => {
  it('raises exactly one P0 for user x /admin and classifies a login redirect as deny', async () => {
    const { ctx, args } = await matrixRun([{ role: 'user', allow: ['/dashboard'], deny: ['/admin'] }]);
    await runMatrix(args);
    const res = JSON.parse(await readFile(join(ctx.runDir, 'results', 'auth-matrix.json'), 'utf8')) as ScanResult;
    expect(res.status).toBe('ok');
    expect(res.findings).toHaveLength(1);
    const f = res.findings[0];
    expect(f).toMatchObject({ severity: 'P0', category: 'security', verified: true, route: '/admin' });
    expect(f.evidence.screenshots?.length).toBe(1);
    const matrix = (res.data as { matrix: Row[] }).matrix;
    const row = (role: string, route: string) => matrix.find((r) => r.role === role && r.route === route)!;
    expect(row('user', '/admin')).toMatchObject({ expected: 'deny', actual: 'allow' });
    expect(row('anonymous', '/billing')).toMatchObject({ expected: 'unspecified', actual: 'deny' }); // 200 on the login page
    expect(row('anonymous', '/admin').actual).toBe('deny');
    expect(row('user', '/dashboard')).toMatchObject({ expected: 'allow', actual: 'allow' });
    expect(row('user', '/billing').expected).toBe('unspecified');
  });

  it('raises a P1 functional finding when an allowed page is denied', async () => {
    const { ctx, args } = await matrixRun([{ role: 'anonymous', allow: ['/billing'], deny: [] }]);
    await runMatrix(args);
    const res = JSON.parse(await readFile(join(ctx.runDir, 'results', 'auth-matrix.json'), 'utf8')) as ScanResult;
    expect(res.findings).toHaveLength(1);
    expect(res.findings[0]).toMatchObject({ severity: 'P1', category: 'functional', route: '/billing' });
  });

  it('treats a redirect to a 403 page as deny and any other redirect as an unverified P0', async () => {
    const { ctx, args } = await matrixRun([{ role: 'user', allow: [], deny: ['/to-403', '/to-home'] }], true, ['/to-403', '/to-home']);
    await runMatrix(args);
    const res = JSON.parse(await readFile(join(ctx.runDir, 'results', 'auth-matrix.json'), 'utf8')) as ScanResult;
    const matrix = (res.data as { matrix: Row[] }).matrix;
    expect(matrix.find((r) => r.role === 'user' && r.route === '/to-403')).toMatchObject({ expected: 'deny', actual: 'deny' });
    expect(res.findings).toHaveLength(1);
    expect(res.findings[0]).toMatchObject({ severity: 'P0', verified: false, route: '/to-home' });
    expect(res.findings[0].actual).toContain('redirected to /');
  });

  it('asks for discover results first', async () => {
    const { args } = await matrixRun([], false);
    await expect(runMatrix(args)).rejects.toBeInstanceOf(UsageError);
  });

  it('matches simple globs', () => {
    expect(matchGlob('/admin', '/admin')).toBe(true);
    expect(matchGlob('/admin', '/admin/x')).toBe(false);
    expect(matchGlob('/admin/*', '/admin/x')).toBe(true);
    expect(matchGlob('/admin/*', '/admin/x/y')).toBe(false);
    expect(matchGlob('/admin/**', '/admin/x/y')).toBe(true);
    expect(matchGlob('/admin/**', '/admin')).toBe(true);
    expect(matchGlob('/a.b', '/aXb')).toBe(false);
  });
});
