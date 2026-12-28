/**
 * Stand-ins for the services a production server refuses to start or run
 * without, so the smoke test needs no account and contacts nobody:
 *
 * - Upstash Redis over HTTP, for the rate limiters. It counts and refuses with
 *   the same code as the unit tests' in-memory Redis.
 * - The Gemini generateContent endpoint, which always returns the same note.
 *
 * Anything else gets a 404, so a call the app did not make before fails the run.
 */
import { createServer, type IncomingMessage } from 'node:http';
import { z } from 'zod';

import { fakeRedis } from '../../src/test/fake-redis';
import { GENERATED_NOTE, STAND_IN_KEY, STAND_IN_PORT } from './env';

// ["evalsha", hash, 2 keys, tokens, now, window, incrementBy], as @upstash/ratelimit sends it
const limitCommand = z.tuple([
  z.literal('evalsha'),
  z.string(),
  z.literal(2),
  z.string(),
  z.string(),
  z.coerce.number(),
  z.coerce.number(),
  z.coerce.number(),
  z.coerce.number(),
]);

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function answer(request: IncomingMessage): Promise<unknown> {
  const route = `${request.method} ${request.url}`;

  if (route === 'GET /health') return { ok: true };

  // The client batches commands sent in the same tick into one pipeline
  if (route === 'POST /pipeline' && request.headers.authorization === `Bearer ${STAND_IN_KEY}`) {
    const commands = z.array(limitCommand).parse(await readJson(request));
    return Promise.all(
      commands.map(async ([, hash, , current, previous, ...args]) => ({
        result: await fakeRedis.evalsha(hash, [current, previous], args),
      })),
    );
  }

  if (/^POST \/models\/[^/]+:generateContent$/.test(route) && request.headers['x-goog-api-key'] === STAND_IN_KEY) {
    await readJson(request);
    return {
      candidates: [{ content: { parts: [{ text: JSON.stringify(GENERATED_NOTE) }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
    };
  }

  return null;
}

createServer((request, response) => {
  answer(request).then(
    (body) => {
      response.writeHead(body === null ? 404 : 200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body ?? { error: 'not found' }));
    },
    (error: unknown) => {
      process.stderr.write(`Stand-in could not answer ${request.method} ${request.url}: ${String(error)}\n`);
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'unsupported request' }));
    },
  );
}).listen(STAND_IN_PORT, '127.0.0.1');
