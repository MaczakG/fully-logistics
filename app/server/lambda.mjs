// AWS Lambda entry (deploy/aws-lambda): the same Worker behind a Lambda function URL, paid per
// request. A function URL call (response streaming) answers like server/index.mjs does: /api/* from
// the Worker, everything else from dist/. The scheduled jobs come from EventBridge rules:
//   { "cron": "*/10 * * * *" }   the Worker's scheduled() with that cron
//   { "job": "backup" }          database backup to S3 (backups/db/)
//   { "task": "demo-seed" | "demo-remove" | "migrate" | "net" }   by hand (deploy.mjs task <name>)
//
// Settings (environment):
//   DB_PATH                 the SQLite file on the EFS mount, e.g. /mnt/data/app.sqlite
//   SQLITE_JOURNAL_MODE     DELETE (EFS has no shared memory for WAL)
//   S3_BUCKET, S3_REGION    files (files/) and backups; credentials are the function's role
//   ENCRYPTION_KEY, SETUP_TOKEN
//   EGRESS_FUNCTION         the function that makes outbound HTTP calls (this one runs in a VPC with
//                           IPv6 only, no NAT); calls to AWS itself go direct
import { createAssets } from './assets.mjs';
import { D1Database } from './d1.mjs';
import { executionContext } from './http.mjs';
import { migrate } from './migrate.mjs';
import { backupDatabase } from './backup.mjs';
import { S3Bucket } from './bucket.mjs';
import { awsFetch } from './sigv4.mjs';

const E = process.env;
const region = E.S3_REGION || E.AWS_REGION || 'eu-central-1';
// The role's temporary key, read when used (the runtime sets these for the whole environment's life).
const roleCredentials = () => ({ accessKeyId: E.AWS_ACCESS_KEY_ID, secretAccessKey: E.AWS_SECRET_ACCESS_KEY, sessionToken: E.AWS_SESSION_TOKEN });

/* ------------------------------------------------------------ outbound HTTP through the egress function */
const directFetch = globalThis.fetch;
const isAws = (host) => host.endsWith('.amazonaws.com') || host.endsWith('.api.aws');
const b64 = (buf) => Buffer.from(buf).toString('base64');
async function egressFetch(input, init = {}) {
  const req = new Request(input, init);
  const host = new URL(req.url).hostname;
  if (!E.EGRESS_FUNCTION || isAws(host)) return directFetch(req);
  const body = req.body ? b64(await req.arrayBuffer()) : null;
  const payload = JSON.stringify({ url: req.url, method: req.method, headers: [...req.headers], body, redirect: req.redirect });
  // the dual-stack Lambda endpoint answers over IPv6
  const url = `https://lambda.${region}.api.aws/2015-03-31/functions/${encodeURIComponent(E.EGRESS_FUNCTION)}/invocations`;
  const res = await awsFetch(url, { method: 'POST', service: 'lambda', region, credentials: roleCredentials(), body: payload, headers: { 'content-type': 'application/json' }, fetchImpl: directFetch });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || res.headers.get('x-amz-function-error') || out.error) {
    throw new TypeError(`fetch failed: ${out.error || out.errorMessage || `egress ${res.status}`}`);
  }
  return new Response(out.body ? Buffer.from(out.body, 'base64') : null, { status: out.status, statusText: out.statusText, headers: out.headers });
}
globalThis.fetch = egressFetch;

/* ------------------------------------------------------------ the app, once per execution environment */
let ready = null;
function app() {
  ready ??= (async () => {
    if (E.MIGRATE_ON_START !== '0') await migrate(E.DB_PATH, { log: () => {} });
    const worker = (await import('../worker/index.js')).default;
    const DB = new D1Database(E.DB_PATH, { busyTimeoutMs: 15000 });
    const bucket = (prefix) => new S3Bucket({ bucket: E.S3_BUCKET, region, credentials: roleCredentials(), prefix });
    const vars = { SETUP_TOKEN: E.SETUP_TOKEN || '', ENCRYPTION_KEY: E.ENCRYPTION_KEY || '', ...(E.GEOCODER_URL !== undefined ? { GEOCODER_URL: E.GEOCODER_URL } : {}) };
    const env = { ...vars, DB, FILES: bucket('files/'), ASSETS: createAssets(new URL('../dist', import.meta.url).pathname) };
    return { worker, env, backups: bucket('') };
  })().catch((err) => { ready = null; throw err; });
  return ready;
}

