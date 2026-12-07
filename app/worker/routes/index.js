// Registers every /api route. Each module file exports register(router).

import * as core from './core.js';
import * as users from './users.js';
import * as masterdata from './masterdata.js';
import * as admin from './admin.js';
import * as receiving from './receiving.js';
import * as putaway from './putaway.js';
import * as orders from './orders.js';
import * as picking from './picking.js';
import * as packing from './packing.js';
import * as couriers from './couriers.js';
import * as returns from './returns.js';
import * as transfers from './transfers.js';
import * as history from './history.js';
import * as notifications from './notifications.js';
import * as billing from './billing.js';
import * as drafts from './drafts.js';
import * as portal from './portal.js';
import * as requests from './requests.js';
import * as roles from './roles.js';

const MODULES = [core, users, masterdata, admin, receiving, putaway, orders, picking, packing, couriers, returns, transfers, history, notifications, billing, drafts, portal, requests, roles];

export function registerAll(router) {
  for (const m of MODULES) m.register(router);
  return router;
}
