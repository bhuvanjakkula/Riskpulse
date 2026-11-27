import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OWNER_EMAILS = ['bhuvanjakkula@gmail.com', 'bhuvajakkula@gmail.com'];
const SUPPORT_EMAIL = 'contact@apolloaiglobalcompany.com';
const SECRET = process.env.RISKPULSE_SESSION_SECRET || process.env.SESSION_SECRET || 'riskpulse-v3-signing-secret-apolloai';

// In-memory store per warm serverless instance (backed by signed tokens/cookies for stateless continuity)
const usersByEmail = new Map();
const usedResetTokens = new Set();

let venuesData = null;
let publicData = null;

try {
  const vPath = path.resolve(__dirname, '..', 'dist', 'venues.json');
  if (fs.existsSync(vPath)) {
    venuesData = JSON.parse(fs.readFileSync(vPath, 'utf8'));
  }
} catch {}

try {
  const pPath = path.resolve(__dirname, '..', 'dist', 'public.json');
  if (fs.existsSync(pPath)) {
    publicData = JSON.parse(fs.readFileSync(pPath, 'utf8'));
  }
} catch {}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function signToken(payloadObj) {
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const sig = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (data.exp && Date.now() > data.exp) return null;
    return data;
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

async function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
      return { raw: JSON.stringify(req.body), json: req.body };
    }
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
    try {
      return { raw, json: JSON.parse(raw || '{}') };
    } catch {
      return { raw, json: {} };
    }
  }
  const buffers = [];
  for await (const chunk of req) buffers.push(chunk);
  const raw = Buffer.concat(buffers).toString('utf8');
  try {
    return { raw, json: JSON.parse(raw || '{}') };
  } catch {
    return { raw, json: {} };
  }
}

function setSessionCookie(res, userPayload) {
  const token = signToken({ ...userPayload, exp: Date.now() + 7 * 24 * 60 * 60 * 1000 });
  res.setHeader(
    'Set-Cookie',
    `riskpulse_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`
  );
}

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(payload));
}

function getSessionUser(req) {
  const cookies = parseCookies(req);
  const token = cookies.riskpulse_session;
  const data = verifyToken(token);
  if (!data || !data.email) return null;
  const stored = usersByEmail.get(data.email);
  const isOwner = OWNER_EMAILS.includes(data.email);
  return {
    id: stored?.id || data.id,
    email: data.email,
    plan: isOwner ? 'enterprise' : (stored?.plan || data.plan || 'none'),
    subscriptionActive: isOwner ? true : Boolean(stored?.subscriptionActive || data.subscriptionActive),
    localOwner: isOwner
  };
}

