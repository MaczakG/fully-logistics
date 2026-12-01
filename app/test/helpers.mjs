// Test harness: starts the app on a free port with its own empty database and file store, applies
// the migrations, and gives tests an HTTP client that keeps the session cookie and sends the CSRF
// header like the browser app does. FL_RUNTIME picks the runtime:
//   node (default)  server/index.mjs, the runtime of the AWS server (SQLite file, files in a folder)
//   workers         `wrangler dev`, the Cloudflare Workers runtime (local D1 and R2)
//
//   const srv = await startServer();
//   const admin = await srv.admin();             // first-run setup, signed in as administrator
//   const r = await admin.get('/api/me');
//   await srv.stop();

import { spawn, execFileSync } from 'node:child_process';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..');
const WRANGLER = join(APP, 'node_modules', '.bin', 'wrangler');
export const SETUP_TOKEN = 'test-setup-token';
export const ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
export const ADMIN = { name: 'Teszt Admin', email: 'admin@example.com', password: 'jelszo-12345' };

const freePort = () => new Promise((resolve) => {
  const s = createServer();
  s.listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

export class Client {
  constructor(base) { this.base = base; this.cookie = ''; }
  async request(method, path, body, { headers = {}, raw = false } = {}) {
    const h = { accept: 'application/json', 'x-requested-with': 'fl-app', ...headers };
    if (this.cookie) h.cookie = this.cookie;
    let payload;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(this.base + path, { method, headers: h, body: payload, redirect: 'manual' });
    const set = res.headers.get('set-cookie');
    if (set) {
      const m = set.match(/fl_app_session=([^;]*)/);
      if (m) this.cookie = m[1] ? `fl_app_session=${m[1]}` : '';
    }
    if (raw) return res;
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : await res.text();
    return { status: res.status, data, headers: res.headers };
  }
  get(p, o) { return this.request('GET', p, undefined, o); }
  post(p, b, o) { return this.request('POST', p, b ?? {}, o); }
  put(p, b, o) { return this.request('PUT', p, b ?? {}, o); }
  patch(p, b, o) { return this.request('PATCH', p, b ?? {}, o); }
  del(p, o) { return this.request('DELETE', p, undefined, o); }
  async login(email, password) {
    const r = await this.post('/api/auth/login', { email, password });
    if (r.status !== 200) throw new Error(`login failed: ${JSON.stringify(r.data)}`);
    return r;
  }
}

export const RUNTIME = process.env.FL_RUNTIME === 'workers' ? 'workers' : 'node';

function spawnNode(port, state) {
  return spawn(process.execPath, ['--no-warnings', 'server/index.mjs'], {
    cwd: APP,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', DB_PATH: join(state, 'db.sqlite'), FILES_DRIVER: 'disk', FILES_DIR: join(state, 'files'),
      MIGRATE_ON_START: '1', CRON: '0', BACKUP: '0', WORKER: 'test/test-worker.js', SETUP_TOKEN, ENCRYPTION_KEY,
    },
  });
}

function spawnWrangler(port, inspector, state) {
  execFileSync(WRANGLER, ['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', state], { cwd: APP, stdio: 'ignore', env: { ...process.env, CI: '1' } });
  return spawn(WRANGLER, ['dev', 'test/test-worker.js', '--port', String(port), '--inspector-port', String(inspector), '--ip', '127.0.0.1', '--persist-to', state,
    '--var', `SETUP_TOKEN:${SETUP_TOKEN}`, '--var', `ENCRYPTION_KEY:${ENCRYPTION_KEY}`, '--show-interactive-dev-session=false'],
    { cwd: APP, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1' } });
}

export async function startServer() {
  const port = await freePort();
  mkdirSync(join(APP, '.wrangler'), { recursive: true });
  const state = mkdtempSync(join(APP, '.wrangler', 'test-'));
  // npm test builds once up front; a single test file run builds only if there is no build yet.
  if (!existsSync(join(APP, 'dist', 'index.html'))) execFileSync('node', ['build.mjs'], { cwd: APP, stdio: 'ignore' });
  const proc = RUNTIME === 'workers' ? spawnWrangler(port, await freePort(), state) : spawnNode(port, state);
  let log = '';
  proc.stdout.on('data', (d) => { log += d; });
  proc.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) break;
    } catch { /* not up yet */ }
    if (proc.exitCode != null) throw new Error(`${RUNTIME} server exited:\n${log}`);
    await new Promise((r) => setTimeout(r, 250));
    if (i === 119) throw new Error(`${RUNTIME} server did not start:\n${log}`);
  }
  const srv = {
    base,
    log: () => log,
    client: () => new Client(base),
    // First-run setup; returns a client signed in as the administrator.
    async admin() {
      const c = new Client(base);
      const r = await c.post('/api/setup', { token: SETUP_TOKEN, ...ADMIN });
      if (r.status !== 200) {
        await c.login(ADMIN.email, ADMIN.password);
      }
      return c;
    },
    // Creates a user with the given role key (admin, shift_lead, operator, client) and returns a
    // signed-in client. extra: { client_id, free_transfer }
    async userWithRole(roleKey, email = `${roleKey}-${Date.now()}@example.com`, password = 'jelszo-12345', extra = {}) {
      await srv.sql(`INSERT INTO users (email, name, role_id, client_id, free_transfer, password_hash) VALUES ('${email}', 'Teszt ${roleKey}',
        (SELECT id FROM roles WHERE key = '${roleKey}'), ${extra.client_id || 'NULL'}, ${extra.free_transfer ? 1 : 0}, '${passwordHash(password)}')`);
      const c = new Client(base);
      await c.login(email, password);
      return c;
    },
    // Shared fixture data every module can rely on (ids are fixed, see FIXTURE below).
    async seedBasics() {
      await srv.sql(FIXTURE_SQL);
      return FIXTURE;
    },
    // Runs SQL against the local database (for test fixtures).
    // Raw SQL for fixtures, run inside the dev server (test/test-worker.js).
    async sql(sql) {
      const r = await fetch(`${base}/api/__test/sql`, { method: 'POST', body: JSON.stringify({ sql }) });
      const data = await r.json();
      if (!data.ok) throw new Error(`sql failed: ${data.error}`);
      return data;
    },
    // SELECT helper: rows as objects.
    async query(sql, ...args) {
      const r = await fetch(`${base}/api/__test/query`, { method: 'POST', body: JSON.stringify({ sql, args }) });
      return (await r.json()).results;
    },
    // Calls a library function inside the Worker: srv.call('stock.addStock', [{ ... }], { as: userId })
    async call(fn, args = [], { as = null } = {}) {
      const r = await fetch(`${base}/api/__test/call`, { method: 'POST', body: JSON.stringify({ fn, args, as }) });
      return r.json();
    },
    async stop() {
      proc.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 300));
      if (proc.exitCode == null) proc.kill('SIGKILL');
      rmSync(state, { recursive: true, force: true });
    },
  };
  return srv;
}

