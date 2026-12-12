import type { ParsedArgs } from '../cli.js';
import { UsageError } from '../cli.js';
import { loadConfig } from '../lib/config.js';
import { loadPersonas, loadScenarios, setStatus } from '../lib/personas.js';

const brief = <T extends { name: string; file: string }>(xs: T[]) => xs.map((x) => ({ name: x.name, file: x.file }));

export async function run(args: ParsedArgs): Promise<void> {
  const approve = args.flags.approve;
  if (approve !== undefined) {
    const m = typeof approve === 'string' ? /^(persona|scenario):(.+)$/.exec(approve) : null;
    if (!m) throw new UsageError('--approve takes persona:<name> or scenario:<name>');
    await setStatus(args.project, m[1] as 'persona' | 'scenario', m[2], 'approved');
    console.log(JSON.stringify({ approved: `${m[1]}:${m[2]}` }));
    return;
  }
  const roleCheck = args.flags['role-check'];
  if (roleCheck !== undefined) {
    if (typeof roleCheck !== 'string' || !roleCheck) throw new UsageError('--role-check takes a role name');
    const config = await loadConfig(args.project);
    const roles = config.roles.map((r) => r.name);
    if (!roles.includes(roleCheck)) {
      throw new UsageError(`role ${roleCheck} is not in config.roles (${roles.join(', ') || 'none configured'})`);
    }
    console.log(JSON.stringify({ role: roleCheck, ok: true }));
    return;
  }
  const p = await loadPersonas(args.project);
  const s = await loadScenarios(args.project);
  console.log(JSON.stringify({
    approved: brief(p.approved),
    proposed: brief(p.proposed),
    invalid: [...p.invalid, ...s.invalid],
    scenarios: { runnable: brief(s.runnable), proposed: brief(s.proposed), blocked: s.blocked },
  }));
}
