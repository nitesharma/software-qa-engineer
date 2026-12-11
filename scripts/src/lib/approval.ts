import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Ctx } from './run.js';

export type Category = 'create' | 'edit' | 'delete' | 'fuzz' | 'security';
export const CATEGORIES: Category[] = ['create', 'edit', 'delete', 'fuzz', 'security'];

export type Approval = Record<Category, boolean> & { productionHost?: string; approvedAt?: string };
export type CreatedItem = { kind: string; label: string; locator: string; via: 'ui' | 'api' };

const none = (): Approval => ({ create: false, edit: false, delete: false, fuzz: false, security: false });

export async function readApproval(runDir: string): Promise<Approval> {
  try {
    const file = join(runDir, 'approval.json');
    const text = await readFile(file, 'utf8');
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      // Fail closed: never treat an unreadable approval as "approved" or silently as "none".
      throw new Error(`Corrupt approval file (invalid JSON): ${file}`);
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new Error(`Corrupt approval file (not an object): ${file}`);
    }
    return { ...none(), ...raw };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return none();
    throw e;
  }
}

export async function writeApproval(runDir: string, a: Approval): Promise<void> {
  await mkdir(runDir, { recursive: true });
  await writeFile(join(runDir, 'approval.json'), JSON.stringify(a, null, 2) + '\n');
}

export function can(ctx: Ctx, a: Approval, action: Category): { ok: true } | { ok: false; reason: string } {
  if (a[action] !== true) return { ok: false, reason: `not approved: ${action}` };
  if (ctx.env === 'production') {
    const host = new URL(ctx.config.baseUrl).hostname;
    if (a.productionHost !== host) return { ok: false, reason: `production not confirmed for ${host}` };
  }
  return { ok: true };
}

export function testLabel(runId: string): string {
  return `qa-test-${runId}`;
}

const createdFile = (runDir: string) => join(runDir, 'created.jsonl');

/** Appends one record, starting with a newline so a partial last line (crash mid-append) can't swallow it. Blank lines are skipped on read. */
async function appendRecord(runDir: string, rec: object): Promise<void> {
  await mkdir(runDir, { recursive: true });
  await appendFile(createdFile(runDir), '\n' + JSON.stringify(rec) + '\n');
}

export async function recordCreated(ctx: Ctx, item: CreatedItem): Promise<void> {
  await appendRecord(ctx.runDir, item);
}

export async function markDeleted(runDir: string, locator: string): Promise<void> {
  await appendRecord(runDir, { locator, deleted: true });
}

export async function listCreated(runDir: string): Promise<(CreatedItem & { deleted: boolean })[]> {
  let text: string;
  try {
    text = await readFile(createdFile(runDir), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
  const items = new Map<string, CreatedItem & { deleted: boolean }>();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let rec: any;
    try {
      rec = JSON.parse(line);
    } catch {
      console.warn(`warning: skipping unreadable line in ${createdFile(runDir)}: ${line.slice(0, 80)}`);
      continue;
    }
    if (typeof rec !== 'object' || rec === null || typeof rec.locator !== 'string') {
      console.warn(`warning: skipping malformed record in ${createdFile(runDir)}: ${line.slice(0, 80)}`);
      continue;
    }
    if (rec.deleted === true && rec.kind === undefined) {
      const it = items.get(rec.locator);
      if (it) it.deleted = true;
    } else {
      items.set(rec.locator, { ...rec, deleted: false });
    }
  }
  return [...items.values()];
}
