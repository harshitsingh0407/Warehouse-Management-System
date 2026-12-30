import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CONTENT_SECURITY_POLICY, SECURITY_HEADERS } from '../security-headers';

/** The nginx copy of the headers must match the TypeScript source of truth exactly. */
describe('security headers', () => {
  const conf = readFileSync(new URL('../nginx-security-headers.conf', import.meta.url), 'utf8');
  const nginx = new Map(
    [...conf.matchAll(/^add_header ([\w-]+) "([^"]*)" always;$/gm)].map((m) => [m[1], m[2]]),
  );

  it('nginx sends every header with the same value', () => {
    expect(Object.fromEntries(nginx)).toEqual(SECURITY_HEADERS);
  });

  it('the policy allows only our own scripts', () => {
    const scriptSrc = CONTENT_SECURITY_POLICY.split('; ').find((d) => d.startsWith('script-src'));
    expect(scriptSrc).toBe("script-src 'self'");
    expect(CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'none'");
    expect(CONTENT_SECURITY_POLICY).not.toContain('unsafe-eval');
  });
});
