import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { ParsedArgs } from '../cli.js';

async function readIfExists(p: string): Promise<string | null> {
  try { return await readFile(p, 'utf8'); } catch { return null; }
}

async function detectDevCommand(projectDir: string): Promise<string | null> {
  const text = await readIfExists(join(projectDir, 'package.json'));
  if (!text) return null;
  try {
    const scripts = (JSON.parse(text) as { scripts?: Record<string, string> }).scripts ?? {};
    if (scripts.dev) return 'npm run dev';
    if (scripts.start) return 'npm run start';
  } catch { /* unreadable package.json: no dev command */ }
  return null;
}

const PLAYWRIGHT_CONFIG = (baseUrl: string) => `import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  reporter: 'json',
  // replay sets QA_BASE_URL from .qa/config.json; the literal is the fallback for running specs by hand.
  use: { baseURL: process.env.QA_BASE_URL ?? ${JSON.stringify(baseUrl)} },
});
`;

export async function run(args: ParsedArgs): Promise<void> {
  const baseUrl = args.flags['base-url'];
  if (typeof baseUrl !== 'string') throw new Error('init requires --base-url <url>');
  try { new URL(baseUrl); } catch { throw new Error(`Invalid --base-url: ${baseUrl}`); }

  const dir = args.project;
  const qa = join(dir, '.qa');
  const created: string[] = [];
  const note = (p: string) => created.push(relative(dir, p));
  const devCommand = await detectDevCommand(dir);

  for (const d of [qa, join(qa, 'personas'), join(qa, 'scenarios'), join(qa, 'tests', 'web')]) await mkdir(d, { recursive: true });

  const writeNew = async (p: string, content: string, mode?: number) => {
    try { await writeFile(p, content, { flag: 'wx', ...(mode ? { mode } : {}) }); note(p); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  };
  const config = {
    baseUrl,
    stagingHosts: [],
    ...(devCommand ? { devCommand } : {}),
    roles: [],
    auth: { pages: {}, modules: [] },
  };
  await writeNew(join(qa, 'config.json'), JSON.stringify(config, null, 2) + '\n');
  await writeNew(join(qa, 'tests', 'web', 'playwright.config.ts'), PLAYWRIGHT_CONFIG(baseUrl));
  await writeNew(join(qa, '.env'), '', 0o600); // secrets: owner-only

  const ignorePath = join(dir, '.gitignore');
  const existing = await readIfExists(ignorePath);
  const have = new Set((existing ?? '').split(/\r?\n/).map((l) => l.trim()));
  const missing = ['.qa/runs/', '.qa/.env'].filter((l) => !have.has(l));
  if (missing.length) {
    const prefix = existing && !existing.endsWith('\n') ? '\n' : '';
    await appendFile(ignorePath, prefix + missing.join('\n') + '\n');
    if (existing === null) note(ignorePath);
  }

  console.log(JSON.stringify({ created, devCommand }));
}