// Every waitUntil task finishes before the function returns: a frozen environment would lose them.
async function settle(pending) {
  while (pending.size) await Promise.allSettled([...pending]);
}

/* ------------------------------------------------------------ function URL requests */
function toRequest(event) {
  const http = event.requestContext.http;
  const headers = new Headers();
  for (const [k, v] of Object.entries(event.headers || {})) if (k !== 'cf-connecting-ip') headers.set(k, v);
  if (event.cookies && event.cookies.length) headers.set('cookie', event.cookies.join('; '));
  if (http.sourceIp) headers.set('cf-connecting-ip', http.sourceIp);
  const url = `https://${event.requestContext.domainName}${event.rawPath}${event.rawQueryString ? `?${event.rawQueryString}` : ''}`;
  const hasBody = !['GET', 'HEAD'].includes(http.method) && event.body != null;
  const body = hasBody ? Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8') : undefined;
  return new Request(url, { method: http.method, headers, body });
}

async function serve(event, stream) {
  const pending = new Set();
  let response;
  try {
    const { worker, env } = await app();
    const request = toRequest(event);
    response = new URL(request.url).pathname.startsWith('/api/')
      ? await worker.fetch(request, env, executionContext(pending))
      : await env.ASSETS.fetch(request);
  } catch (err) {
    console.error('request failed', event.requestContext?.http?.method, event.rawPath, err && err.stack ? err.stack : err);
    response = Response.json({ error: { code: 'internal', message: 'Váratlan hiba történt.' } }, { status: 500 });
  }
  const headers = {};
  response.headers.forEach((value, name) => { if (name !== 'set-cookie') headers[name] = value; });
  const cookies = response.headers.getSetCookie();
  const out = awslambda.HttpResponseStream.from(stream, { statusCode: response.status, headers, cookies });
  if (response.body && event.requestContext.http.method !== 'HEAD') {
    for await (const chunk of response.body) out.write(chunk);
  } else if (!response.body) out.write(''); // a body-less answer still needs one write before end
  out.end();
  await settle(pending);
}

/* ------------------------------------------------------------ jobs and tasks */
async function job(event) {
  const { worker, env, backups } = await app();
  if (event.cron) {
    const pending = new Set();
    await worker.scheduled({ cron: event.cron, scheduledTime: Date.now(), type: 'scheduled' }, env, executionContext(pending));
    await settle(pending);
    return { ok: true, cron: event.cron };
  }
  if (event.job === 'backup') return { ok: true, key: await backupDatabase(E.DB_PATH, backups) };
  if (event.task === 'migrate') return { ok: true, applied: await migrate(E.DB_PATH, { log: () => {} }) };
  if (event.task === 'net') { // can the app reach the outside: one IPv4-only and one AWS host
    const probe = async (url) => { try { return `${(await fetch(url, { method: 'HEAD' })).status}`; } catch (err) { return `${err.message}`; } };
    return { ok: true, 'webapi.foxpost.hu': await probe('https://webapi.foxpost.hu/'), 'nominatim.openstreetmap.org': await probe('https://nominatim.openstreetmap.org/status'), s3: await probe(`https://${E.S3_BUCKET}.s3.${region}.amazonaws.com/`) };
  }
  if (event.task === 'demo-seed' || event.task === 'demo-remove') {
    const { seedDemo, removeDemo } = await import('./demo-seed.mjs');
    const lines = [];
    const log = (...a) => lines.push(a.join(' '));
    if (event.task === 'demo-remove') await removeDemo({ env, log });
    else {
      // the first active administrator, as demo-seed.mjs picks it
      const admin = await env.DB.prepare(`SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
        WHERE r.is_admin = 1 AND u.active = 1 ORDER BY u.must_change_password, u.id LIMIT 1`).first();
      if (!admin) return { ok: false, error: 'Nincs aktív adminisztrátor: előbb hozd létre az elsőt a telepítési kóddal.' };
      await seedDemo({ worker, env, adminId: admin.id, log });
    }
    return { ok: true, log: lines };
  }
  return { ok: false, error: `Ismeretlen feladat: ${JSON.stringify(event)}` };
}

export const handler = awslambda.streamifyResponse(async (event, stream) => {
  if (event && event.requestContext && event.requestContext.http) return serve(event, stream);
  // EventBridge or a direct invoke: the answer is JSON
  let result;
  try {
    result = await job(event || {});
  } catch (err) {
    console.error('job failed', JSON.stringify(event), err && err.stack ? err.stack : err);
    result = { ok: false, error: err.message };
  }
  stream.write(JSON.stringify(result));
  stream.end();
});
