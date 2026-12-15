// Test entry point: the real Worker plus two endpoints that only exist in tests
// (wrangler dev test/test-worker.js, see helpers.mjs). Never deployed: wrangler.jsonc points at
// worker/index.js.
//
//   POST /api/__test/sql   { sql }               runs raw SQL (fixtures)
//   POST /api/__test/call  { fn, args, as }      calls a library function directly, e.g.
//                      { fn: 'stock.addStock', args: [{ ... }], as: 1 }   ("as": user id for ctx.user)
//   The first argument of functions that take ctx is filled in automatically.

import app from '../worker/index.js';
import * as accounts from '../worker/lib/accounts.js';
import * as crypto from '../worker/lib/crypto.js';
import * as wms from '../worker/lib/wms.js';
import * as notify from '../worker/lib/notify.js';
import * as billing from '../worker/lib/billing.js';
import * as fx from '../worker/lib/fx.js';
import * as mailLib from '../worker/lib/mail.js';
import { scheduled } from '../worker/cron.js';
import { listPlatforms, runWithMockedHttp, testConnection } from '../worker/integrations/webshops/index.js';

// Splits SQL text into statements at semicolons outside quotes and comments.
function splitSql(text) {
  const out = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      cur += c;
      if (c === quote) quote = null;
    } else if (c === "'" || c === '"') {
      quote = c;
      cur += c;
    } else if (c === '-' && text[i + 1] === '-') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === ';') {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// The e-mail job against a scripted Mailgun: answers the statuses in order (then 200) and returns
// what each request carried; putFile puts a file in the bucket for an attachment.
const mail = {
  async sendQueued(env, statuses = []) {
    const requests = [];
    const fetch = async (url, init) => {
      const f = init.body;
      requests.push({ url: String(url), auth: init.headers.authorization, from: f.get('from'), to: f.getAll('to'), subject: f.get('subject'),
        html: f.get('html'), reply_to: f.get('h:Reply-To'), attachments: await Promise.all(f.getAll('attachment').map(async (a) => [a.name, a.type, await a.text()])) });
      const status = statuses[requests.length - 1] ?? 200;
      return Response.json(status === 200 ? { id: `<m${requests.length}@mg.example>`, message: 'Queued. Thank you.' } : { message: "'to' parameter is not a valid address" }, { status });
    };
    return { result: await mailLib.sendQueued(env, { fetch }), requests };
  },
  putFile: (env, key, text, type) => env.FILES.put(key, text, { httpMetadata: { contentType: type } }),
};

const LIBS = { accounts, crypto, wms, notify, billing, fx, mail, cron: { scheduled }, webshops: { runWithMockedHttp, listPlatforms, testConnection } };
// Functions whose first parameter is env rather than ctx.
const TAKES_ENV = /^(accounts|crypto|webshops|mail)\.|^cron\.scheduled$|^notify\.runNotifications$|^billing\.storageSnapshot$|^fx\.(ratesJob|refreshRates)$/;
// Functions whose first parameter is the D1 database.
const TAKES_DB = /^wms\.(productByCode|searchProducts|locationByCode|rules)$/;

export default {
  async fetch(req, env, exec) {
    const url = new URL(req.url);
    if (url.pathname === '/api/__test/sql') {
      const { sql } = await req.json();
      try {
        const statements = splitSql(sql);
        await env.DB.batch(statements.map((q) => env.DB.prepare(q)));
        return Response.json({ ok: true, count: statements.length });
      } catch (e) {
        return Response.json({ ok: false, error: String(e.message || e) }, { status: 500 });
      }
    }
    if (url.pathname === '/api/__test/query') {
      const { sql, args = [] } = await req.json();
      const { results } = await env.DB.prepare(sql).bind(...args).all();
      return Response.json({ results });
    }
    if (url.pathname === '/api/__test/call') {
      const { fn, args = [], as = null } = await req.json();
      const [ns, name] = fn.split('.');
      const f = LIBS[ns] && LIBS[ns][name];
      if (typeof f !== 'function') return Response.json({ ok: false, error: `unknown function ${fn}` }, { status: 404 });
      let user = null;
      if (as) {
        const u = await env.DB.prepare('SELECT u.id, u.name, u.client_id, r.key AS role_key FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?').bind(as).first();
        user = u ? { id: u.id, name: u.name, role_key: u.role_key, is_admin: u.role_key === 'admin', client_id: u.client_id } : null;
      }
      const ctx = { env, user, device: 'teszt', waitUntil: (p) => exec.waitUntil(p), req, url };
      try {
        const out = TAKES_DB.test(fn) ? await f(env.DB, ...args) : TAKES_ENV.test(fn) ? await f(env, ...args) : await f(ctx, ...args);
        return Response.json({ ok: true, result: out ?? null });
      } catch (e) {
        return Response.json({ ok: false, status: e.status || 500, error: String(e.message || e), fields: e.fields || null });
      }
    }
    return app.fetch(req, env, exec);
  },
  scheduled: app.scheduled,
};
