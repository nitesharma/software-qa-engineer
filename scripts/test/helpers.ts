import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { inject } from 'vitest';

/** Smallest valid config pointing at the fixture server. */
export function minimalConfig(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { baseUrl: inject('fixtureUrl'), roles: [], auth: { pages: {}, modules: [] }, ...extra };
}

/** Creates a temp project dir with .qa/config.json plus any extra files (relative path -> content). */
export async function makeProject(config: Record<string, unknown>, extraFiles: Record<string, string> = {}): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'qa-project-'));
  const files: Record<string, string> = { '.qa/config.json': JSON.stringify(config), ...extraFiles };
  for (const [rel, content] of Object.entries(files)) {
    const p = join(dir, rel);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, content);
  }
  return dir;
}
