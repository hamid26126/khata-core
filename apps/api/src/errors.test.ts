import { RepositoryError } from '@khata/db';
import { LedgerError } from '@khata/ledger';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildApp } from './app.js';
import { AppError, mapError } from './errors.js';

/** The real app plus routes that exercise validation, serialization and thrown errors. */
function testApp(thrown: unknown = new Error('boom'), lines: string[] = []) {
  const app = buildApp({
    checkReady: () => Promise.resolve(),
    logger: { level: 'error', stream: { write: (line: string) => void lines.push(line) } },
  });
  const routes = app.withTypeProvider<ZodTypeProvider>();
  routes.post(
    '/echo/:id',
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        body: z.strictObject({ name: z.string().min(1) }),
      },
    },
    (request) => request.body,
  );
  routes.get('/broken', { schema: { response: { 200: z.object({ n: z.number() }) } } }, () => ({
    n: 'secret' as unknown as number,
  }));
  app.get('/throws', () => {
    throw thrown;
  });
  return app;
}

const ID = '01890a5d-ac96-774b-bcce-b302099a8057';
const post = (url: string, payload: string, type = 'application/json') =>
  testApp().inject({ method: 'POST', url, payload, headers: { 'content-type': type } });

describe('request validation', () => {
  it('passes a valid request through', async () => {
    const response = await post(`/echo/${ID}`, '{"name":"Ali"}');

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ name: 'Ali' });
  });

  it.each([
    ['params', '/echo/nope', '{"name":"Ali"}', '/id'],
    ['body', `/echo/${ID}`, '{"name":""}', '/name'],
  ])('says what is wrong in the %s', async (location, url, payload, path) => {
    const response = await post(url, payload);

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      error: { code: 'VALIDATION_FAILED', details: [{ location, path }] },
    });
  });

  it('rejects unknown fields of a strict body', async () => {
    const response = await post(`/echo/${ID}`, '{"name":"Ali","role":"owner"}');

    expect(response.statusCode).toBe(400);
  });
});

describe('errors from Fastify', () => {
  it.each([
    ['malformed JSON', '{', 'application/json', 400, 'BAD_REQUEST'],
    ['an unknown content type', 'x', 'application/xml', 415, 'UNSUPPORTED_MEDIA_TYPE'],
    ['an oversized body', `"${'a'.repeat(2 ** 20)}"`, 'application/json', 413, 'PAYLOAD_TOO_LARGE'],
  ])('wraps %s in the envelope', async (_name, payload, type, status, code) => {
    const response = await post(`/echo/${ID}`, payload, type);

    expect(response.statusCode).toBe(status);
    expect(response.json()).toMatchObject({ error: { code } });
  });

  it('wraps an unknown route', async () => {
    const response = await testApp().inject('/nope?token=abc');

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'No such route' } });
  });

  it('wraps a malformed URL and still returns a request id', async () => {
    const response = await testApp().inject({ url: '/%', headers: { 'x-request-id': 'abc' } });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: 'BAD_REQUEST' } });
    expect(response.headers['x-request-id']).toBe('abc');
  });
});

describe('thrown errors', () => {
  it.each([
    [new LedgerError('UNBALANCED', 'Postings sum to 1'), 422, 'UNBALANCED'],
    [new RepositoryError('ALREADY_REVERSED', 'Already reversed'), 409, 'ALREADY_REVERSED'],
    [new RepositoryError('TRANSACTION_NOT_FOUND', 'No such one'), 404, 'TRANSACTION_NOT_FOUND'],
    [new AppError(403, 'FORBIDDEN', 'Owners only'), 403, 'FORBIDDEN'],
  ])('maps %s', async (thrown, status, code) => {
    const response = await testApp(thrown).inject('/throws');

    expect(response.statusCode).toBe(status);
    expect(response.json()).toEqual({ error: { code, message: thrown.message } });
  });

  it('hides an unexpected error from the caller and logs it', async () => {
    const lines: string[] = [];
    const thrown = new Error('password=hunter2');

    const response = await testApp(thrown, lines).inject('/throws');

    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' },
    });
    expect(lines.join()).toContain('hunter2');
  });

  it('does not trust a status code on an error that is not from Fastify', () => {
    const error = Object.assign(new Error('upstream said no'), { statusCode: 400 });

    expect(mapError(error).status).toBe(500);
  });

  it('treats a response that breaks its schema as a server error', async () => {
    const response = await testApp().inject('/broken');

    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain('secret');
  });
});

describe('OpenAPI document', () => {
  it('describes the public routes and the error envelope', async () => {
    const response = await buildApp({ checkReady: () => Promise.resolve() }).inject(
      '/openapi.json',
    );
    const document = response.json<{ openapi: string; paths: Record<string, unknown> }>();

    expect(document.openapi).toBe('3.1.0');
    expect(Object.keys(document.paths).sort()).toEqual(['/health', '/ready']);
    expect(JSON.stringify(document.paths['/health'])).toContain('"code"');
  });
});
