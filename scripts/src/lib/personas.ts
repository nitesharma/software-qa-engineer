import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import matter from 'gray-matter';
import { z } from 'zod';

/**
 * Personas and scenarios are written per project by the agent (from what the app is and who uses it)
 * and approved by the user. Nothing here is hardcoded: this module only reads, validates and
 * flips the status field.
 */
const Status = z.enum(['proposed', 'approved']);

export const PersonaSchema = z.object({
  name: z.string().min(1),
  role: z.string().min(1),
  segment: z.string().optional(),
  age_group: z.string().optional(),
  tech_comfort: z.string().optional(),
  behaviour: z.string().optional(),
  device: z.enum(['mobile', 'desktop']),
  network: z.enum(['normal', 'slow-3g']).default('normal'),
  should_see: z.array(z.string()).default([]),
  should_not_see: z.array(z.string()).default([]),
  rationale: z.string().min(1),
  status: Status,
});
export type Persona = z.infer<typeof PersonaSchema> & { file: string; body: string };

export const ScenarioSchema = z.object({
  name: z.string().min(1),
  personas: z.array(z.string()).min(1),
  goal: z.string().min(1),
  expected: z.array(z.string()).default([]),
  status: Status,
});
export type Scenario = z.infer<typeof ScenarioSchema> & { file: string; body: string };

type Kind = 'persona' | 'scenario';
const dirOf = (projectDir: string, kind: Kind) => join(projectDir, '.qa', kind === 'persona' ? 'personas' : 'scenarios');

async function readItems<T>(projectDir: string, kind: Kind, schema: z.ZodType<T>) {
  const dir = dirOf(projectDir, kind);
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith('.md')).sort();
  const ok: (T & { file: string; body: string })[] = [];
  const invalid: { file: string; error: string }[] = [];
  for (const n of names) {
    const file = join(dir, n);
    try {
      const parsed = matter(await readFile(file, 'utf8'));
      const r = schema.safeParse(parsed.data);
      if (!r.success) {
        invalid.push({ file: n, error: r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ') });
        continue;
      }
      ok.push({ ...(r.data as T), file: n, body: parsed.content.trim() });
    } catch (e) {
      invalid.push({ file: n, error: e instanceof Error ? e.message.split('\n')[0] : String(e) });
    }
  }
  return { ok, invalid };
}

export async function loadPersonas(projectDir: string): Promise<{ approved: Persona[]; proposed: Persona[]; invalid: { file: string; error: string }[] }> {
  const { ok, invalid } = await readItems(projectDir, 'persona', PersonaSchema);
  return { approved: ok.filter((p) => p.status === 'approved'), proposed: ok.filter((p) => p.status === 'proposed'), invalid };
}

export async function loadScenarios(projectDir: string): Promise<{
  runnable: Scenario[]; proposed: Scenario[]; blocked: { name: string; reason: string }[]; invalid: { file: string; error: string }[];
}> {
  const { ok, invalid } = await readItems(projectDir, 'scenario', ScenarioSchema);
  const personas = await loadPersonas(projectDir);
  const status = new Map<string, string>([...personas.approved, ...personas.proposed].map((p) => [p.name, p.status]));
  const runnable: Scenario[] = [];
  const proposed: Scenario[] = [];
  const blocked: { name: string; reason: string }[] = [];
  for (const s of ok) {
    if (s.status !== 'approved') { proposed.push(s); continue; }
    const problem = s.personas
      .map((p) => (!status.has(p) ? `persona ${p} not found` : status.get(p) !== 'approved' ? `persona ${p} not approved` : null))
      .find((x) => x !== null);
    if (problem) blocked.push({ name: s.name, reason: problem });
    else runnable.push(s);
  }
  return { runnable, proposed, blocked, invalid };
}

/** Rewrites only the `status:` line of the matching item's frontmatter; every other byte is kept. */
export async function setStatus(projectDir: string, kind: Kind, name: string, status: 'approved' | 'proposed'): Promise<void> {
  const dir = dirOf(projectDir, kind);
  for (const n of (await readdir(dir).catch(() => [] as string[])).filter((x) => x.endsWith('.md'))) {
    const file = join(dir, n);
    const text = await readFile(file, 'utf8');
    if ((matter(text).data as { name?: string }).name !== name) continue;
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    if (!fm) throw new Error(`${n} has no frontmatter`);
    const start = fm.index + fm[0].indexOf(fm[1]);
    const head = fm[1];
    const next = /^status:.*$/m.test(head) ? head.replace(/^status:.*$/m, `status: ${status}`) : `${head}\nstatus: ${status}`;
    await writeFile(file, text.slice(0, start) + next + text.slice(start + head.length));
    return;
  }
  throw new Error(`${kind} ${name} not found in ${dir}`);
}
