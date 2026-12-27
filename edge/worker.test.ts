import assert from 'node:assert/strict';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';

import worker from './worker.ts';

const SECRET = 'edge-secret-0123456789abcdef-0123456789';

interface Seen { method?: string; url?: string; headers: IncomingHttpHeaders; body: string }
let seen: Seen[] = [];

// A real origin, so the test covers what actually goes over the wire.
const origin = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    seen.push({ method: req.method, url: req.url, headers: req.headers, body });
    if (req.url === '/redirect') res.writeHead(307, { location: '/login' });
    else res.writeHead(201, { 'set-cookie': ['a=1; HttpOnly', 'b=2; Secure'], 'content-security-policy': "default-src 'self'" });
    res.end('from origin');
  });
});

let env: { ORIGIN_URL: string; EDGE_SECRET: string };

before(async () => {
  await new Promise<void>((resolve) => origin.listen(0, '127.0.0.1', resolve));
  env = { ORIGIN_URL: `http://127.0.0.1:${(origin.address() as AddressInfo).port}`, EDGE_SECRET: SECRET };
});
after(() => origin.close());
beforeEach(() => { seen = []; });

function visit(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('cf-connecting-ip', '203.0.113.9');
  return worker.fetch(new Request(`https://pilot.flashnote.co${path}`, { ...init, headers }), env);
}

function onlyRequest(): Seen {
  assert.equal(seen.length, 1);
  return seen[0]!;
}

test('states the visitor IP, the secret and the public host', async () => {
  await visit('/login');
  const { headers } = onlyRequest();
  assert.equal(headers['x-edge-client-ip'], '203.0.113.9');
  assert.equal(headers['x-edge-secret'], SECRET);
  assert.equal(headers['x-forwarded-host'], 'pilot.flashnote.co');
});

test('replaces trusted headers sent by the visitor', async () => {
  await visit('/login', {
    headers: {
      'x-edge-client-ip': '6.6.6.6',
      'X-Edge-Secret': 'guess',
      'x-edge-other': 'x',
      'x-forwarded-host': 'evil.example',
      'x-forwarded-for': '6.6.6.6',
    },
  });
  const { headers } = onlyRequest();
  assert.equal(headers['x-edge-client-ip'], '203.0.113.9');
  assert.equal(headers['x-edge-secret'], SECRET);
  assert.equal(headers['x-forwarded-host'], 'pilot.flashnote.co');
  assert.equal(headers['x-edge-other'], undefined);
  assert.equal(headers['x-forwarded-for'], undefined);
});

test('forwards method, path, query, cookies and body', async () => {
  await visit('/verify-email?token=a%2Fb&x=1', {
    method: 'POST',
    headers: { cookie: 'session_id=abc', origin: 'https://pilot.flashnote.co' },
    body: 'shorthand',
  });
  const request = onlyRequest();
  assert.equal(request.method, 'POST');
  assert.equal(request.url, '/verify-email?token=a%2Fb&x=1');
  assert.equal(request.headers.cookie, 'session_id=abc');
  assert.equal(request.headers.origin, 'https://pilot.flashnote.co');
  assert.equal(request.body, 'shorthand');
});

test('returns the status, cookies, security headers and body unchanged', async () => {
  const response = await visit('/');
  assert.equal(response.status, 201);
  assert.deepEqual(response.headers.getSetCookie(), ['a=1; HttpOnly', 'b=2; Secure']);
  assert.equal(response.headers.get('content-security-policy'), "default-src 'self'");
  assert.equal(await response.text(), 'from origin');
});

test('hands redirects to the browser instead of following them', async () => {
  const response = await visit('/redirect');
  assert.equal(response.status, 307);
  assert.equal(response.headers.get('location'), '/login');
  onlyRequest();
});

test('never sends a request to a host named in the path', async () => {
  for (const path of ['//evil.example/x', '/\\evil.example/x', '/@evil.example/x', '/https://evil.example/x']) {
    await visit(path);
  }
  assert.equal(seen.length, 4);
});
