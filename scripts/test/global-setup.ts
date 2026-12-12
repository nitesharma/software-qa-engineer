import type { TestProject } from 'vitest/node';
import { startFixtureServer } from './fixtures/server.js';

declare module 'vitest' {
  export interface ProvidedContext {
    fixtureUrl: string;
  }
}

export default async function setup(project: TestProject) {
  const server = await startFixtureServer();
  project.provide('fixtureUrl', server.url);
  return () => server.close();
}