// Same format as worker/lib/auth.js hashPassword().
export function passwordHash(password) {
  const salt = randomBytes(16);
  const hash = pbkdf2Sync(password, salt, 100000, 32, 'sha256');
  return `pbkdf2-sha256$100000$${salt.toString('base64')}$${hash.toString('base64')}`;
}

// Fixture: two clients (KUTYA with lot and expiry), locations of every kind, six articles with codes
// (one without a code, on its own pick face), packaging, a little stock.
export const FIXTURE = {
  clients: { kutya: 101, konyha: 102 },
  products: { tap: 1001, alom: 1002, csont: 1003, robot: 1101, mixer: 1102, kotes: 1103 },
  locations: { putaway: 1, quarantine: 2, quarantine2: 3, packing: 4, gls: 5, foxpost: 6, karton: 7, pallet: 10, shelf: 20, pickface: 30 },
};
export const FIXTURE_SQL = `
INSERT INTO clients (id, code, name, email, track_lot, track_expiry) VALUES
 (101, 'KUTYA', 'Kutyabarát Webshop Kft.', 'raktar@kutyabarat.example', 1, 1),
 (102, 'KONYHA', 'Konyhagép Zrt.', 'logisztika@konyhagep.example', 0, 0);
INSERT INTO locations (id, code, zone, kind, carrier, seq) VALUES
 (1, 'BETAROLAS', 'R', 'putaway', '', 0), (2, 'Q-01', 'Q', 'quarantine', '', 0), (3, 'Q-02', 'Q', 'quarantine', '', 0),
 (4, 'CSOMAGOLO-1', 'C', 'packing', '', 0), (5, 'KIADO-GLS', 'K', 'dispatch', 'gls', 0), (6, 'KIADO-FOXPOST', 'K', 'dispatch', 'foxpost', 0),
 (7, 'ANYAG-01', 'C', 'packaging', '', 0),
 (10, 'P-01-01', 'P', 'pallet', '', 10), (11, 'P-01-02', 'P', 'pallet', '', 11), (12, 'P-02-01', 'P', 'pallet', '', 12),
 (20, 'B-01-01', 'B', 'shelf', '', 20), (21, 'B-01-02', 'B', 'shelf', '', 21),
 (30, 'A-01-01', 'A', 'pickface', '', 30), (31, 'A-01-02', 'A', 'pickface', '', 31), (32, 'A-01-03', 'A', 'pickface', '', 32), (33, 'A-01-04', 'A', 'pickface', '', 33),
 (40, 'T-001', 'T', 'tote', '', 0), (41, 'T-002', 'T', 'tote', '', 0), (42, 'T-003', 'T', 'tote', '', 0);
INSERT INTO products (id, client_id, sku, name, storage_mode, weight_g, pallet_qty, box_qty, pickface_min, pickface_refill) VALUES
 (1001, 101, 'KB-1001', 'Prémium kutyatáp 12 kg', 'pallet', 12100, 48, NULL, 4, 12),
 (1002, 101, 'KB-1002', 'Macskaalom 10 l', 'box', 6000, 60, 6, 5, 20),
 (1003, 101, 'KB-1003', 'Rágócsont, 3 db', 'piece', NULL, NULL, NULL, 20, 100),
 (1101, 102, 'KG-2001', 'Konyhai robotgép KR-500', 'box', 7500, 24, 4, 2, 6),
 (1102, 102, 'KG-2002', 'Botmixer BM-200', 'piece', 1200, NULL, NULL, 5, 30),
 (1103, 102, 'KG-2003', 'Kézzel kötött edényfogó', 'piece', 80, NULL, NULL, NULL, NULL);
INSERT INTO barcodes (client_id, product_id, code, type) VALUES
 (101, 1001, '5990000010015', 'EAN-13'), (101, 1002, '5990000010022', 'EAN-13'), (101, 1003, '5990000010039', 'EAN-13'),
 (102, 1101, '5990000020014', 'EAN-13'), (102, 1102, '5990000020021', 'EAN-13'), (102, 1102, '15990000020028', 'ITF-14');
UPDATE locations SET product_id = 1103 WHERE id = 33;
INSERT INTO packaging (id, kind, name, size, weight_g) VALUES (1, 'box', 'Doboz S', '20x15x10', 120), (2, 'box', 'Doboz M', '30x20x15', 220), (3, 'filler', 'Papír töltőanyag', '', 30);
INSERT INTO packaging_stock (location_id, packaging_id, qty) VALUES (7, 1, 500);
INSERT INTO stock (client_id, product_id, location_id, lot, expiry, received_on, status, qty) VALUES
 (101, 1001, 10, 'L2410', '2027-03-31', '2026-10-01', 'available', 40),
 (101, 1001, 30, 'L2409', '2027-01-31', '2026-09-01', 'available', 6),
 (101, 1003, 31, '', '', '2026-10-05', 'available', 120),
 (102, 1102, 32, '', '', '2026-10-07', 'available', 30),
 (102, 1103, 33, '', '', '2026-10-07', 'available', 15);
`;
