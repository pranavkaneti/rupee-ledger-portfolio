import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../server.js';

async function serve(filename, options = {}) {
  const { app, db } = createApp({ filename, ...options });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;

  async function request(path, method = 'GET', body, cookie, headers = {}) {
    const response = await fetch(url + path, {
      method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { response, status: response.status, data: response.status === 204 ? null : await response.json() };
  }

  return {
    db, request,
    async close() {
      await new Promise((done, reject) => server.close(error => error ? reject(error) : done()));
      db.close();
    },
  };
}

const account = { name: 'Sample Student', email: 'student@example.test', password: randomBytes(24).toString('base64url') };
const expense = { title: 'Campus lunch', type: 'expense', category: 'Food & dining', amount: '100.10', date: '2026-11-20' };
const income = { title: 'Allowance', type: 'income', category: 'Allowance', amount: '1000.20', date: '2026-11-20' };

function session(result) {
  const header = result.response.headers.getSetCookie().find(value => /rupee_ledger_session=[a-f0-9]{64}/.test(value));
  assert.ok(header, 'successful sign-in sets an opaque token');
  assert.match(header, /HttpOnly/i);
  assert.match(header, /SameSite=Strict/i);
  return header.split(';')[0];
}

test('registration, password hashing, account privacy, session rotation and logout', async t => {
  const api = await serve(':memory:', { secureCookies: true });
  t.after(() => api.close());
  assert.equal((await api.request('/api/me')).status, 401);
  assert.equal((await api.request('/api/auth/register', 'POST', { ...account, password: randomBytes(3).toString('hex') })).status, 400);
  const registration = await api.request('/api/auth/register', 'POST', account);
  assert.equal(registration.status, 201);
  assert.deepEqual(Object.keys(registration.data).sort(), ['email', 'id', 'name']);
  const firstSession = session(registration);
  assert.ok(registration.response.headers.getSetCookie().some(value => /; Secure/i.test(value)));
  const stored = api.db.prepare('SELECT password_hash FROM users').get();
  assert.match(stored.password_hash, /^[a-f0-9]{32}:[a-f0-9]{128}$/);
  assert.notEqual(stored.password_hash, account.password);
  const token = api.db.prepare('SELECT token_hash FROM sessions').get().token_hash;
  assert.notEqual(token, firstSession.split('=')[1]);
  assert.equal((await api.request('/api/auth/register', 'POST', account)).status, 409);
  assert.equal((await api.request('/api/auth/login', 'POST', { ...account, password: randomBytes(24).toString('base64url') })).status, 401);
  const login = await api.request('/api/auth/login', 'POST', { ...account, email: ' STUDENT@EXAMPLE.TEST ' }, firstSession);
  assert.equal(login.status, 200);
  const rotatedSession = session(login);
  assert.notEqual(rotatedSession, firstSession);
  assert.equal((await api.request('/api/me', 'GET', undefined, firstSession)).status, 401);
  assert.equal((await api.request('/api/me', 'GET', undefined, rotatedSession)).data.name, account.name);
  assert.equal((await api.request('/api/auth/logout', 'POST', undefined, rotatedSession)).status, 204);
  assert.equal((await api.request('/api/me', 'GET', undefined, rotatedSession)).status, 401);
});

test('currency, categories, month boundaries, budgets, validation and transaction ownership', async t => {
  const api = await serve(':memory:');
  t.after(() => api.close());
  const owner = session(await api.request('/api/auth/register', 'POST', account));
  const other = session(await api.request('/api/auth/register', 'POST', { ...account, email: 'other@example.test' }));
  assert.ok((await api.request('/api/categories', 'GET', undefined, owner)).data.expense.includes('Food & dining'));
  for (const invalid of [{ amount: '1.001' }, { amount: '0' }, { category: 'Salary' }, { date: '2026-02-30' }]) {
    assert.equal((await api.request('/api/transactions', 'POST', { ...expense, ...invalid }, owner)).status, 400);
  }
  assert.equal((await api.request('/api/overview/2026-13', 'GET', undefined, owner)).status, 400);
  assert.equal((await api.request('/api/budgets/2026-11', 'PUT', { amount: '0' }, owner)).status, 400);
  const item = await api.request('/api/transactions', 'POST', expense, owner);
  assert.equal(item.status, 201);
  assert.equal((await api.request('/api/transactions', 'POST', income, owner)).status, 201);
  assert.equal((await api.request('/api/transactions', 'POST', { ...expense, date: '2026-12-01' }, owner)).status, 201);
  assert.equal((await api.request('/api/budgets/2026-11', 'PUT', { amount: '500.55' }, owner)).status, 204);
  assert.equal((await api.request('/api/budgets/2026-11', 'PUT', { amount: '600.00' }, owner)).status, 204);
  const summary = (await api.request('/api/overview/2026-11', 'GET', undefined, owner)).data;
  assert.deepEqual([summary.income, summary.expense, summary.balance, summary.budget], [100020, 10010, 90010, 60000]);
  assert.deepEqual(summary.spending, [['Food & dining', 10010]]);
  assert.equal(summary.transactions.length, 2);
  const otherSummary = (await api.request('/api/overview/2026-11', 'GET', undefined, other)).data;
  assert.deepEqual([otherSummary.transactions, otherSummary.budget], [[], null]);
  const route = '/api/transactions/' + item.data.id;
  assert.equal((await api.request(route, 'PUT', expense, other)).status, 404);
  assert.equal((await api.request(route, 'DELETE', undefined, other)).status, 404);
  assert.equal((await api.request(route, 'PUT', { ...expense, amount: '150.05' }, owner)).status, 204);
  assert.equal((await api.request('/api/overview/2026-11', 'GET', undefined, owner)).data.expense, 15005);
  assert.equal((await api.request(route, 'DELETE', undefined, owner)).status, 204);
  assert.equal((await api.request('/api/budgets/2026-11', 'DELETE', undefined, owner)).status, 204);
  const after = (await api.request('/api/overview/2026-11', 'GET', undefined, owner)).data;
  assert.deepEqual([after.expense, after.budget], [0, null]);
});

test('data and login persist in SQLite across a server restart', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'rupee-ledger-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = join(directory, 'ledger.sqlite');
  const first = await serve(filename);
  let cookie;
  try {
    cookie = session(await first.request('/api/auth/register', 'POST', account));
    assert.equal((await first.request('/api/transactions', 'POST', expense, cookie)).status, 201);
    assert.equal((await first.request('/api/budgets/2026-11', 'PUT', { amount: '500' }, cookie)).status, 204);
  } finally {
    await first.close();
  }
  const second = await serve(filename);
  try {
    const summary = await second.request('/api/overview/2026-11', 'GET', undefined, cookie);
    assert.equal(summary.status, 200);
    assert.equal(summary.data.transactions[0].title, expense.title);
    assert.equal(summary.data.budget, 50000);
  } finally {
    await second.close();
  }
});

test('cross-origin writes are blocked and repeated login attempts are limited', async t => {
  const api = await serve(':memory:');
  t.after(() => api.close());
  const rejected = await api.request('/api/auth/register', 'POST', account, undefined, { Origin: 'https://example.test' });
  assert.equal(rejected.status, 403);
  let response;
  for (let index = 0; index <= 20; index += 1) {
    response = await api.request('/api/auth/login', 'POST', {});
    if (response.status === 429) break;
    assert.equal(response.status, 401);
  }
  assert.equal(response.status, 429);
  assert.ok(Number(response.response.headers.get('retry-after')) > 0);
});
