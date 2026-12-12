import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { run as recordScenario } from '../src/commands/record-scenario.js';
import { loadPersonas, loadScenarios, setStatus } from '../src/lib/personas.js';
import type { ScanResult } from '../src/lib/result.js';
import { createRun } from '../src/lib/run.js';
import { makeProject, minimalConfig } from './helpers.js';

const persona = (name: string, status: string, extra = 'rationale: Made up for the test.') => `---
name: ${name}
role: user
segment: example segment
device: mobile
should_see: [prices]
should_not_see: [admin menu]
${extra}
status: ${status}
---

Free text about ${name}.
`;
const scenario = (name: string, personas: string[], status: string) => `---
name: ${name}
personas: [${personas.join(', ')}]
goal: Do the thing
expected: [It works]
status: ${status}
---

1. Open the page.
2. Do the thing.
`;

describe('personas and scenarios', () => {
  it('blocks an approved scenario whose persona is only proposed or missing', async () => {
    const dir = await makeProject(minimalConfig(), {
      '.qa/personas/a.md': persona('Alpha', 'approved'),
      '.qa/personas/b.md': persona('Beta', 'proposed'),
      '.qa/scenarios/one.md': scenario('One', ['Alpha'], 'approved'),
      '.qa/scenarios/two.md': scenario('Two', ['Alpha', 'Beta'], 'approved'),
      '.qa/scenarios/three.md': scenario('Three', ['Gamma'], 'approved'),
      '.qa/scenarios/four.md': scenario('Four', ['Alpha'], 'proposed'),
    });
    const s = await loadScenarios(dir);
    expect(s.runnable.map((x) => x.name)).toEqual(['One']);
    expect(s.proposed.map((x) => x.name)).toEqual(['Four']);
    expect(s.blocked).toEqual(expect.arrayContaining([
      { name: 'Two', reason: 'persona Beta not approved' },
      { name: 'Three', reason: 'persona Gamma not found' },
    ]));
  });

  it('setStatus changes only the status line', async () => {
    const original = persona('Beta', 'proposed');
    const dir = await makeProject(minimalConfig(), { '.qa/personas/b.md': original });
    await setStatus(dir, 'persona', 'Beta', 'approved');
    const after = await readFile(join(dir, '.qa/personas/b.md'), 'utf8');
    expect(after).toBe(original.replace('status: proposed', 'status: approved'));
    expect((await loadPersonas(dir)).approved.map((p) => p.name)).toEqual(['Beta']);
  });

  it('lists a persona without a rationale as invalid', async () => {
    const dir = await makeProject(minimalConfig(), { '.qa/personas/x.md': persona('NoWhy', 'approved', '') });
    const p = await loadPersonas(dir);
    expect(p.approved).toEqual([]);
    expect(p.invalid[0]).toMatchObject({ file: 'x.md' });
    expect(p.invalid[0].error).toMatch(/rationale/);
  });

  it('ships no persona or scenario files in the tool itself', async () => {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const hits: string[] = [];
    const walk = async (d: string): Promise<void> => {
      for (const e of await readdir(d, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === 'test') continue;
        const p = join(d, e.name);
        if (e.isDirectory()) await walk(p);
        else if (/\/(personas|scenarios)\/[^/]+\.md$/.test(p)) hits.push(relative(root, p));
      }
    };
    await walk(root);
    expect(hits).toEqual([]);
  });

  it('record-scenario builds a grid row per scenario × persona', async () => {
    const dir = await makeProject(minimalConfig());
    const ctx = await createRun(dir);
    const rec = (p: string, status: string) =>
      recordScenario({ command: 'record-scenario', project: dir, run: ctx.runId, flags: { scenario: 'One', persona: p, status }, positionals: [] });
    await rec('Alpha', 'pass');
    await rec('Beta', 'fail');
    await rec('Beta', 'blocked'); // re-recording replaces the row
    const res = JSON.parse(await readFile(join(ctx.runDir, 'results', 'scenarios.json'), 'utf8')) as ScanResult;
    expect((res.data as { grid: unknown[] }).grid).toEqual([
      { scenario: 'One', persona: 'Alpha', status: 'pass' },
      { scenario: 'One', persona: 'Beta', status: 'blocked' },
    ]);
  });
});
