import express from 'express';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDatabase } from './database.js';
import { createAuth, hashPassword, verifyPassword, protectAuth } from './auth.js';
import { runtimeConfig } from './runtime.js';

const root = dirname(fileURLToPath(import.meta.url));
const resolve = createRequire(import.meta.url).resolve;
const categories = {
  expense: ['Food & dining', 'Transport', 'Shopping', 'Housing', 'Education', 'Utilities', 'Health', 'Entertainment', 'Other'],
  income: ['Salary', 'Freelance', 'Allowance', 'Scholarship', 'Gift', 'Other'],
};
const monthPattern = /^[1-9]\d{3}-(0[1-9]|1[0-2])$/;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function asPaise(value) {
  if (typeof value !== 'string' || !/^\d{1,7}(?:\.\d{1,2})?$/.test(value)) return null;
  const [rupees, paise = ''] = value.split('.');
  return Number(rupees) * 100 + Number(paise.padEnd(2, '0')) || null;
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !monthPattern.test(value.slice(0, 7))) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function transactionFrom(body) {
  const { type, category, date, amount } = body ?? {};
  const title = cleanText(body?.title);
  const amountPaise = asPaise(amount);
  if (!title || title.length > 100 || !Object.hasOwn(categories, type)
    || !categories[type].includes(category) || !validDate(date) || !amountPaise) return null;
  return [title, type, category, amountPaise, date];
}

function sameSiteWrites(publicOrigin) {
  return (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    const origin = req.get('origin');
    const expected = publicOrigin || req.protocol + '://' + req.get('host');
    if (req.get('sec-fetch-site') === 'cross-site' || (origin && origin !== expected)) {
      return res.status(403).json({ error: 'This request must come from the expense tracker.' });
    }
    next();
  };
}

