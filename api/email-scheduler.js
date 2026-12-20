const { handleSchedule } = require('@vercel/schedules');
const db = require('../lib/db');
const { tickDailyScheduler } = require('../lib/scheduler');
const logger = require('../lib/logger');

let dbReadyPromise = null;

async function ensureDbReady() {
  if (!dbReadyPromise) {
    dbReadyPromise = db.initDatabase().catch((err) => {
      dbReadyPromise = null;
      throw err;
    });
  }
  return dbReadyPromise;
}

exports.POST = handleSchedule(async (metadata) => {
  logger.info('Vercel Schedule invoked email scheduler', {
    name: metadata.name,
    executionId: metadata.executionId,
    scheduledAt: metadata.scheduledAt ? metadata.scheduledAt.toISOString() : undefined
  });
  await ensureDbReady();
  await tickDailyScheduler();
});
