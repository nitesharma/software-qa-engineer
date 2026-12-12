import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { launchBrowser } from '../src/lib/browser.js';
import { payloads, XSS_MARKER } from '../src/lib/payloads.js';

const contrastPath = fileURLToPath(new URL('../src/browser/contrast-scan.js', import.meta.url));

describe('payloads', () => {
  it('every xss payload carries the marker', () => {
    expect(payloads.xss.length).toBeGreaterThan(0);
    expect(payloads.xss.every((p) => p.includes(XSS_MARKER))).toBe(true);
    expect(XSS_MARKER).toBe('qa-xss-7f3a');
  });
  it('long is 2000 chars', () => {
    expect(payloads.long[0].length).toBe(2000);
  });
  it('whitespace holds real control characters', () => {
    expect(payloads.whitespace).toContain('\n\r\t');
    expect('\n\r\t'.length).toBe(3);
  });
  it('defines every category with entries', () => {
    for (const k of ['empty', 'whitespace', 'long', 'special', 'unicode', 'xss', 'sqli', 'template', 'numeric', 'date'] as const) {
      expect(payloads[k].length, k).toBeGreaterThan(0);
    }
  });
});

describe('contrast-scan.js', () => {
  let browser: Browser;
  beforeAll(async () => { browser = await launchBrowser(); });
  afterAll(async () => { await browser.close(); });

  it('returns the failure object when evaluated as plain text', async () => {
    const page = await browser.newPage();
    await page.goto(`${inject('fixtureUrl')}/low-contrast`);
    const result = (await page.evaluate(readFileSync(contrastPath, 'utf8'))) as {
      totalFailures: number; failures: { ratio: number }[]; needsManualCheck: unknown[];
    };
    expect(result.totalFailures).toBeGreaterThanOrEqual(1);
    expect(result.failures[0].ratio).toBe(1.48);
    expect(result.needsManualCheck).toEqual([]);
    await page.close();
  });
});
