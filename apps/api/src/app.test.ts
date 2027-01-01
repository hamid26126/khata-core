import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';

const ready = () => Promise.resolve();
const UUID = /^[0-9a-f-]{36}$/;

describe('health and readiness', () => {
  it('reports health without consulting the database', async () => {
    const app = buildApp({ checkReady: () => Promise.reject(new Error('down')) });
    const response = await app.inject('/health');

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });

  it('is ready when the check passes', async () => {
    const response = await buildApp({ checkReady: ready }).inject('/ready');

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ready' });
  });

  it('answers 503 without leaking why the check failed', async () => {
    const app = buildApp({
      checkReady: () => Promise.reject(new Error('password failed for user khata')),
    });
    const response = await app.inject('/ready');

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: 'unavailable' });
  });

  it('answers 503 when the check hangs', async () => {
    const app = buildApp({
      checkReady: () => new Promise<void>(() => undefined),
      readyTimeoutMs: 20,
    });

    expect((await app.inject('/ready')).statusCode).toBe(503);
  });
});

describe('request ids', () => {
  const idFor = async (given?: string): Promise<unknown> => {
    const headers = given === undefined ? {} : { 'x-request-id': given };
    const response = await buildApp({ checkReady: ready }).inject({ url: '/health', headers });
    return response.headers['x-request-id'];
  };

  it('creates one when the caller sends none', async () => {
    expect(await idFor()).toMatch(UUID);
  });

  it('keeps a well-formed id from the caller', async () => {
    expect(await idFor('mobile-42.retry_1')).toBe('mobile-42.retry_1');
  });

  it.each(['a'.repeat(65), 'two words', '{"level":60}', ''])('replaces %j', async (given) => {
    expect(await idFor(given)).toMatch(UUID);
  });

  it('puts the id on the log lines of the request', async () => {
    const lines: string[] = [];
    const app = buildApp({
      checkReady: ready,
      logger: { level: 'info', stream: { write: (line: string) => void lines.push(line) } },
    });

    await app.inject({ url: '/health', headers: { 'x-request-id': 'trace-me' } });

    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(JSON.parse(line)).toMatchObject({ requestId: 'trace-me' });
  });
});
