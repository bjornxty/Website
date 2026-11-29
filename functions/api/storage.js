const AUTH_KEY = 'auth/passwords.json';
const INDEX_KEY = 'data/index.json';
const FILE_PREFIX = 'files/';
const BUCKET = 'bjornon-storage';
const MAX_FILE = 5 * 1000 * 1000 * 1000;
const MAX_TEXT = 20000;
const MAX_JSON = 20 * 1000;
const MAX_TEXT_JSON = 150 * 1000;
const PUT_TTL = 900;
const GET_TTL = 120;
const FAIL_LIMIT = 5;
const FAIL_WINDOW = 15 * 60 * 1000;
const LOCK_MS = 15 * 60 * 1000;
const ID_RE = /^[a-z0-9]{6,12}-[a-f0-9]{16}$/;
const RC_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const te = new TextEncoder();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function reply(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Pragma': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...extra
    }
  });
}
const fail = (msg, status = 400, extra) => reply({ error: msg }, status, extra);

const b64 = (u8) => { let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
const sha = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(s)));

async function digest(salt, secret) {
  const p = te.encode(secret);
  const d = new Uint8Array(salt.length + p.length);
  d.set(salt);
  d.set(p, salt.length);
  return new Uint8Array(await crypto.subtle.digest('SHA-256', d));
}

function timingEq(a, b) {
  if (a.length !== b.length) return false;
  if (crypto.subtle && typeof crypto.subtle.timingSafeEqual === 'function') return crypto.subtle.timingSafeEqual(a, b);
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a[i] ^ b[i];
  return r === 0;
}

async function makeCred(secret) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { salt: b64(salt), hash: b64(await digest(salt, secret)) };
}
async function check(cred, secret) {
  return timingEq(await digest(unb64(cred.salt), String(secret)), unb64(cred.hash));
}

function newRecovery() {
  const r = crypto.getRandomValues(new Uint8Array(25));
  let s = '';
  for (const b of r) s += RC_ALPHABET[b % RC_ALPHABET.length];
  return s;
}
const fmtRecovery = (s) => s.match(/.{5}/g).join('-');
const normRecovery = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

function validSecret(mode, kind, v) {
  if (typeof v !== 'string' || !v) return 'Missing value';
  if (mode === 'pin') {
    const min = kind === 'vault' ? 8 : 6;
    if (!/^\d+$/.test(v)) return 'A PIN can only contain digits';
    if (v.length < min || v.length > 16) return `${kind === 'vault' ? 'Vault' : 'Upload'} PIN needs ${min} to 16 digits`;
    return null;
  }
  const min = kind === 'vault' ? 12 : 8;
  if (v.length < min || v.length > 128) return `${kind === 'vault' ? 'Vault' : 'Upload'} password needs ${min} to 128 characters`;
  return null;
}

function cleanName(s) {
  let t = String(s || '').replace(/[\u0000-\u001f\u007f]/g, '').trim() || 'file';
  const bytes = te.encode(t);
  if (bytes.length > 480) t = new TextDecoder().decode(bytes.slice(0, 480)).replace(/\uFFFD+$/, '');
  return t;
}
function newId() {
  return Date.now().toString(36) + '-' + hex(crypto.getRandomValues(new Uint8Array(8)));
}

async function loadAuth(env) {
  const o = await env.STORAGE.get(AUTH_KEY);
  if (!o) return null;
  try { return await o.json(); }
  catch { throw fail('Auth file is unreadable', 500); }
}
const saveAuth = (env, auth) => {
  auth.updatedAt = new Date().toISOString();
  return env.STORAGE.put(AUTH_KEY, JSON.stringify(auth), { httpMetadata: { contentType: 'application/json' } });
};

async function readJson(request, max = MAX_JSON) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > max) throw fail('Request too large', 413);
  try {
    const o = await request.json();
    return o && typeof o === 'object' ? o : {};
  } catch { throw fail('Bad request', 400); }
}

async function readIndex(env) {
  const o = await env.STORAGE.get(INDEX_KEY);
  if (!o) return [];
  try { return JSON.parse(await o.text()).items || []; }
  catch { throw fail('Index is unreadable', 500); }
}

