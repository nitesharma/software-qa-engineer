import type { ParsedArgs } from '../cli.js';
import { UsageError } from '../cli.js';
import { openRun, type Ctx } from '../lib/run.js';
import { runScan, type Finding, type ScanOutput } from '../lib/result.js';

const LIMIT = 20;
const TIMEOUT_MS = 10_000;

type TableRow = { table: string; anonRows: number; aRows: number; bRows: number; identicalAB: boolean };

/** Signs a supabase-password role in and returns its access token (never written anywhere). */
async function tokenFor(ctx: Ctx, base: string, anon: string, role: { name: string; usernameEnv?: string; passwordEnv?: string }): Promise<string> {
  const email = role.usernameEnv ? ctx.secrets[role.usernameEnv] : undefined;
  const password = role.passwordEnv ? ctx.secrets[role.passwordEnv] : undefined;
  if (!email || !password) throw new Error(`role ${role.name}: ${role.usernameEnv ?? 'usernameEnv'} / ${role.passwordEnv ?? 'passwordEnv'} missing from .qa/.env`);
  const res = await fetch(`${base}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: anon, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`role ${role.name}: Supabase token endpoint returned HTTP ${res.status}`);
  const token = ((await res.json()) as { access_token?: string }).access_token;
  if (!token) throw new Error(`role ${role.name}: no access_token in the token response`);
  return token;
}

/** Read-only probe: GET with limit=20. Returns the rows, or null when the request is refused. */
async function readRows(base: string, anon: string, table: string, token?: string): Promise<{ rows: unknown[] | null; status: number }> {
  const res = await fetch(`${base}/rest/v1/${encodeURIComponent(table)}?select=*&limit=${LIMIT}`, {
    headers: { apikey: anon, authorization: `Bearer ${token ?? anon}`, accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) return { rows: null, status: res.status };
  const body = (await res.json().catch(() => null)) as unknown;
  return { rows: Array.isArray(body) ? body : null, status: res.status };
}

/** Sorted JSON of each row, so identical sets compare equal regardless of order. */
const fingerprint = (rows: unknown[]) => JSON.stringify(rows.map((r) => JSON.stringify(r)).sort());

export async function rlsScan(ctx: Ctx): Promise<ScanOutput> {
  const sb = ctx.config.supabase;
  if (!sb) return { findings: [], skippedReason: 'no supabase config' };
  const anon = ctx.secrets[sb.anonKeyEnv];
  if (!anon) return { findings: [], skippedReason: `${sb.anonKeyEnv} is missing from .qa/.env` };
  const base = sb.url.replace(/\/$/, '');
  const warnings: string[] = [];

  const spec = await fetch(`${base}/rest/v1/`, { headers: { apikey: anon, authorization: `Bearer ${anon}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!spec.ok) return { findings: [], skippedReason: `could not list tables: HTTP ${spec.status}` };
  const doc = (await spec.json()) as { paths?: Record<string, unknown>; definitions?: Record<string, unknown> };
  const tables = Object.keys(doc.paths ?? {})
    .map((p) => p.replace(/^\//, ''))
    .filter((t) => t && !t.startsWith('rpc/') && !t.includes('/'));

  const users = ctx.config.roles.filter((r) => r.auth === 'supabase-password').slice(0, 2);
  const tokens: string[] = [];
  for (const u of users) {
    try {
      tokens.push(await tokenFor(ctx, base, anon, u));
    } catch (e) {
      warnings.push(e instanceof Error ? e.message : String(e));
    }
  }
  if (tokens.length < 2) warnings.push('fewer than two supabase-password roles signed in: the A/B comparison was skipped');

  const findings: Finding[] = [];
  const out: TableRow[] = [];
  const isPublic = (t: string) => sb.publicTables.includes(t);
  for (const table of tables) {
    const a0 = await readRows(base, anon, table);
    const aR = tokens[0] ? await readRows(base, anon, table, tokens[0]) : { rows: null, status: 0 };
    const bR = tokens[1] ? await readRows(base, anon, table, tokens[1]) : { rows: null, status: 0 };
    const anonRows = a0.rows?.length ?? 0;
    const aRows = aR.rows?.length ?? 0;
    const bRows = bR.rows?.length ?? 0;
    const identicalAB = !!(aR.rows && bR.rows && aRows > 0 && fingerprint(aR.rows) === fingerprint(bR.rows));
    out.push({ table, anonRows, aRows, bRows, identicalAB });
    if (isPublic(table)) continue;
    const url = `${base}/rest/v1/${table}?select=*&limit=${LIMIT}`;
    if (anonRows > 0) {
      findings.push({
        id: `rls-${findings.length + 1}`,
        title: `Anonymous visitors can read table ${table}`,
        severity: 'P0', category: 'security', verified: true,
        steps: [`GET ${url} with only the anon key (no user session)`],
        expected: `Table ${table} returns no rows without a signed-in user (it is not in publicTables)`,
        actual: `${anonRows} row(s) returned to an anonymous request`,
        evidence: { requests: [{ method: 'GET', url, status: a0.status }], computed: { table, anonRows: String(anonRows) } },
        suggestedFix: `Enable RLS on ${table} and add a policy that requires auth.uid(); or list it in supabase.publicTables if it is meant to be public.`,
        tags: ['security', 'rls', `table:${table}`],
      });
    }
    if (identicalAB) {
      findings.push({
        id: `rls-${findings.length + 1}`,
        title: `possible missing per-user RLS on ${table}`,
        severity: 'P1', category: 'security', verified: false,
        steps: [`GET ${url} as ${users[0].name}`, `GET ${url} as ${users[1].name}`, 'Compare the row sets'],
        expected: 'Each user sees only their own rows',
        actual: `Both users got the same ${aRows} row(s); this may be intended shared data, so it needs a check`,
        evidence: { requests: [{ method: 'GET', url, status: aR.status }, { method: 'GET', url, status: bR.status }], computed: { table, rows: String(aRows) } },
        suggestedFix: 'check RLS policy uses auth.uid()',
        tags: ['security', 'rls', `table:${table}`],
      });
    }
  }
  return { findings, data: { tables: out, warnings } };
}

export async function run(args: ParsedArgs): Promise<void> {
  if (!args.run) throw new UsageError('--run <id> is required');
  const ctx = await openRun(args.project, args.run);
  const result = await runScan('rls', ctx, rlsScan);
  const d = result.data as { tables: TableRow[]; warnings: string[] } | undefined;
  console.log(JSON.stringify({
    status: result.status,
    ...(result.skippedReason ? { skippedReason: result.skippedReason } : {}),
    ...(result.error ? { error: result.error } : {}),
    tables: d?.tables.length ?? 0,
    findings: result.findings.length,
    warnings: d?.warnings ?? [],
  }));
}
