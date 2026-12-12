import { access, constants, readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import matter from 'gray-matter';
import { describe, expect, it } from 'vitest';
import { commands } from '../src/cli.js';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

async function mdFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await mdFiles(p)));
    else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

describe('skill docs', () => {
  it('mentions every CLI command in SKILL.md', async () => {
    const skill = await readFile(join(repo, 'SKILL.md'), 'utf8');
    const missing = Object.keys(commands).filter((c) => !new RegExp(`\`(\\$QA )?${c}[\` ]`).test(skill));
    expect(missing).toEqual([]);
  });

  it('has only relative links that resolve', async () => {
    const files = [join(repo, 'SKILL.md'), ...(await mdFiles(join(repo, 'references')))];
    const broken: string[] = [];
    for (const f of files) {
      const text = await readFile(f, 'utf8');
      for (const m of text.matchAll(/\]\(([^)#\s]+)(#[^)]*)?\)/g)) {
        const target = m[1];
        if (/^[a-z]+:/i.test(target)) continue;
        try { await access(resolve(dirname(f), target)); } catch { broken.push(`${f.slice(repo.length + 1)} -> ${target}`); }
      }
    }
    expect(broken).toEqual([]);
  });

  it('is named qa', async () => {
    expect(matter(await readFile(join(repo, 'SKILL.md'), 'utf8')).data.name).toBe('qa');
  });

  it('shows waitForTimeout only in a "never" sentence', async () => {
    const lines = (await readFile(join(repo, 'SKILL.md'), 'utf8')).split('\n').filter((l) => l.includes('waitForTimeout('));
    expect(lines.every((l) => /never/i.test(l))).toBe(true);
  });

  it('ships an executable install.sh', async () => {
    await expect(access(join(repo, 'install.sh'), constants.X_OK)).resolves.toBeUndefined();
  });
});

describe('cli entry', () => {
  it('loads every command through the real entry point (no import deadlock)', async () => {
    const { execFile } = await import('node:child_process');
    const { createRun } = await import('../src/lib/run.js');
    const { makeProject, minimalConfig } = await import('./helpers.js');
    const ctx = await createRun(await makeProject(minimalConfig()));
    const cli = join(repo, 'scripts', 'src', 'cli.ts');
    const tsx = join(repo, 'scripts', 'node_modules', '.bin', 'tsx');
    const code = await new Promise<number>((res) => {
      execFile(tsx, [cli, 'report', '--project', ctx.projectDir, '--run', ctx.runId], (err) => res(err ? (err.code as number) : 0));
    });
    expect(code).toBe(0);
  }, 60_000);
});

describe('symlinked install', () => {
  it('runs through a symlinked install path (~/.claude/skills/qa)', async () => {
    const { execFile } = await import('node:child_process');
    const { mkdtemp, symlink } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const link = join(await mkdtemp(join(tmpdir(), 'qa-link-')), 'qa');
    await symlink(repo, link);
    const tsx = join(repo, 'scripts', 'node_modules', '.bin', 'tsx');
    const out = await new Promise<{ code: number; stderr: string }>((res) => {
      execFile(tsx, [join(link, 'scripts', 'src', 'cli.ts')], (err, _o, stderr) => res({ code: err ? (err.code as number) : 0, stderr }));
    });
    expect(out.code).toBe(2); // main() ran: no command given is a usage error
    expect(out.stderr).toContain('Unknown command');
  }, 60_000);
});