async function mutateIndex(env, fn) {
  for (let i = 0; i < 8; i++) {
    const o = await env.STORAGE.get(INDEX_KEY);
    let items = [];
    if (o) {
      try { items = JSON.parse(await o.text()).items || []; }
      catch { throw fail('Index is unreadable', 500); }
    }
    const next = fn(items);
    if (next === null) return items;
    const done = await env.STORAGE.put(INDEX_KEY, JSON.stringify({ v: 1, items: next }), {
      httpMetadata: { contentType: 'application/json' },
      onlyIf: o ? { etagMatches: o.etag } : { etagDoesNotMatch: '*' }
    });
    if (done) return next;
  }
  throw fail('Busy, try again', 409);
}

const hmac = async (key, data) => {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, te.encode(data)));
};
const awsEncode = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

async function sign({ method, host, path, access, secret, region, now, expires, extra }) {
  const stamp = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = stamp.slice(0, 8);
  const scope = `${day}/${region}/s3/aws4_request`;
  const params = {
    ...extra,
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${access}/${scope}`,
    'X-Amz-Date': stamp,
    'X-Amz-Expires': String(expires),
    'X-Amz-SignedHeaders': 'host'
  };
  const query = Object.keys(params).sort().map((k) => `${awsEncode(k)}=${awsEncode(params[k])}`).join('&');
  const canonical = [method, path, query, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, hex(await sha(canonical))].join('\n');
  let k = await hmac(te.encode('AWS4' + secret), day);
  for (const part of [region, 's3', 'aws4_request']) k = await hmac(k, part);
  return `https://${host}${path}?${query}&X-Amz-Signature=${hex(await hmac(k, toSign))}`;
}

function r2Url(env, method, key, ttl, extra = {}) {
  const account = String(env.ACCOUNTID || '').trim();
  const access = String(env.ACCESSKEY || '').trim();
  const secret = String(env.SECRETKEY || '').trim();
  if (!account || !access || !secret) throw fail('Direct transfer is not configured. Set ACCOUNTID, ACCESSKEY and SECRETKEY.', 500);
  return sign({
    method,
    host: `${account}.r2.cloudflarestorage.com`,
    path: '/' + [BUCKET, ...key.split('/')].map(awsEncode).join('/'),
    access,
    secret,
    region: 'auto',
    now: new Date(),
    expires: ttl,
    extra
  });
}

async function attemptsKey(request) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  return 'auth/attempts/' + hex(await sha('vault-rl:' + ip)).slice(0, 32) + '.json';
}

async function guarded(request, env, verify, message, status = 401) {
  const key = await attemptsKey(request);
  const o = await env.STORAGE.get(key);
  let rec = null;
  if (o) { try { rec = await o.json(); } catch { rec = null; } }
  const now = Date.now();

  if (rec && rec.until > now) {
    const wait = Math.ceil((rec.until - now) / 1000);
    return { res: fail('Too many attempts. Try again in ' + Math.ceil(wait / 60) + ' min.', 429, { 'Retry-After': String(wait) }) };
  }

  const out = await verify();
  if (out) {
    if (rec) await env.STORAGE.delete(key);
    return { out };
  }

  const fresh = rec && now - rec.first < FAIL_WINDOW;
  const n = fresh ? rec.n + 1 : 1;
  await env.STORAGE.put(key, JSON.stringify({ n, first: fresh ? rec.first : now, until: n >= FAIL_LIMIT ? now + LOCK_MS : 0 }));
  await sleep(900 + 300 * Math.min(n, 6));
  return { res: fail(message, status) };
}

async function roleOf(request, auth) {
  const raw = request.headers.get('X-Vault-Pass') || '';
  let pass = '';
  try { pass = decodeURIComponent(raw); } catch { return null; }
  if (!pass || pass.length > 256) return null;
  const [isVault, isUpload] = await Promise.all([check(auth.vault, pass), check(auth.upload, pass)]);
  return isVault ? 'vault' : isUpload ? 'upload' : null;
}

async function authed(request, env, auth, need) {
  const g = await guarded(request, env, async () => {
    const role = await roleOf(request, auth);
    return role && (need !== 'vault' || role === 'vault') ? role : null;
  }, 'Wrong password', 401);
  return g.res ? g : { role: g.out };
}

