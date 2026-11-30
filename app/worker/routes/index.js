// Registers every /api route. Each module file exports register(router).

import * as core from './core.js';
import * as users from './users.js';
import * as masterdata from './masterdata.js';
import * as admin from './admin.js';
import * as receiving from './receiving.js';

const MODULES = [core, users, masterdata, admin, receiving];

export function registerAll(router) {
  for (const m of MODULES) m.register(router);
  return router;
}
