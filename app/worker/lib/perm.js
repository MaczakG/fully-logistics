// Who may do what: four fixed roles (docs/UJRAEPITES.md) and one right per user.
//   admin       Adminisztrátor: everything, users and settings
//   shift_lead  Műszakvezető: the warehouse, Teendők, master data, new codes for an article (ÁT5)
//   operator    Raktáros: the handheld steps
//   client      Ügyfél: the client portal, only the user's own client
//   users.free_transfer: Szabad áttárolás (SZ1)
// A route says which roles may call it ({ roles: [...] }); without it, staff only.

import { forbidden } from './http.js';

export const ROLES = { admin: 'Adminisztrátor', shift_lead: 'Műszakvezető', operator: 'Raktáros', client: 'Ügyfél' };
export const STAFF = ['admin', 'shift_lead', 'operator'];
export const LEADS = ['admin', 'shift_lead'];
export const ADMIN = ['admin'];
export const EVERYONE = ['admin', 'shift_lead', 'operator', 'client'];

export const allowed = (user, roles) => !!user && roles.includes(user.role_key);

export function need(ctx, roles) {
  if (!allowed(ctx.user, roles)) throw forbidden('Ehhez nincs jogosultságod.');
}

// The client a portal user is limited to; null for staff (all clients).
export const clientScope = (ctx) => (ctx.user && ctx.user.role_key === 'client' ? ctx.user.client_id : null);