export async function onRequest({ request, env }) {
  try {
    return await route(request, env);
  } catch (e) {
    if (e instanceof Response) return e;
    console.error('storage error:', e && e.message);
    return fail('Server error', 500);
  }
}

async function route(request, env) {
  if (!env.STORAGE) return fail('Storage is not connected. Bind the R2 bucket bjornon-storage as STORAGE.', 500);

  const url = new URL(request.url);
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) return fail('Forbidden', 403);

  const action = url.searchParams.get('action') || '';
  const method = request.method;
  const auth = await loadAuth(env);

  if (action === 'status') {
    if (method !== 'GET') return fail('Method not allowed', 405, { Allow: 'GET' });
    return reply({ configured: !!auth, mode: auth ? auth.mode : 'password', setupKeyRequired: !auth && !!env.SETUPKEY });
  }
  if (action === 'setup') {
    if (method !== 'POST') return fail('Method not allowed', 405, { Allow: 'POST' });
    return setup(request, env, auth);
  }
  if (!auth) return fail('Not set up yet', 409);
  if (action === 'reset') {
    if (method !== 'POST') return fail('Method not allowed', 405, { Allow: 'POST' });
    return reset(request, env, auth);
  }

  const rules = {
    login: ['POST', 'upload'],
    'presign-put': ['POST', 'upload'],
    complete: ['POST', 'upload'],
    text: ['POST', 'upload'],
    list: ['GET', 'vault'],
    'download-url': ['GET', 'vault'],
    delete: ['POST', 'vault'],
    change: ['POST', 'vault'],
    mode: ['POST', 'vault']
  };
  const rule = rules[action];
  if (!rule) return fail('Unknown action', 404);
  if (method !== rule[0]) return fail('Method not allowed', 405, { Allow: rule[0] });

  const need = action === 'login' && url.searchParams.get('need') === 'vault' ? 'vault' : rule[1];
  const a = await authed(request, env, auth, need);
  if (a.res) return a.res;

  switch (action) {
    case 'login': return reply({ ok: true, role: a.role });
    case 'presign-put': return presignPut(request, env);
    case 'complete': return complete(request, env);
    case 'text': return saveText(request, env);
    case 'list': return reply({ items: await readIndex(env) });
    case 'download-url': return downloadUrl(url, env);
    case 'delete': return remove(url, env);
    case 'change': return change(request, env, auth);
    case 'mode': return setMode(request, env, auth);
  }
  return fail('Unknown action', 404);
}

async function setup(request, env, auth) {
  if (auth) return fail('Already set up', 403);
  const b = await readJson(request);

  if (env.SETUPKEY) {
    const g = await guarded(request, env, async () => timingEq(await sha(String(b.setupKey || '')), await sha(String(env.SETUPKEY))), 'Wrong setup key', 403);
    if (g.res) return g.res;
  }

  const mode = b.mode === 'pin' ? 'pin' : 'password';
  const err = validSecret(mode, 'upload', b.uploadPass) || validSecret(mode, 'vault', b.vaultPass);
  if (err) return fail(err);
  if (b.uploadPass === b.vaultPass) return fail('Use two different values');

  const code = newRecovery();
  const now = new Date().toISOString();
  const rec = {
    v: 1, mode, createdAt: now, updatedAt: now,
    upload: await makeCred(b.uploadPass),
    vault: await makeCred(b.vaultPass),
    recovery: await makeCred(code)
  };
  const done = await env.STORAGE.put(AUTH_KEY, JSON.stringify(rec), {
    httpMetadata: { contentType: 'application/json' },
    onlyIf: { etagDoesNotMatch: '*' }
  });
  if (!done) return fail('Already set up', 409);
  return reply({ ok: true, recovery: fmtRecovery(code) });
}

async function reset(request, env, auth) {
  const b = await readJson(request);
  const g = await guarded(request, env, () => check(auth.recovery, normRecovery(b.recovery)), 'That recovery code is not valid', 403);
  if (g.res) return g.res;

  const err = validSecret(auth.mode, 'upload', b.uploadPass) || validSecret(auth.mode, 'vault', b.vaultPass);
  if (err) return fail(err);
  if (b.uploadPass === b.vaultPass) return fail('Use two different values');

  const code = newRecovery();
  auth.upload = await makeCred(b.uploadPass);
  auth.vault = await makeCred(b.vaultPass);
  auth.recovery = await makeCred(code);
  await saveAuth(env, auth);
  return reply({ ok: true, recovery: fmtRecovery(code) });
}

