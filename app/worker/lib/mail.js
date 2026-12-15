// Outgoing e-mails (the emails table, ÁT9, VR8, the client notifications) through Mailgun's HTTP API.
// Beállítások > Általános: the sending domain verified in Mailgun, its region (EU or US), the sender
// (its name, else the company's) and an optional reply-to address; the API key (a domain sending key is enough) is stored encrypted
// with ENCRYPTION_KEY and never goes back to the browser. Sending is on when domain, sender and key
// are all set. The 10-minute job sends the queued e-mails with their attachments: a refused one
// (bad address) is failed, a temporary error (Mailgun down, wrong key, rate limit) stays queued with
// its error and the round stops, the next round tries again.

import { all, first, getSetting, run, setSetting } from './db.js';
import { decryptJson, encryptJson } from './crypto.js';
import { nowIso } from './time.js';

const SETTINGS_KEY = 'email';
const SECRET_KEY = 'email_secret';
export const MAIL_DEFAULTS = { domain: '', region: 'eu', from: '', from_name: '', reply_to: '' };
const API = { eu: 'https://api.eu.mailgun.net', us: 'https://api.mailgun.net' };

export async function mailSettings(env) {
  const saved = (await getSetting(env.DB, SETTINGS_KEY, {})) || {};
  const settings = Object.fromEntries(Object.entries(MAIL_DEFAULTS).map(([k, v]) => [k, saved[k] ?? v]));
  let apiKey = '';
  const secret = await getSetting(env.DB, SECRET_KEY, null);
  if (secret) {
    try { apiKey = (await decryptJson(env, secret)).api_key || ''; } catch { apiKey = ''; }
  }
  const company = (await getSetting(env.DB, 'company', {})) || {};
  return { settings, apiKey, name: settings.from_name || company.name || '', configured: !!(settings.domain && settings.from && apiKey) };
}

// Saves the settings (and the key when a new one is given). When sending is switched on, the
// e-mails queued before are not sent any more: they would reach the clients days or weeks late.
export async function saveMailSettings(env, settings, apiKey) {
  const before = await mailSettings(env);
  await setSetting(env.DB, SETTINGS_KEY, { ...MAIL_DEFAULTS, ...settings });
  if (apiKey) await setSetting(env.DB, SECRET_KEY, await encryptJson(env, { api_key: apiKey }));
  const after = await mailSettings(env);
  if (after.configured && !before.configured) {
    await run(env.DB, "UPDATE emails SET status = 'skipped', error = 'A küldés beállítása előtt készült.' WHERE status = 'queued'");
  }
  return after;
}

const addresses = (text) => String(text || '').split(/[\s,;]+/).filter(Boolean);

function errorOf(status, message) {
  if (status === 401) return 'A Mailgun nem fogadta el az API kulcsot.';
  if (status === 403 || status === 404) return 'A Mailgun nem ismeri a domaint ezzel a kulccsal (domain, régió vagy kulcs hibás).';
  if (status === 429) return 'A Mailgun túl sok kérést kapott, a következő körben újra.';
  if (status >= 500) return `A Mailgun most nem elérhető (${status}), a következő körben újra.`;
  return `A Mailgun elutasította: ${message || status}`.slice(0, 500);
}

// One message. -> { ok, id } or { ok: false, retry, error }
export async function sendMail({ settings, apiKey, name: sender }, { to, subject, html, attachments = [] }, f = fetch) {
  const form = new FormData();
  const name = String(sender || '').replace(/["<>\r\n]/g, '').trim();
  form.append('from', name ? `"${name}" <${settings.from}>` : settings.from);
  for (const a of addresses(to)) form.append('to', a);
  form.append('subject', subject);
  form.append('html', html);
  if (settings.reply_to) form.append('h:Reply-To', settings.reply_to);
  for (const a of attachments) form.append('attachment', new Blob([a.data], { type: a.contentType }), a.filename);
  let res;
  try {
    res = await f(`${API[settings.region] || API.eu}/v3/${encodeURIComponent(settings.domain)}/messages`, {
      method: 'POST', headers: { authorization: `Basic ${btoa(`api:${apiKey}`)}` }, body: form,
    });
  } catch (err) {
    return { ok: false, retry: true, error: `A Mailgun nem érhető el: ${err.message || err}` };
  }
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = {}; }
  if (res.ok) return { ok: true, id: data.id || '' };
  const retry = [401, 403, 404, 429].includes(res.status) || res.status >= 500;
  return { ok: false, retry, error: errorOf(res.status, data.message || text) };
}

async function attachmentsOf(env, json) {
  const ids = JSON.parse(json || '[]');
  const out = [];
  for (const id of ids) {
    const doc = await first(env.DB, 'SELECT filename, content_type, r2_key FROM documents WHERE id = ?', id);
    const obj = doc && await env.FILES.get(doc.r2_key);
    if (!obj) throw new Error(`A melléklet nem található (${id}).`);
    out.push({ filename: doc.filename, contentType: doc.content_type, data: await obj.arrayBuffer() });
  }
  return out;
}

// The 10-minute job. -> { sent, failed, waiting }
const waitingCount = async (db) => (await first(db, "SELECT COUNT(*) AS n FROM emails WHERE status = 'queued'")).n;

export async function sendQueued(env, { fetch: f = fetch, limit = 50 } = {}) {
  const conf = await mailSettings(env);
  if (!conf.configured) return { sent: 0, failed: 0, waiting: await waitingCount(env.DB) };
  const rows = await all(env.DB, "SELECT * FROM emails WHERE status = 'queued' ORDER BY id LIMIT ?", limit);
  let sent = 0;
  let failed = 0;
  for (const e of rows) {
    let r;
    try {
      r = await sendMail(conf, { to: e.to_address, subject: e.subject, html: e.body, attachments: await attachmentsOf(env, e.attachments) }, f);
    } catch (err) {
      r = { ok: false, retry: false, error: String(err.message || err) };
    }
    if (r.ok) {
      await run(env.DB, "UPDATE emails SET status = 'sent', sent_at = ?, error = '' WHERE id = ?", nowIso(), e.id);
      sent++;
    } else if (r.retry) {
      await run(env.DB, 'UPDATE emails SET error = ? WHERE id = ?', r.error, e.id);
      break;
    } else {
      await run(env.DB, "UPDATE emails SET status = 'failed', error = ? WHERE id = ?", r.error, e.id);
      failed++;
    }
  }
  return { sent, failed, waiting: await waitingCount(env.DB) };
}