export function createApp({ filename = join(root, 'data', 'ledger.sqlite'), secureCookies = false, publicOrigin } = {}) {
  const db = openDatabase(filename);
  const app = express();
  const auth = createAuth(db, { secureCookies, publicOrigin });
  const guardAuth = protectAuth({ publicOrigin });
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
    });
    next();
  });
  app.get('/healthz', (_req, res) => {
    db.prepare('SELECT 1').get();
    res.set('Cache-Control', 'no-store').type('text/plain').send('ok');
  });

  if (publicOrigin) {
    const publicHost = new URL(publicOrigin).host;
    app.use((req, res, next) => {
      const host = req.get('x-forwarded-host') || req.get('host');
      if (host !== publicHost) return res.sendStatus(421);
      if (req.get('x-forwarded-proto') !== 'https') return res.sendStatus(403);
      res.set('Strict-Transport-Security', 'max-age=31536000');
      next();
    });
  }

  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, sameSiteWrites(publicOrigin), express.json({ limit: '10kb' }));

  app.post('/api/auth/register', guardAuth(async (req, res) => {
    const name = cleanText(req.body?.name);
    const email = cleanText(req.body?.email).toLowerCase();
    const password = req.body?.password;
    if (!name || name.length > 60 || email.length > 254 || !emailPattern.test(email)
      || typeof password !== 'string' || password.length < 12 || password.length > 128) {
      return res.status(400).json({ error: 'Enter a name, a valid email, and a password of 12–128 characters.' });
    }
    const digest = await hashPassword(password);
    const result = db.prepare('INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?) ON CONFLICT(email) DO NOTHING').run(name, email, digest);
    if (!result.changes) return res.status(409).json({ error: 'That email already has an account. Try signing in.' });
    const id = Number(result.lastInsertRowid);
    auth.signIn(req, res, id);
    res.status(201).json({ id, name, email });
  }));

  app.post('/api/auth/login', guardAuth(async (req, res) => {
    const email = cleanText(req.body?.email).toLowerCase();
    const password = req.body?.password;
    if (typeof password !== 'string' || password.length > 128 || email.length > 254) {
      return res.status(401).json({ error: 'Email or password is incorrect.' });
    }
    const user = db.prepare('SELECT id, name, email, password_hash FROM users WHERE email = ?').get(email);
    const valid = await verifyPassword(password, user?.password_hash);
    if (!user || !valid) return res.status(401).json({ error: 'Email or password is incorrect.' });
    auth.signIn(req, res, user.id);
    res.json({ id: user.id, name: user.name, email: user.email });
  }));

  app.post('/api/auth/logout', (req, res) => { auth.clear(req, res); res.sendStatus(204); });
  app.use('/api', auth.requireUser);
  app.get('/api/me', (req, res) => res.json(req.user));
  app.get('/api/categories', (_req, res) => res.json(categories));

  app.get('/api/overview/:month', (req, res) => {
    const { month } = req.params;
    if (!monthPattern.test(month)) return res.status(400).json({ error: 'Choose a valid month.' });
    const transactions = db.prepare(`
      SELECT id, title, type, category, amount_paise AS amountPaise, date FROM transactions
      WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date DESC, id DESC
    `).all(req.user.id, month + '-01', month + '-31');
    const budget = db.prepare('SELECT amount_paise FROM budgets WHERE user_id = ? AND month = ?').get(req.user.id, month);
    const totals = { income: 0, expense: 0 };
    const spending = new Map();
    for (const item of transactions) {
      totals[item.type] += item.amountPaise;
      if (item.type === 'expense') spending.set(item.category, (spending.get(item.category) || 0) + item.amountPaise);
    }
    res.json({
      month, ...totals, balance: totals.income - totals.expense, budget: budget?.amount_paise ?? null,
      spending: [...spending].sort((a, b) => b[1] - a[1]), transactions,
    });
  });

  const transactionError = 'Enter a description, a positive amount with up to two decimal places, a date, and a category for the selected type.';
  app.post('/api/transactions', (req, res) => {
    const row = transactionFrom(req.body);
    if (!row) return res.status(400).json({ error: transactionError });
    const result = db.prepare('INSERT INTO transactions (user_id, title, type, category, amount_paise, date) VALUES (?, ?, ?, ?, ?, ?)').run(req.user.id, ...row);
    res.status(201).json({ id: Number(result.lastInsertRowid) });
  });

  app.put('/api/transactions/:id', (req, res) => {
    const row = transactionFrom(req.body);
    if (!row) return res.status(400).json({ error: transactionError });
    const result = db.prepare('UPDATE transactions SET title = ?, type = ?, category = ?, amount_paise = ?, date = ? WHERE user_id = ? AND id = ?').run(...row, req.user.id, req.params.id);
    if (!result.changes) return res.status(404).json({ error: 'Transaction not found.' });
    res.sendStatus(204);
  });

  app.delete('/api/transactions/:id', (req, res) => {
    const result = db.prepare('DELETE FROM transactions WHERE user_id = ? AND id = ?').run(req.user.id, req.params.id);
    if (!result.changes) return res.status(404).json({ error: 'Transaction not found.' });
    res.sendStatus(204);
  });

  app.put('/api/budgets/:month', (req, res) => {
    const amount = asPaise(req.body?.amount);
    if (!monthPattern.test(req.params.month) || !amount) {
      return res.status(400).json({ error: 'Enter a positive monthly budget with up to two decimal places.' });
    }
    db.prepare(`
      INSERT INTO budgets (user_id, month, amount_paise) VALUES (?, ?, ?)
      ON CONFLICT(user_id, month) DO UPDATE SET amount_paise = excluded.amount_paise
    `).run(req.user.id, req.params.month, amount);
    res.sendStatus(204);
  });

  app.delete('/api/budgets/:month', (req, res) => {
    if (!monthPattern.test(req.params.month)) return res.status(400).json({ error: 'Choose a valid month.' });
    db.prepare('DELETE FROM budgets WHERE user_id = ? AND month = ?').run(req.user.id, req.params.month);
    res.sendStatus(204);
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Unknown API address.' }));
  app.get('/vendor/chart.js', (_req, res) => res.sendFile(join(dirname(resolve('chart.js')), 'chart.umd.min.js')));
  app.use(express.static(join(root, 'public')));
  app.use((error, _req, res, _next) => {
    if (error.status === 400 || error.status === 413) return res.status(error.status).json({ error: 'The request could not be read.' });
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Try again.' });
  });
  return { app, db };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { port, host, ...options } = runtimeConfig();
  if (options.publicOrigin) process.umask(0o077);
  const { app, db } = createApp(options);
  const server = app.listen(port, host, () => {
    console.log('Rupee Ledger is ready at ' + (options.publicOrigin || 'http://127.0.0.1:' + port));
  });
  function close() { server.close(() => db.close()); }
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}