async function change(request, env, auth) {
  const b = await readJson(request);
  const g = await guarded(request, env, () => check(auth.vault, String(b.current || '')), 'Current vault password is wrong', 403);
  if (g.res) return g.res;

  const target = b.target === 'upload' ? 'upload' : 'vault';
  const err = validSecret(auth.mode, target, b.next);
  if (err) return fail(err);
  const other = target === 'vault' ? auth.upload : auth.vault;
  if (await check(other, b.next)) return fail('Use two different values');

  auth[target] = await makeCred(b.next);
  await saveAuth(env, auth);
  return reply({ ok: true });
}

async function setMode(request, env, auth) {
  const b = await readJson(request);
  const g = await guarded(request, env, () => check(auth.vault, String(b.current || '')), 'Current vault password is wrong', 403);
  if (g.res) return g.res;

  const mode = b.mode === 'pin' ? 'pin' : 'password';
  const err = validSecret(mode, 'upload', b.uploadPass) || validSecret(mode, 'vault', b.vaultPass);
  if (err) return fail(err);
  if (b.uploadPass === b.vaultPass) return fail('Use two different values');

  auth.mode = mode;
  auth.upload = await makeCred(b.uploadPass);
  auth.vault = await makeCred(b.vaultPass);
  await saveAuth(env, auth);
  return reply({ ok: true, mode });
}

async function presignPut(request, env) {
  const b = await readJson(request);
  const size = b.size;
  if (!Number.isInteger(size) || size < 0) return fail('Bad file size');
  if (size > MAX_FILE) return fail('File is larger than 5 GB', 413);
  const id = newId();
  const url = await r2Url(env, 'PUT', FILE_PREFIX + id, PUT_TTL);
  return reply({ ok: true, id, url, expires: PUT_TTL });
}

async function complete(request, env) {
  const b = await readJson(request);
  const id = String(b.id || '');
  if (!ID_RE.test(id)) return fail('Bad id');
  const head = await env.STORAGE.head(FILE_PREFIX + id);
  if (!head) return fail('That upload did not reach storage', 404);
  const item = { id, kind: 'file', name: cleanName(b.name), size: head.size, ts: new Date().toISOString() };
  await mutateIndex(env, (items) => (items.some((x) => x.id === id) ? null : [...items, item]));
  return reply({ ok: true, item });
}

async function saveText(request, env) {
  const b = await readJson(request, MAX_TEXT_JSON);
  const text = typeof b.text === 'string' ? b.text : '';
  if (!text.trim()) return fail('Nothing to send');
  if (text.length > MAX_TEXT) return fail('Text is too long (20,000 characters max)', 413);
  const item = { id: newId(), kind: 'text', name: '', size: te.encode(text).length, ts: new Date().toISOString(), text };
  await mutateIndex(env, (items) => [...items, item]);
  return reply({ ok: true, id: item.id });
}

async function downloadUrl(url, env) {
  const id = url.searchParams.get('id') || '';
  if (!ID_RE.test(id)) return fail('Bad id');
  const item = (await readIndex(env)).find((x) => x.id === id && x.kind === 'file');
  if (!item) return fail('Not found', 404);
  const ascii = item.name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const disposition = `attachment; filename="${ascii}"; filename*=UTF-8''${awsEncode(item.name)}`;
  const link = await r2Url(env, 'GET', FILE_PREFIX + id, GET_TTL, {
    'response-content-disposition': disposition,
    'response-content-type': 'application/octet-stream'
  });
  return reply({ ok: true, url: link, name: item.name });
}

async function remove(url, env) {
  const id = url.searchParams.get('id') || '';
  if (!ID_RE.test(id)) return fail('Bad id');
  await mutateIndex(env, (items) => (items.some((x) => x.id === id) ? items.filter((x) => x.id !== id) : null));
  await env.STORAGE.delete(FILE_PREFIX + id);
  return reply({ ok: true });
}
