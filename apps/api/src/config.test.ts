import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const DATABASE_URL = 'postgres://khata:khata@localhost:5432/khata';

describe('loadConfig', () => {
  it('applies defaults', () => {
    expect(loadConfig({ DATABASE_URL })).toEqual({
      NODE_ENV: 'development',
      HOST: '127.0.0.1',
      PORT: 3000,
      DATABASE_URL,
      LOG_LEVEL: 'info',
      SHUTDOWN_TIMEOUT_MS: 10_000,
    });
  });

  it('converts numbers from their string form', () => {
    expect(loadConfig({ DATABASE_URL, PORT: '8080' }).PORT).toBe(8080);
  });

  it.each([
    ['DATABASE_URL', {}],
    ['DATABASE_URL', { DATABASE_URL: 'mysql://localhost/khata' }],
    ['PORT', { DATABASE_URL, PORT: '70000' }],
    ['PORT', { DATABASE_URL, PORT: '' }],
    ['LOG_LEVEL', { DATABASE_URL, LOG_LEVEL: 'loud' }],
  ])('names %s when it is wrong', (name, env) => {
    expect(() => loadConfig(env)).toThrow(name);
  });

  it('does not repeat a secret in the error', () => {
    expect(() => loadConfig({ DATABASE_URL: 'hunter2-not-a-url' })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('hunter2') as string }),
    );
  });
});
