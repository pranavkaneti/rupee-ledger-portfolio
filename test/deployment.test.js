import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../server.js';
import { runtimeConfig } from '../runtime.js';

test('production startup requires an existing persistent volume and HTTPS domain', async t => {
  const mount = await mkdtemp(join(tmpdir(), 'ledger-volume-'));
  t.after(() => rm(mount, { recursive: true, force: true }));
  assert.deepEqual(runtimeConfig({}), { port: 8780, host: '127.0.0.1', secureCookies: false });
  const base = { NODE_ENV: 'production', PORT: '8080', RAILWAY_PUBLIC_DOMAIN: 'ledger.example.test' };
  assert.throws(() => runtimeConfig(base), /persistent volume/);
  assert.throws(() => runtimeConfig({ ...base, RAILWAY_VOLUME_MOUNT_PATH: join(mount, 'missing') }), /persistent volume/);
  const attached = { ...base, RAILWAY_VOLUME_MOUNT_PATH: mount };
  assert.throws(() => runtimeConfig({ ...attached, PUBLIC_ORIGIN: 'http://ledger.example.test' }), /HTTPS domain/);
  assert.throws(() => runtimeConfig({ ...attached, PUBLIC_ORIGIN: 'https://ledger.example.test/wrong' }), /HTTPS domain/);
  assert.deepEqual(runtimeConfig(attached), {
    port: 8080, host: '0.0.0.0', filename: join(mount, 'ledger.sqlite'),
    secureCookies: true, publicOrigin: 'https://ledger.example.test',
  });
});

test('public mode keeps the health check available and protects sessions behind HTTPS', async t => {
  const publicOrigin = 'https://ledger.example.test';
  const { app, db } = createApp({ filename: ':memory:', publicOrigin });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
  });
  const address = 'http://127.0.0.1:' + server.address().port;
  const tls = { 'X-Forwarded-Host': 'ledger.example.test', 'X-Forwarded-Proto': 'https', 'X-Real-IP': '203.0.113.42' };
  const health = await fetch(address + '/healthz');
  assert.equal(health.status, 200);
  assert.equal(await health.text(), 'ok');
  assert.equal((await fetch(address + '/', { headers: { ...tls, 'X-Forwarded-Proto': 'http' } })).status, 403);
  assert.equal((await fetch(address + '/', { headers: { ...tls, 'X-Forwarded-Host': 'second.example.test' } })).status, 421);
  const home = await fetch(address + '/', { headers: tls });
  assert.equal(home.status, 200);
  assert.match(home.headers.get('strict-transport-security'), /^max-age=/);
  assert.ok(home.headers.get('content-security-policy'));
  assert.equal((await fetch(address + '/data/ledger.sqlite', { headers: tls })).status, 404);
  assert.equal((await fetch(address + '/.env', { headers: tls })).status, 404);
  const registration = origin => fetch(address + '/api/auth/register', {
    method: 'POST',
    headers: { ...tls, Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Hosted Test', email: 'hosted@example.test', password: randomBytes(24).toString('base64url') }),
  });
  assert.equal((await registration('http://ledger.example.test')).status, 403);
  assert.equal((await registration('https://second.example.test')).status, 403);
  const signedIn = await registration(publicOrigin);
  assert.equal(signedIn.status, 201);
  assert.equal(signedIn.headers.get('cache-control'), 'no-store');
  const cookie = signedIn.headers.get('set-cookie');
  assert.match(cookie, /^__Host-rupee_ledger_session=[a-f0-9]{64};/);
  assert.match(cookie, /; Path=\//);
  assert.match(cookie, /; HttpOnly/);
  assert.match(cookie, /; Secure/);
  assert.match(cookie, /; SameSite=Strict/);
  assert.doesNotMatch(cookie, /; Domain=/i);
  assert.equal((await fetch(address + '/api/me', { headers: tls })).status, 401);
  const account = await fetch(address + '/api/me', { headers: { ...tls, Cookie: cookie.split(';')[0] } });
  assert.equal(account.status, 200);
  assert.equal((await account.json()).name, 'Hosted Test');
});
