// Fully Logistics WMS (docs/specifikacio.md).
//
//   /api/*      the app's API, authenticated with the session cookie
//   anything else: the single page app from dist/ (static assets binding)
//
// Every /api handler gets a ctx object:
//   ctx.req, ctx.env (DB, FILES, ASSETS, secrets), ctx.url, ctx.query (URLSearchParams),
//   ctx.params (route parameters), ctx.user (session user or null), ctx.device (the client's device
//   name from the x-device header, for the scan log), ctx.body() (parsed JSON body, cached),
//   ctx.waitUntil(promise)
// A route lists the roles that may call it ({ roles: [...] }, lib/perm.js); without it, staff only.
// On top of that the user's role needs the route's right (lib/perm.js ROUTE_PERMS, the Jogosultság mátrix).

import { Router } from './lib/router.js';
import { HttpError, errorResponse, forbidden, json, notFound, readJson, unauthorized } from './lib/http.js';
import { loadSession } from './lib/auth.js';
import { STAFF, indexRoutes, need, needRight } from './lib/perm.js';
import { registerAll } from './routes/index.js';
import { scheduled } from './cron.js';

const app = registerAll(new Router());
const unmapped = indexRoutes(app.routes);
if (unmapped.length) console.warn(`Routes without a right in lib/perm.js ROUTE_PERMS: ${unmapped.join(', ')}`);

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function makeCtx(req, env, exec, url) {
  let bodyPromise;
  return {
    req,
    env,
    url,
    query: url.searchParams,
    params: {},
    user: null,
    device: (req.headers.get('x-device') || '').slice(0, 80),
    waitUntil: (p) => exec.waitUntil(p),
    body: () => (bodyPromise ||= readJson(req)),
  };
}

async function run(router, ctx, method, path) {
  const hit = router.match(method, path);
  if (!hit) throw notFound('Ismeretlen API végpont.');
  if (hit.allowed) throw new HttpError(405, 'Ez a metódus itt nem használható.', 'method_not_allowed');
  ctx.params = hit.params;
  const { opts, handler } = hit.route;
  if (!opts.public) {
    need(ctx, opts.roles || STAFF);
    needRight(ctx, hit.route.perm);
  }
  const out = await handler(ctx);
  return out instanceof Response ? out : json(out ?? { ok: true });
}

async function handleApi(req, env, exec, url) {
  const ctx = makeCtx(req, env, exec, url);
  const method = req.method;
  try {
    // CSRF: state-changing requests must come from our own pages. Cross-site forms cannot set
    // custom headers, and the session cookie is SameSite=Strict on top of this.
    if (!SAFE_METHODS.has(method)) {
      const origin = req.headers.get('origin');
      if (req.headers.get('x-requested-with') !== 'fl-app' || (origin && origin !== url.origin)) {
        throw forbidden('A kérés nem az alkalmazásból érkezett.');
      }
    }

    const hit = app.match(method, url.pathname);
    if (!(hit && hit.route && hit.route.opts.public)) {
      ctx.user = await loadSession(env, req);
      if (!ctx.user) throw unauthorized();
      // A user who must change the password (a temporary one, or older than 30 days) can only do
      // that (and read who they are).
      if ((ctx.user.must_change_password || ctx.user.password_expired) && !['/api/me', '/api/me/password', '/api/auth/logout', '/api/meta'].includes(url.pathname)) {
        throw new HttpError(403, 'Először változtasd meg a jelszavad.', 'password_change_required');
      }
    }
    return await run(app, ctx, method, url.pathname);
  } catch (err) {
    return errorResponse(err);
  }
}

export default {
  async fetch(req, env, exec) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) return handleApi(req, env, exec, url);
    return env.ASSETS.fetch(req);
  },
  scheduled(event, env, exec) {
    exec.waitUntil(scheduled(event, env));
  },
};
