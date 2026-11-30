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

const MODULES = [core, users, masterdata, admin, receiving, putaway, orders, picking, packing, couriers];

export function registerAll(router) {
  for (const m of MODULES) m.register(router);
  return router;
}