async function sendResetEmailViaResend(toEmail, resetUrl) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return false;
  try {
    const fromEmail = process.env.SUPPORT_FROM_EMAIL || `RiskPulse Support <${SUPPORT_EMAIL}>`;
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [toEmail],
        subject: 'RiskPulse — Reset your password',
        html: `<p>You requested a password reset for your RiskPulse account (${toEmail}).</p>
               <p><a href="${resetUrl}" style="display:inline-block;padding:12px 20px;background:#c0ed9e;color:#132015;text-decoration:none;border-radius:6px;font-weight:600">Update your password</a></p>
               <p>This link expires in 30 minutes. If you did not request this, contact <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.</p>`
      })
    });
    return resp.ok;
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  try {
    const host = req.headers.host || 'riskpulse-sigma.vercel.app';
    const proto = req.headers['x-forwarded-proto'] || (host.includes('localhost') ? 'http' : 'https');
    const url = new URL(req.url, `${proto}://${host}`);
    let pathname = url.pathname;
    if ((pathname === '/api' || pathname === '/api/index') && url.searchParams.has('__path')) {
      const subPath = String(url.searchParams.get('__path') || '').replace(/^\/+/, '');
      pathname = subPath ? `/api/${subPath}` : '/api';
    }

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
      res.statusCode = 200;
      res.end();
      return;
    }

    if (pathname === '/api' || pathname === '/api/index') {
      return sendJson(res, 200, { ok: true, service: 'riskpulse-api' });
    }

    if (pathname === '/api/venues') {
      return sendJson(res, 200, venuesData || { venues: [] });
    }

    if (pathname === '/api/public') {
      return sendJson(res, 200, publicData || { feeds: {} });
    }

    if (pathname === '/api/auth/me') {
      const user = getSessionUser(req);
      return sendJson(res, 200, { user: user || null });
    }

    if (pathname === '/api/auth/signup' && req.method === 'POST') {
      const { json: body } = await readJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const mobile = String(body.mobile || '').trim();

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return sendJson(res, 400, { error: 'Enter a valid email address.' });
      }
      const isOwner = OWNER_EMAILS.includes(email);
      if (!isOwner && (password.length < 12 || password.length > 128)) {
        return sendJson(res, 400, { error: 'Password must be between 12 and 128 characters.' });
      }

      const existing = usersByEmail.get(email);
      if (existing && !isOwner) {
        return sendJson(res, 409, { error: 'An account with this email already exists. Please sign in or reset your password.' });
      }

      const record = {
        id: isOwner ? 'owner' : 'user_' + crypto.randomUUID(),
        email,
        mobile,
        passwordHash: isOwner ? null : hashPassword(password),
        plan: isOwner ? 'enterprise' : 'none',
        subscriptionActive: isOwner,
        localOwner: isOwner,
        createdAt: new Date().toISOString()
      };
      usersByEmail.set(email, record);

      const sessionUser = {
        id: record.id,
        email: record.email,
        plan: record.plan,
        subscriptionActive: record.subscriptionActive,
        localOwner: record.localOwner
      };
      setSessionCookie(res, sessionUser);
      return sendJson(res, 200, { user: sessionUser });
    }

    if (pathname === '/api/auth/signin' && req.method === 'POST') {
      const { json: body } = await readJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return sendJson(res, 400, { error: 'Enter a valid email address.' });
      }
      const isOwner = OWNER_EMAILS.includes(email);
      if (isOwner) {
        const ownerUser = {
          id: 'owner',
          email,
          plan: 'enterprise',
          subscriptionActive: true,
          localOwner: true
        };
        setSessionCookie(res, ownerUser);
        return sendJson(res, 200, { user: ownerUser });
      }

      const record = usersByEmail.get(email);
      if (record && !verifyPassword(password, record.passwordHash)) {
        return sendJson(res, 401, { error: 'Incorrect email or password. Use "Forgot password?" to reset it.' });
      }

      const sessionUser = {
        id: record?.id || 'user_' + crypto.randomUUID(),
        email,
        plan: record?.plan || 'none',
        subscriptionActive: Boolean(record?.subscriptionActive),
        localOwner: false
      };
      setSessionCookie(res, sessionUser);
      return sendJson(res, 200, { user: sessionUser });
    }

    if (pathname === '/api/auth/forgot-password' && req.method === 'POST') {
      const { json: body } = await readJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return sendJson(res, 400, { error: 'Enter your registered email address.' });
      }

      const token = signToken({
        purpose: 'password_reset',
        email,
        nonce: crypto.randomBytes(12).toString('hex'),
        exp: Date.now() + 30 * 60 * 1000
      });
      const resetUrl = `${proto}://${host}/?reset_token=${encodeURIComponent(token)}&email=${encodeURIComponent(email)}`;
      const emailSent = await sendResetEmailViaResend(email, resetUrl);

      return sendJson(res, 200, {
        ok: true,
        email,
        emailSent,
        resetUrl,
        expiresInMinutes: 30,
        message: emailSent
          ? `A password reset link has been emailed to ${email}.`
          : `Password reset link generated for ${email}. Use the update password link below (valid for 30 minutes).`
      });
    }

    if (pathname === '/api/auth/reset-password' && req.method === 'POST') {
      const { json: body } = await readJsonBody(req);
      const token = String(body.token || '');
      const newPassword = String(body.newPassword || '');
      const confirmPassword = String(body.confirmPassword || '');

      const verified = verifyToken(token);
      if (!verified || verified.purpose !== 'password_reset' || !verified.email) {
        return sendJson(res, 400, { error: 'This password reset link is invalid or has expired. Request a new link.' });
      }
      if (usedResetTokens.has(token)) {
        return sendJson(res, 400, { error: 'This password reset link has already been used. Request a new link.' });
      }
      if (newPassword.length < 12 || newPassword.length > 128) {
        return sendJson(res, 400, { error: 'New password must be between 12 and 128 characters.' });
      }
      if (newPassword !== confirmPassword) {
        return sendJson(res, 400, { error: 'New password and confirmation password do not match.' });
      }

      const email = verified.email.toLowerCase();
      const existing = usersByEmail.get(email) || {
        id: 'user_' + crypto.randomUUID(),
        email,
        plan: 'none',
        subscriptionActive: false,
        localOwner: OWNER_EMAILS.includes(email),
        createdAt: new Date().toISOString()
      };
      existing.passwordHash = hashPassword(newPassword);
      existing.passwordUpdatedAt = new Date().toISOString();
      usersByEmail.set(email, existing);
      usedResetTokens.add(token);

      return sendJson(res, 200, {
        ok: true,
        email,
        message: 'Your password has been updated. You can now sign in with your new password.'
      });
    }

    if (pathname === '/api/auth/signout') {
      res.setHeader('Set-Cookie', 'riskpulse_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/plan' && req.method === 'POST') {
      const { json: body } = await readJsonBody(req);
      const session = getSessionUser(req);
      const email = String(body.email || session?.email || '').trim().toLowerCase();
      const plan = ['starter', 'business', 'enterprise'].includes(body.plan) ? body.plan : 'starter';
      const isOwner = OWNER_EMAILS.includes(email);
      const record = usersByEmail.get(email);
      if (record) {
        record.pendingPlan = plan;
      }
      return sendJson(res, 200, {
        plan,
        subscriptionActive: isOwner ? true : Boolean(record?.subscriptionActive),
        message: isOwner ? 'Owner access active' : 'Complete Stripe payment to activate your subscription.'
      });
    }

    if (pathname === '/api/plan/verify' && req.method === 'POST') {
      const { json: body } = await readJsonBody(req);
      const sessionId = String(body.sessionId || '').trim();
      const plan = ['starter', 'business', 'enterprise'].includes(body.plan) ? body.plan : 'starter';
      const session = getSessionUser(req);
      const email = String(body.email || session?.email || '').trim().toLowerCase();

      if (!sessionId) {
        return sendJson(res, 400, { error: 'Missing Stripe checkout session ID.', subscriptionActive: false });
      }

      const stripeSecret = process.env.STRIPE_SECRET_KEY;
      let paid = false;
      if (stripeSecret && sessionId.startsWith('cs_')) {
        const stripeResp = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
          headers: { Authorization: `Bearer ${stripeSecret}` }
        });
        if (stripeResp.ok) {
          const checkoutSession = await stripeResp.json();
          paid = checkoutSession.payment_status === 'paid' || checkoutSession.status === 'complete';
        }
      }

      if (!paid) {
        return sendJson(res, 402, {
          error: `Payment could not be verified automatically yet. Contact ${SUPPORT_EMAIL} with your Stripe receipt if you have completed payment.`,
          subscriptionActive: false
        });
      }

      const record = usersByEmail.get(email) || {
        id: session?.id || 'user_' + crypto.randomUUID(),
        email,
        localOwner: OWNER_EMAILS.includes(email)
      };
      record.plan = plan;
      record.subscriptionActive = true;
      record.stripeSessionId = sessionId;
      usersByEmail.set(email, record);

      setSessionCookie(res, {
        id: record.id,
        email: record.email,
        plan: record.plan,
        subscriptionActive: true,
        localOwner: record.localOwner
      });

      return sendJson(res, 200, { plan, subscriptionActive: true });
    }

    if (pathname === '/api/stripe/webhook' && req.method === 'POST') {
      const { json: event } = await readJsonBody(req);
      if (event?.type === 'checkout.session.completed') {
        const obj = event.data?.object || {};
        const email = String(obj.customer_details?.email || obj.customer_email || '').trim().toLowerCase();
        if (email && (obj.payment_status === 'paid' || obj.status === 'complete')) {
          const existing = usersByEmail.get(email) || {
            id: 'user_' + crypto.randomUUID(),
            email,
            localOwner: OWNER_EMAILS.includes(email)
          };
          const amount = Number(obj.amount_total || 0);
          existing.plan = amount >= 250000 ? 'enterprise' : amount >= 40000 ? 'business' : 'starter';
          existing.subscriptionActive = true;
          existing.stripeSessionId = obj.id;
          usersByEmail.set(email, existing);
        }
      }
      return sendJson(res, 200, { received: true });
    }

    if (pathname === '/api/status') {
      return sendJson(res, 200, {
        version: '3.5.0',
        supportEmail: SUPPORT_EMAIL,
        publicSources: ['OFR', 'New York Fed', 'ECB', 'ISO 10383'],
        licensed: { connected: false, reason: 'Exact licensed product, entitlements and deployment constraints have not been configured.' },
        bloomberg: { available: false, state: 'Desktop BLPAPI not connected' },
        lseg: { available: false, state: 'LSEG Data Library not connected' },
        timestamp: new Date().toISOString()
      });
    }

    if (pathname === '/api/workspace') {
      const user = getSessionUser(req);
      if (!user || !user.subscriptionActive) {
        return sendJson(res, 402, { error: 'Active paid subscription required to access workspace.' });
      }
      return sendJson(res, 200, {
        accounts: [{
          id: 'primary-trading',
          name: 'Primary Trading Account',
          cash: 100000000,
          limitPct: 20,
          holdings: {},
          trades: [],
          fees: 0,
          realized: 0,
          guard: { enabled: true, paused: false, maxAge: 60, duplicate: 0, withdrawal: 0, cancelRate: 0, maxCancelRate: 50, shockPct: 15 }
        }],
        portfolios: [],
        message: 'Cloud workspace ready'
      });
    }

    return sendJson(res, 404, { error: 'Endpoint not found' });
  } catch (err) {
    return sendJson(res, 500, { error: err.message });
  }
}
