// Futárszolgálatok (CS6): the courier accounts the labels are made with (Beállítások).
//
//   GET  /api/couriers                 the five couriers, their fields and the saved account (credentials masked)
//   PUT  /api/couriers/:code           { active, settings, credentials } (credentials left empty keep what is stored)
//   POST /api/couriers/:code/test      an authenticated call to the courier

import { notFound, badRequest } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { LEADS } from '../lib/perm.js';
import { maskCredentials } from '../lib/crypto.js';
import { getCourierAccount, saveCourierAccount, setCourierError } from '../lib/accounts.js';
import { fieldsOf, mergeCredentials, optionList, readSettings } from '../lib/fields.js';
import { listCouriers, testConnection } from '../integrations/couriers/index.js';

async function courierOut(env, def) {
  let account = null;
  let credentialsError = '';
  try {
    account = await getCourierAccount(env, def.code);
  } catch {
    credentialsError = 'A mentett hozzáférési adatok nem olvashatók. Add meg őket újra.';
  }
  return {
    code: def.code, name: def.name, features: def.features,
    credentialFields: fieldsOf(def.credentialFields).map((f) => ({ ...f, options: f.options ? optionList(f.options) : undefined })),
    settingFields: fieldsOf(def.settingFields).filter((f) => f.key !== 'api_base_url').map((f) => ({ ...f, options: f.options ? optionList(f.options) : undefined })),
    active: !!(account && account.active), settings: account ? account.settings : {}, credentials: account ? maskCredentials(account.credentials) : {},
    credentials_error: credentialsError, last_error: account ? account.last_error : '', updated_at: account ? account.updated_at : null,
  };
}

const defOf = (code) => {
  const def = listCouriers().find((d) => d.code === code);
  if (!def) throw notFound('Ismeretlen futárszolgálat.');
  return def;
};

export function register(r) {
  r.get('/api/couriers', async (ctx) => ({ items: await Promise.all(listCouriers().map((d) => courierOut(ctx.env, d))) }), { roles: LEADS });

  r.put('/api/couriers/:code', async (ctx) => {
    const def = defOf(ctx.params.code);
    const body = await ctx.body();
    let current = null;
    try { current = await getCourierAccount(ctx.env, def.code); } catch { current = null; }
    const creds = mergeCredentials(def.credentialFields, body.credentials, current ? current.credentials : {});
    const sets = readSettings(fieldsOf(def.settingFields).filter((f) => f.key !== 'api_base_url'), body.settings, current ? current.settings : {});
    const active = body.active === undefined ? !!(current && current.active) : !!body.active;
    const errors = { ...sets.errors, ...(active ? creds.errors : {}) };
    if (Object.keys(errors).length) throw badRequest(active ? 'Az aktiváláshoz töltsd ki a kötelező mezőket.' : 'Ellenőrizd a megjelölt mezőket.', errors);
    await saveCourierAccount(ctx.env, def.code, { credentials: creds.credentials, settings: sets.settings, active });
    await audit(ctx, { module: 'settings', action: 'update', entity: 'courier_account', entityId: def.code, summary: `Futárszolgálat beállításai: ${def.name}${active ? ' (aktív)' : ''}` });
    return courierOut(ctx.env, def);
  }, { roles: LEADS });

  r.post('/api/couriers/:code/test', async (ctx) => {
    const def = defOf(ctx.params.code);
    let res;
    try {
      res = await testConnection(ctx.env, def.code);
    } catch (err) {
      res = { ok: false, message: (err && err.message) || 'A kapcsolat tesztelése nem sikerült.' };
      await setCourierError(ctx.env, def.code, res.message);
    }
    return res;
  }, { roles: LEADS });
}
