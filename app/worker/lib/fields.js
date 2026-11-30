// The fields of an outside service (webshop platform, courier): credentials and settings described by
// the adapter ({ key, label, type, required, options, default, help }), read from a form.

export const fieldsOf = (list) => (Array.isArray(list) ? list.filter((f) => f && f.key) : []);
export const optionList = (options) => (Array.isArray(options) ? options.map((o) => (Array.isArray(o) ? { value: String(o[0]), label: String(o[1] ?? o[0]) }
  : o && typeof o === 'object' ? { value: String(o.value), label: String(o.label ?? o.value) } : { value: String(o), label: String(o) })) : []);
const BOOL = new Set(['checkbox', 'bool', 'boolean']);
const NUM = new Set(['number', 'int', 'integer', 'num']);

// Settings from the platform's setting fields; errors keyed "set_<key>".
export function readSettings(fields, incoming, stored = {}) {
  const out = {};
  const errors = {};
  const src = incoming && typeof incoming === 'object' ? incoming : {};
  for (const f of fieldsOf(fields)) {
    const raw = Object.prototype.hasOwnProperty.call(src, f.key) ? src[f.key] : stored[f.key];
    const t = String(f.type || 'text').toLowerCase();
    if (BOOL.has(t)) { out[f.key] = raw === undefined ? !!f.default : raw === true || raw === 1 || raw === '1' || raw === 'true' || raw === 'on'; continue; }
    if (raw === undefined || raw === null || String(raw).trim() === '') {
      if (f.required) errors[`set_${f.key}`] = 'Kötelező mező.';
      else if (f.default !== undefined) out[f.key] = f.default;
      continue;
    }
    if (NUM.has(t)) {
      const x = Number(String(raw).replace(',', '.'));
      if (!Number.isFinite(x)) errors[`set_${f.key}`] = 'Számot várunk.';
      else out[f.key] = x;
    } else if (t === 'select') {
      if (!optionList(f.options).some((o) => o.value === String(raw))) errors[`set_${f.key}`] = 'Érvénytelen érték.';
      else out[f.key] = String(raw);
    } else {
      const v = String(raw).trim();
      if (v.length > 2000) errors[`set_${f.key}`] = 'Legfeljebb 2000 karakter lehet.';
      else out[f.key] = v;
    }
  }
  return { settings: out, errors };
}

// Credentials merged with the stored ones: empty keeps what is stored. Errors keyed "cred_<key>".
export function mergeCredentials(fields, incoming, stored = {}) {
  const out = {};
  const errors = {};
  const src = incoming && typeof incoming === 'object' ? incoming : {};
  for (const f of fieldsOf(fields)) {
    const v = src[f.key];
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      const s = String(v).trim();
      if (s.length > 4000) errors[`cred_${f.key}`] = 'Túl hosszú érték.';
      else out[f.key] = s;
    } else if (v !== null && stored[f.key] != null && String(stored[f.key]) !== '') out[f.key] = stored[f.key];
    if (f.required && !out[f.key] && !errors[`cred_${f.key}`]) errors[`cred_${f.key}`] = 'Kötelező mező.';
  }
  return { credentials: out, errors };
}
