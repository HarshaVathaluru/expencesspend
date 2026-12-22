const db = require('./db');
const { getDatePartsInTz } = require('./money');
const { deliverDailyReportForUser, deliverPeriodEndDigestForUser, processDueBudgetAlerts, processDueBillReminders } = require('./brevo');
const logger = require('./logger');

let timerHandle = null;
let running = false;

function daysBetweenYmd(startYmd, endYmd) {
  const [y1, m1, d1] = String(startYmd).split('-').map(Number);
  const [y2, m2, d2] = String(endYmd).split('-').map(Number);
  const t1 = Date.UTC(y1, (m1 || 1) - 1, d1 || 1);
  const t2 = Date.UTC(y2, (m2 || 1) - 1, d2 || 1);
  return Math.floor((t2 - t1) / 86400000);
}

async function tickDailyScheduler() {
  if (running) return;
  running = true;
  try {
    const enabledUsers = await db.query(
      `SELECT us.user_id, us.timezone, us.daily_email_time, us.email_verified
       FROM user_settings us
       JOIN users u ON u.id = us.user_id
       WHERE us.daily_email_enabled = 1 AND us.email_verified = 1 AND u.deleted_at IS NULL`
    );

    const now = new Date();
    await processDueBudgetAlerts(now);
    await processDueBillReminders(now);
    for (const row of enabledUsers) {
      const tz = row.timezone || 'Asia/Kolkata';
      const targetTime = row.daily_email_time || '23:00';
      const parts = getDatePartsInTz(now, tz);

      // 1. Weekly Sunday night digest at or after configured HH:MM (default 23:00)
      const isSunday = parts.dayOfWeek === 0;
      if (isSunday && parts.hhmm >= targetTime) {
        const key = `${row.user_id}:${parts.localDate}:weekly_sunday_summary`;
        const alreadyAttempted = await db.get(
          `SELECT id, status FROM daily_reports WHERE idempotency_key = ?`,
          [key]
        );
        if (!alreadyAttempted) {
          logger.info('Scheduler triggering Sunday night expenses digest', { userId: row.user_id, localDate: parts.localDate, tz });
          await deliverDailyReportForUser({
            userId: row.user_id,
            localDate: parts.localDate,
            reportType: 'weekly_summary',
            force: false
          });
        }
      }

      // 2. End-of-period / Monthly summary email (sends on configured Budget End Date OR last day of calendar month)
      if (parts.hhmm >= targetTime) {
        let budget = await db.get(`SELECT period_start, period_end FROM budgets WHERE user_id = ? AND month_key = ?`, [row.user_id, parts.monthKey]);
        if (!budget) {
          budget = await db.get(`SELECT period_start, period_end FROM budgets WHERE user_id = ? AND month_key = 'default'`, [row.user_id]);
        }
        // Also check if any budget row explicitly ends today
        const endingToday = await db.get(
          `SELECT period_start, period_end FROM budgets WHERE user_id = ? AND period_end = ? LIMIT 1`,
          [row.user_id, parts.localDate]
        );
        const [yr, mo] = parts.monthKey.split('-').map(Number);
        const lastDayStr = `${parts.monthKey}-${String(new Date(yr, mo, 0).getDate()).padStart(2, '0')}`;

        const useCustom = Boolean(endingToday?.period_start && endingToday?.period_end)
          || Boolean(budget?.period_start && budget?.period_end && budget.period_end === parts.localDate);
        if (useCustom) {
          const src = endingToday || budget;
          await deliverPeriodEndDigestForUser({
            userId: row.user_id,
            startDate: src.period_start,
            endDate: src.period_end,
            isCustomPeriod: true,
            force: false
          });
        } else if (!(budget?.period_start && budget?.period_end) && parts.localDate === lastDayStr) {
          await deliverPeriodEndDigestForUser({
            userId: row.user_id,
            startDate: `${parts.monthKey}-01`,
            endDate: lastDayStr,
            isCustomPeriod: false,
            force: false
          });
        }
      }
    }
  } catch (err) {
    logger.error('Scheduler tick failed', { error: err.message });
  } finally {
    running = false;
  }
}

function startScheduler() {
  if (timerHandle) return;
  // Check every 60 seconds; safe & lightweight in single-node server.js
  timerHandle = setInterval(() => {
    tickDailyScheduler().catch((e) => logger.error('Unhandled scheduler error', { error: e.message }));
  }, 60 * 1000);
  if (timerHandle.unref) timerHandle.unref();
  logger.info('Daily email scheduler started', { intervalSeconds: 60 });
}

function stopScheduler() {
  if (timerHandle) {
    clearInterval(timerHandle);
    timerHandle = null;
  }
}

module.exports = {
  startScheduler,
  stopScheduler,
  tickDailyScheduler
};
