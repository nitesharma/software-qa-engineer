import { randomBytes } from 'node:crypto';
import { access, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { classifyEnvironment, loadConfig, loadSecrets, type Environment, type QaConfig } from './config.js';

export type Ctx = {
  projectDir: string;
  runId: string;
  runDir: string;
  config: QaConfig;
  env: Environment;
  secrets: Record<string, string>;
};

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function newRunId(now = new Date()): string {
  const d = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const t = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${d}-${t}-${randomBytes(2).toString('hex')}`;
}

async function build(projectDir: string, runId: string): Promise<Ctx> {
  const config = await loadConfig(projectDir);
  return {
    projectDir,
    runId,
    runDir: join(projectDir, '.qa', 'runs', runId),
    config,
    env: classifyEnvironment(config),
    secrets: await loadSecrets(projectDir),
  };
}

export async function createRun(projectDir: string): Promise<Ctx> {
  const ctx = await build(projectDir, newRunId());
  await mkdir(join(ctx.runDir, 'results'), { recursive: true });
  await mkdir(join(ctx.runDir, 'evidence'), { recursive: true });
  return ctx;
}

export async function openRun(projectDir: string, runId: string): Promise<Ctx> {
  if (!/^\d{8}-\d{6}-[0-9a-f]{4}$/.test(runId)) throw new Error(`Invalid run id: ${runId}`);
  const ctx = await build(projectDir, runId);
  try {
    await access(ctx.runDir);
  } catch {
    throw new Error(`Run not found: ${runId}`);
  }
  return ctx;
}
