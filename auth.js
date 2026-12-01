import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const options = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const lifetime = 7 * 24 * 60 * 60 * 1000;
const fakeHash = '0'.repeat(32) + ':' + '0'.repeat(128);

export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const digest = await derive(password, salt, 64, options);
  return salt + ':' + digest.toString('hex');
}

export async function verifyPassword(password, saved = fakeHash) {
  const [salt, digest] = saved.split(':');
  const candidate = await derive(password, salt, 64, options);
  return timingSafeEqual(candidate, Buffer.from(digest, 'hex'));
}

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

export function createAuth(db, { secureCookies, publicOrigin }) {
  const cookie = publicOrigin ? '__Host-rupee_ledger_session' : 'rupee_ledger_session';
  const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: secureCookies || Boolean(publicOrigin), path: '/' };
  const findSession = db.prepare(`
    SELECT users.id, users.name, users.email
    FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE token_hash = ? AND expires_at > ?
  `);
  const remove = db.prepare('DELETE FROM sessions WHERE token_hash = ?');

  function getToken(req) {
    const prefix = cookie + '=';
    const value = (req.headers.cookie || '').split(';').map(part => part.trim())
      .find(part => part.startsWith(prefix))?.slice(prefix.length);
    return value && /^[a-f0-9]{64}$/.test(value) ? value : null;
  }

  function clear(req, res) {
    const token = getToken(req);
    if (token) remove.run(tokenHash(token));
    res.clearCookie(cookie, cookieOptions);
  }

  function signIn(req, res, userId) {
    const previous = getToken(req);
    if (previous) remove.run(tokenHash(previous));
    const token = randomBytes(32).toString('hex');
    const now = Date.now();
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(tokenHash(token), userId, now + lifetime);
    res.cookie(cookie, token, { ...cookieOptions, maxAge: lifetime });
  }

  function requireUser(req, res, next) {
    const token = getToken(req);
    const user = token && findSession.get(tokenHash(token), Date.now());
    if (!user) return res.status(401).json({ error: 'Sign in to continue.' });
    req.user = user;
    next();
  }

  return { signIn, clear, requireUser };
}

export function protectAuth({ publicOrigin }) {
  const windowMs = 15 * 60 * 1000;
  const attempts = new Map();
  let sweepAfter = 0;
  let active = 0;

  return handler => async (req, res) => {
    const now = Date.now();
    if (now >= sweepAfter) {
      for (const [address, entry] of attempts) {
        if (entry.until <= now) attempts.delete(address);
      }
      sweepAfter = now + 60 * 1000;
    }

    // Railway's edge sets X-Real-IP. Local requests use the socket address.
    const edgeIP = req.get('x-real-ip');
    const address = publicOrigin && isIP(edgeIP || '') ? edgeIP : req.socket.remoteAddress;
    let entry = attempts.get(address);
    if (!entry && attempts.size >= 4096) {
      return res.set('Retry-After', '60').status(503).json({ error: 'Sign-in is busy. Try again shortly.' });
    }
    if (!entry || entry.until <= now) entry = { count: 0, until: now + windowMs };
    if (entry.count >= 20) {
      return res.set('Retry-After', String(Math.ceil((entry.until - now) / 1000)))
        .status(429).json({ error: 'Too many sign-in or registration attempts. Try again later.' });
    }
    // Keep the work and memory cost of simultaneous password hashing bounded.
    if (active >= 3) {
      return res.set('Retry-After', '5').status(503).json({ error: 'Sign-in is busy. Try again shortly.' });
    }
    entry.count += 1;
    attempts.set(address, entry);
    active += 1;
    try {
      await handler(req, res);
    } finally {
      active -= 1;
    }
  };
}
