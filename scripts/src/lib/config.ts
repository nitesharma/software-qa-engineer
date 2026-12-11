import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

export type Environment = 'local' | 'staging' | 'production';

const AuthModuleName = z.enum([
  'email-password', 'signup', 'reset-password', 'otp', 'magic-link',
  'social', 'sso', 'remember-me', 'logout', 'email-verification',
]);
export type AuthModuleName = z.infer<typeof AuthModuleName>;

const AuthModuleSchema = z.object({
  name: AuthModuleName,
  confirmed: z.boolean(),
  evidence: z.array(z.string()),
});
export type AuthModule = z.infer<typeof AuthModuleSchema>;

const RoleSchema = z.object({
  name: z.string(),
  auth: z.enum(['none', 'ui-form', 'supabase-password', 'clerk-testing-token']),
  usernameEnv: z.string().optional(),
  passwordEnv: z.string().optional(),
  home: z.string().optional(),
});
export type Role = z.infer<typeof RoleSchema>;

export const QaConfigSchema = z.object({
  baseUrl: z.string().url(),
  environment: z.enum(['local', 'staging', 'production']).optional(),
  stagingHosts: z.array(z.string()).default([]),
  devCommand: z.string().optional(),
  viewports: z
    .array(z.object({ name: z.string(), width: z.number().int().positive(), height: z.number().int().positive() }))
    .default([
      { name: 'mobile', width: 390, height: 844 },
      { name: 'desktop', width: 1280, height: 800 },
    ]),
  crawl: z
    .object({
      maxPages: z.number().int().positive().default(50),
      exclude: z.array(z.string()).default(['/logout', '/log-out', '/signout', '/sign-out', '/api/auth/signout']),
    })
    .default({
      maxPages: 50,
      exclude: ['/logout', '/log-out', '/signout', '/sign-out', '/api/auth/signout'],
    }),
  roles: z.array(RoleSchema),
  auth: z.object({
    pages: z.object({
      login: z.string().optional(),
      signup: z.string().optional(),
      reset: z.string().optional(),
    }),
    modules: z.array(AuthModuleSchema),
    mailpitUrl: z.string().optional(),
  }),
  access: z
    .array(z.object({ role: z.string(), allow: z.array(z.string()), deny: z.array(z.string()) }))
    .default([]),
  supabase: z
    .object({ url: z.string(), anonKeyEnv: z.string(), publicTables: z.array(z.string()) })
    .optional(),
  forms: z.object({ skip: z.array(z.string()).default([]) }).default({ skip: [] }),
});
export type QaConfig = z.infer<typeof QaConfigSchema>;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** Validates raw config; throws ConfigError naming each bad zod path. */
export function parseConfig(raw: unknown): QaConfig {
  const parsed = QaConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new ConfigError(`Invalid .qa/config.json:\n${lines.join('\n')}`);
  }
  return parsed.data;
}

export async function loadConfig(projectDir: string): Promise<QaConfig> {
  const file = join(projectDir, '.qa', 'config.json');
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    throw new ConfigError(`Cannot read ${file}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new ConfigError(`${file} is not valid JSON: ${(e as Error).message}`);
  }
  return parseConfig(raw);
}

function isLocalHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost') || host.endsWith('.test');
}

/** Explicit `environment` wins, then local hosts, then exact `stagingHosts` match; anything else is production. */
export function classifyEnvironment(cfg: QaConfig): Environment {
  if (cfg.environment) return cfg.environment;
  const host = new URL(cfg.baseUrl).hostname.toLowerCase();
  if (isLocalHost(host)) return 'local';
  if (cfg.stagingHosts.some((h) => h.toLowerCase() === host)) return 'staging';
  return 'production';
}

/** Parses `.qa/.env` (KEY=value lines, `#` comments). Missing file gives {}. Values are never logged. */
export async function loadSecrets(projectDir: string): Promise<Record<string, string>> {
  let text: string;
  try {
    text = await readFile(join(projectDir, '.qa', '.env'), 'utf8');
  } catch {
    return {};
  }
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq < 1) continue;
    let value = t.slice(eq + 1).trim();
    if (/^(["']).*\1$/.test(value) && value.length >= 2) value = value.slice(1, -1);
    out[t.slice(0, eq).trim()] = value;
  }
  return out;
}
