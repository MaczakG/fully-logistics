// Scheduled jobs (EventBridge on AWS Lambda, timers in server/index.mjs, crons in wrangler.jsonc):
//   "*/10 * * * *"  every 10 minutes: new webshop orders (MR1), waiting e-mails
//   "5 * * * *"     hourly: courier tracking of parcels and expected returns
// The jobs come with the steps that need them (docs/UJRAEPITES.md).

const JOBS = { '*/10 * * * *': [], '5 * * * *': [] };

export async function scheduled(event, env) {
  for (const [name, job] of JOBS[event.cron] || []) {
    try {
      await job(env);
    } catch (err) {
      console.error(`cron ${name} failed`, err && err.stack ? err.stack : err);
    }
  }
}

export const registerJob = (cron, name, job) => JOBS[cron].push([name, job]);
