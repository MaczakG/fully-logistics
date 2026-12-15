// Kimenő e-mailek through Mailgun: the settings (the key encrypted, only masked back), switching on
// skips what was queued before, the 10-minute job sends the queue with attachments, a refused
// address fails, a temporary error keeps the e-mail queued and stops the round.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.mjs';

let srv;
let admin;
before(async () => {
  srv = await startServer();
  admin = await srv.admin();
  await srv.seedBasics();
});
after(async () => { await srv.stop(); });

const ok = (r) => { assert.ok(r.status >= 200 && r.status < 300, `${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const queue = (subject, to = 'a@example.com', attachments = '[]') => srv.sql(`INSERT INTO emails (client_id, to_address, subject, body, attachments)
  VALUES (101, '${to}', '${subject}', '<p>${subject}</p>', '${attachments}')`);
const status = async (subject) => (await srv.query('SELECT status, error, sent_at FROM emails WHERE subject = ?', subject))[0];
const send = async (statuses = []) => {
  const r = await srv.call('mail.sendQueued', [statuses]);
  assert.ok(r.ok, r.error);
  return r.result;
};

test('off until domain, sender and key are set; switching on skips the old queue', async () => {
  const s = ok(await admin.get('/api/settings'));
  assert.deepEqual(s.email, { domain: '', region: 'eu', from: '', from_name: '', reply_to: '', api_key: '', configured: false });
  await queue('Régi értesítő');
  assert.deepEqual((await send()).result, { sent: 0, failed: 0, waiting: 1 }, 'nothing goes out while off');
  assert.equal((await admin.post('/api/settings/email-test', {})).status, 409);

  const bad = await admin.put('/api/settings', { company: { name: 'Elmentetlen Kft.' }, email: { domain: 'nem domain', from: 'x' } });
  assert.equal(bad.status, 400);
  assert.ok(Object.keys(bad.data.error.fields).every((k) => k.startsWith('mail_')), JSON.stringify(bad.data.error.fields));
  assert.equal(ok(await admin.get('/api/settings')).company.name, 'Fully Logistics', 'nothing saved on an error');
  const badDomain = await admin.put('/api/settings', { email: { domain: 'nem domain' } });
  assert.deepEqual(badDomain.data.error.fields, { mail_domain: 'Például mg.fully.hu' });

  const put = ok(await admin.put('/api/settings', { email: { domain: 'MG.Fully.hu', region: 'eu', from: 'noreply@mg.fully.hu', from_name: 'Fully "Logistics"', reply_to: 'raktar@fully.hu', api_key: 'key-1234567890abcdef' } }));
  assert.equal(put.email.configured, true);
  assert.equal(put.email.domain, 'mg.fully.hu');
  assert.equal(put.email.api_key, 'ke••••ef', 'only masked back');
  const stored = await srv.query("SELECT value FROM settings WHERE key = 'email_secret'");
  assert.ok(JSON.parse(stored[0].value).startsWith('v1:') && !stored[0].value.includes('key-1234'), 'the key is stored encrypted');
  assert.deepEqual(await status('Régi értesítő'), { status: 'skipped', error: 'A küldés beállítása előtt készült.', sent_at: null });

  // saving again without a key keeps it
  ok(await admin.put('/api/settings', { email: { domain: 'mg.fully.hu', region: 'eu', from: 'noreply@mg.fully.hu', from_name: 'Fully "Logistics"', reply_to: 'raktar@fully.hu', api_key: '' } }));
  assert.equal(ok(await admin.get('/api/settings')).email.api_key, 'ke••••ef');
});

test('the job sends the queue with attachments; refused fails, temporary errors wait', async () => {
  assert.ok((await srv.call('mail.putFile', ['report/teszt.csv', 'sku;db\nA;1\n', 'text/csv'])).ok);
  await srv.sql("INSERT INTO documents (id, client_id, kind, filename, content_type, size, r2_key) VALUES (900, 101, 'report', 'készlet.csv', 'text/csv', 11, 'report/teszt.csv')");
  await queue('Átvételi értesítő', 'a@example.com, b@example.com', '[900]');
  await queue('Rossz cím', 'nem-cim');
  await queue('Hiányzó melléklet', 'a@example.com', '[999]');
  await queue('Mailgun leállt');
  await queue('Utána');

  const r = await send([200, 400, 503]);
  assert.deepEqual(r.result, { sent: 1, failed: 2, waiting: 2 });
  const [first, second, third] = r.requests;
  assert.equal(r.requests.length, 3, 'the missing attachment never reaches Mailgun, the round stops at the 503');
  assert.equal(first.url, 'https://api.eu.mailgun.net/v3/mg.fully.hu/messages');
  assert.equal(first.auth, `Basic ${Buffer.from('api:key-1234567890abcdef').toString('base64')}`);
  assert.equal(first.from, '"Fully Logistics" <noreply@mg.fully.hu>');
  assert.deepEqual(first.to, ['a@example.com', 'b@example.com']);
  assert.equal(first.subject, 'Átvételi értesítő');
  assert.equal(first.html, '<p>Átvételi értesítő</p>');
  assert.equal(first.reply_to, 'raktar@fully.hu');
  assert.deepEqual(first.attachments, [['készlet.csv', 'text/csv', 'sku;db\nA;1\n']]);
  assert.deepEqual(second.to, ['nem-cim']);
  assert.equal(third.subject, 'Mailgun leállt');

  assert.equal((await status('Átvételi értesítő')).status, 'sent');
  assert.ok((await status('Átvételi értesítő')).sent_at);
  assert.deepEqual(await status('Rossz cím'), { status: 'failed', error: "A Mailgun elutasította: 'to' parameter is not a valid address", sent_at: null });
  assert.deepEqual(await status('Hiányzó melléklet'), { status: 'failed', error: 'A melléklet nem található (999).', sent_at: null });
  assert.deepEqual(await status('Mailgun leállt'), { status: 'queued', error: 'A Mailgun most nem elérhető (503), a következő körben újra.', sent_at: null });
  assert.equal((await status('Utána')).status, 'queued');

  const again = await send();
  assert.deepEqual(again.result, { sent: 2, failed: 0, waiting: 0 });
  assert.deepEqual(again.requests.map((q) => q.subject), ['Mailgun leállt', 'Utána']);
  assert.deepEqual(await status('Mailgun leállt'), { status: 'sent', error: '', sent_at: (await status('Mailgun leállt')).sent_at });

  // the US region has its own address; the list shows the outcome
  ok(await admin.put('/api/settings', { email: { domain: 'mg.fully.hu', region: 'us', from: 'noreply@mg.fully.hu', api_key: '' } }));
  await queue('US');
  const us = await send([401]);
  assert.equal(us.requests[0].url, 'https://api.mailgun.net/v3/mg.fully.hu/messages');
  assert.equal(us.requests[0].from, '"Fully Logistics" <noreply@mg.fully.hu>', 'no sender name: the company\'s');
  assert.deepEqual(await status('US'), { status: 'queued', error: 'A Mailgun nem fogadta el az API kulcsot.', sent_at: null });
  const list = ok(await admin.get('/api/emails')).items;
  assert.equal(list.find((e) => e.subject === 'Rossz cím').status, 'failed');

  ok(await admin.put('/api/settings', { company: { name: 'Fully Kft.' } }));
  const named = await send();
  assert.equal(named.requests[0].from, '"Fully Kft." <noreply@mg.fully.hu>', 'the company\'s current name');
});
