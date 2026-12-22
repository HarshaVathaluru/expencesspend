const db = require('./db');
const { newId } = require('./crypto');
const { formatINR, getDatePartsInTz, shiftDate } = require('./money');
const { getAnalyticsSummary } = require('./transactions');
const { generateInsights } = require('./insights');
const logger = require('./logger');

function isBrevoConfigured() {
  const key = (process.env.BREVO_API_KEY || '').trim();
  const sender = (process.env.BREVO_SENDER_EMAIL || '').trim();
  return Boolean(key && key !== 'YOUR_BREVO_API_KEY' && sender && sender !== 'verified-sender@example.com');
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function buildDailySummaryData(userId, localDate, timezone = 'Asia/Kolkata', windowDays = 7, { startDateOverride = null, endDateOverride = null, periodLabel = null } = {}) {
  const settings = await db.get(`SELECT * FROM user_settings WHERE user_id = ?`, [userId]);
  const user = await db.get(`SELECT id, name, email FROM users WHERE id = ?`, [userId]);
  const locale = settings?.locale || 'en-IN';
  const currency = settings?.currency || 'INR';
  const endDate = endDateOverride || localDate;
  const startDate = startDateOverride || shiftDate(endDate, -(Math.max(1, Number(windowDays) || 7) - 1));
  const [sy, sm, sd] = String(startDate).split('-').map(Number);
  const [ey, em, ed] = String(endDate).split('-').map(Number);
  const days = Math.max(1, Math.round((Date.UTC(ey, (em || 1) - 1, ed || 1) - Date.UTC(sy, (sm || 1) - 1, sd || 1)) / 86400000) + 1);
  const monthKey = endDate.slice(0, 7);

  const dayTxs = await db.query(
    `SELECT t.id, t.amount_paise, t.type, t.merchant, t.payment_method, t.local_date, t.reconciliation_status,
            c.name AS category_name, c.slug AS category_slug
     FROM transactions t
     LEFT JOIN categories c ON t.category_id = c.id
     WHERE t.user_id = ? AND t.local_date >= ? AND t.local_date <= ?`,
    [userId, startDate, endDate]
  );

  let spentPaise = 0;
  let refundPaise = 0;
  let incomePaise = 0;
  const catMap = new Map();
  const merchMap = new Map();
  let largestExpense = null;
  let uncategorizedOrReview = 0;

  for (const t of dayTxs) {
    if (t.reconciliation_status === 'needs_review' || t.reconciliation_status === 'possible_duplicate' || t.category_slug === 'uncategorized') {
      uncategorizedOrReview++;
    }
    if (t.type === 'transfer') continue;
    const amt = Number(t.amount_paise) || 0;
    if (t.type === 'income') {
      incomePaise += amt;
      continue;
    }
    if (t.type === 'refund') {
      refundPaise += amt;
      continue;
    }
    spentPaise += amt;
    const catName = t.category_name || 'Uncategorized';
    catMap.set(catName, (catMap.get(catName) || 0) + amt);
    merchMap.set(t.merchant, (merchMap.get(t.merchant) || 0) + amt);
    if (!largestExpense || amt > largestExpense.amountPaise) {
      largestExpense = { merchant: t.merchant, amountPaise: amt, paymentMethod: t.payment_method };
    }
  }

  const netSpentTodayPaise = Math.max(0, spentPaise - refundPaise);
  const netFlowPaise = incomePaise - netSpentTodayPaise;
  const categoryTotals = Array.from(catMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([name, totalPaise]) => ({ name, totalPaise }));
  const topMerchants = Array.from(merchMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([merchant, totalPaise]) => ({ merchant, totalPaise }));

  const monthSummary = await getAnalyticsSummary(userId, { monthKey, timezone });
  const insightsResp = await generateInsights(userId, { monthKey, timezone });

  const monthTopCategories = Array.isArray(monthSummary.categories)
    ? monthSummary.categories.slice(0, 4).map((c) => ({
        name: c.categoryName || c.name || 'Uncategorized',
        totalPaise: Number(c.totalPaise || 0)
      }))
    : [];

  const appUrl = (process.env.APP_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
  const summary = {
    userName: user?.name || 'PaisaPilot User',
    windowDays: days,
    startDate,
    endDate: localDate,
    localDate,
    timezone,
    transactionCount: dayTxs.length,
    netSpentTodayPaise,
    netSpentWindowPaise: netSpentTodayPaise,
    incomePaise,
    netFlowPaise,
    categoryTotals,
    monthTopCategories,
    topMerchants,
    largestExpense,
    monthBudgetPaise: monthSummary.overallBudgetPaise,
    monthSpentPaise: monthSummary.budgetPeriodSpentPaise ?? monthSummary.monthNetSpentPaise ?? monthSummary.netSpentPaise,
    budgetUsedPercent: monthSummary.budgetUsedPercent,
    periodLabel: periodLabel || (days === 7 ? 'Weekly Summary' : `${days}-Day Summary`),
    isPeriodEnd: Boolean(periodLabel),
    uncategorizedOrReview,
    unusualInsights: insightsResp.insights.filter((i) => i.id.startsWith('unusual_') || i.kind === 'warning').slice(0, 3),
    appUrl
  };

  const html = renderDailyEmailHtml(summary, locale, currency);
  const titlePrefix = periodLabel ? `PaisaPilot ${periodLabel}` : (days === 7 ? 'PaisaPilot Weekly Expenses' : `PaisaPilot ${days}-Day Expenses`);
  const subject = dayTxs.length === 0
    ? `${titlePrefix} (${startDate} to ${endDate}): No expenses recorded`
    : `${titlePrefix} (${startDate} to ${endDate}): ${formatINR(netSpentTodayPaise, locale, currency)} spent`;

  return { summary, html, subject };
}

function renderEmailStyles() {
  return `<style>
    .pp-num { font-variant-numeric: tabular-nums; }
    @media only screen and (max-width: 520px) {
      .pp-body-pad { padding: 12px !important; }
      .pp-inner-pad { padding: 20px !important; }
      .pp-stack { display: block !important; width: 100% !important; box-sizing: border-box !important; border-right: none !important; border-bottom: 1px solid #E5E7EB !important; }
      .pp-stack-last { display: block !important; width: 100% !important; box-sizing: border-box !important; }
    }
  </style>`;
}

function renderDailyEmailHtml(s, locale = 'en-IN', currency = 'INR') {
  const fmt = (p) => formatINR(p, locale, currency);
  const hasTx = s.transactionCount > 0;
  const days = s.windowDays || 7;
  const daysLabel = s.periodLabel || (days === 7 ? 'Weekly Summary' : `${days}-Day Summary`);
  const dailyAvgPaise = Math.round((Number(s.netSpentTodayPaise) || 0) / Math.max(1, days));
  const monthBudget = Number(s.monthBudgetPaise) || 0;
  const monthSpent = Number(s.monthSpentPaise) || 0;
  const remainingBudgetPaise = monthBudget > 0 ? monthBudget - monthSpent : 0;
  const budgetPct = monthBudget > 0 ? Math.min(100, Math.max(0, Math.round(Number(s.budgetUsedPercent) || 0))) : 0;
  const budgetBarColor = budgetPct >= 100 ? '#DC2626' : budgetPct >= 75 ? '#D97706' : '#0F766E';
  const avgPerEntryPaise = s.transactionCount > 0 ? Math.round((Number(s.netSpentTodayPaise) || 0) / s.transactionCount) : 0;
  const topCats = s.categoryTotals.length ? s.categoryTotals.slice(0, 6) : (Array.isArray(s.monthTopCategories) ? s.monthTopCategories.slice(0, 4) : []);
  const topCatsTitle = s.categoryTotals.length ? 'Spending by category' : 'Top categories this month';
  const topCatsTotal = Math.max(1, topCats.reduce((acc, c) => acc + (Number(c.totalPaise) || 0), 0));

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  ${renderEmailStyles()}
</head>
<body class="pp-body-pad" style="margin:0;padding:28px 16px;background:#F3F4F6;color:#111827;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;margin:0 auto;background:#FFFFFF;border:1px solid #E5E7EB;border-radius:12px;overflow:hidden;">
    <tr>
      <td style="padding:18px 28px;border-bottom:1px solid #E5E7EB;background:#FFFFFF;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
          <tr>
            <td style="vertical-align:middle;">
              <table role="presentation" cellspacing="0" cellpadding="0">
                <tr>
                  <td style="width:28px;height:28px;border-radius:7px;background:#0F766E;text-align:center;vertical-align:middle;font-size:15px;font-weight:700;color:#FFFFFF;">&#8377;</td>
                  <td style="padding-left:10px;font-size:15px;font-weight:600;color:#111827;letter-spacing:-0.01em;">PaisaPilot</td>
                </tr>
              </table>
            </td>
            <td style="text-align:right;vertical-align:middle;font-size:12px;font-weight:500;color:#6B7280;">${escapeHtml(daysLabel)}</td>
          </tr>
        </table>
      </td>
    </tr>

    <tr>
      <td class="pp-inner-pad" style="padding:28px;">
        <h1 class="pp-num" style="margin:0 0 6px;font-size:22px;font-weight:600;color:#111827;letter-spacing:-0.02em;">${hasTx ? escapeHtml(fmt(s.netSpentTodayPaise)) + ' spent' : 'No expenses recorded'}</h1>
        <p style="margin:0 0 22px;font-size:13px;color:#6B7280;line-height:1.55;">
          Hi ${escapeHtml(s.userName)} &mdash; summary for <strong style="color:#374151;">${escapeHtml(s.startDate)}</strong> to <strong style="color:#374151;">${escapeHtml(s.endDate)}</strong> (${escapeHtml(s.timezone)}).
        </p>

        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-bottom:20px;border:1px solid #E5E7EB;border-radius:10px;background:#F9FAFB;border-collapse:separate;">
          <tr>
            <td class="pp-stack" style="width:33.33%;padding:14px 16px;border-right:1px solid #E5E7EB;vertical-align:top;">
              <div style="font-size:11px;color:#6B7280;font-weight:500;">Spent (${days}d)</div>
              <div class="pp-num" style="font-size:16px;font-weight:600;color:#111827;margin-top:4px;">${escapeHtml(fmt(s.netSpentTodayPaise))}</div>
            </td>
            <td class="pp-stack" style="width:33.33%;padding:14px 16px;border-right:1px solid #E5E7EB;vertical-align:top;">
              <div style="font-size:11px;color:#6B7280;font-weight:500;">Income</div>
              <div class="pp-num" style="font-size:16px;font-weight:600;color:#059669;margin-top:4px;">${escapeHtml(fmt(s.incomePaise))}</div>
            </td>
            <td class="pp-stack-last" style="width:33.33%;padding:14px 16px;vertical-align:top;">
              <div style="font-size:11px;color:#6B7280;font-weight:500;">Daily average</div>
              <div class="pp-num" style="font-size:16px;font-weight:600;color:#111827;margin-top:4px;">${escapeHtml(fmt(dailyAvgPaise))}</div>
            </td>
          </tr>
        </table>

        ${hasTx ? `
          <p style="margin:0 0 20px;font-size:12px;color:#4B5563;line-height:1.5;">
            <strong style="color:#111827;">${s.transactionCount}</strong> entry(s) &middot; Avg <strong class="pp-num" style="color:#111827;">${escapeHtml(fmt(avgPerEntryPaise))}</strong>/entry${s.largestExpense ? ` &middot; Largest: <strong style="color:#111827;">${escapeHtml(s.largestExpense.merchant)}</strong> (<span class="pp-num">${escapeHtml(fmt(s.largestExpense.amountPaise))}</span>)` : ''}
          </p>
        ` : `
          <div style="padding:14px 16px;border:1px solid #E5E7EB;border-radius:10px;background:#FFFFFF;font-size:13px;color:#4B5563;line-height:1.55;margin-bottom:20px;">
            No transactions were recorded between ${escapeHtml(s.startDate)} and ${escapeHtml(s.endDate)}. Upload a payment screenshot or statement anytime from Import &amp; Scan.
          </div>
        `}

        <div style="padding:16px;border:1px solid #E5E7EB;border-radius:10px;background:#FFFFFF;margin-bottom:22px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-bottom:8px;">
            <tr>
              <td style="font-size:12px;font-weight:600;color:#111827;">Monthly budget status</td>
              <td class="pp-num" style="text-align:right;font-size:12px;font-weight:600;color:${budgetBarColor};">${monthBudget > 0 ? `${s.budgetUsedPercent}% used` : 'Not set'}</td>
            </tr>
          </table>
          ${monthBudget > 0 ? `
            <div style="height:6px;background:#F3F4F6;border-radius:999px;overflow:hidden;margin-bottom:8px;">
              <div style="height:6px;width:${budgetPct}%;background:${budgetBarColor};border-radius:999px;"></div>
            </div>
            <div class="pp-num" style="font-size:12px;color:#6B7280;">
              ${escapeHtml(fmt(monthSpent))} of ${escapeHtml(fmt(monthBudget))} &middot; <strong style="color:${remainingBudgetPaise < 0 ? '#DC2626' : '#111827'};">${remainingBudgetPaise < 0 ? escapeHtml(fmt(Math.abs(remainingBudgetPaise))) + ' over' : escapeHtml(fmt(remainingBudgetPaise)) + ' left'}</strong>
            </div>
          ` : `<div style="font-size:12px;color:#6B7280;">Set a monthly or daily budget in PaisaPilot to track limits and receive alerts.</div>`}
        </div>

        ${topCats.length ? `
          <div style="margin-bottom:22px;">
            <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.05em;color:#6B7280;margin-bottom:10px;">${topCatsTitle}</div>
            ${topCats.map((c) => {
              const pct = Math.max(4, Math.round(((Number(c.totalPaise) || 0) / topCatsTotal) * 100));
              return `
                <div style="margin-bottom:10px;">
                  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:13px;margin-bottom:4px;">
                    <tr>
                      <td style="color:#374151;">${escapeHtml(c.name)}</td>
                      <td class="pp-num" style="text-align:right;font-weight:600;color:#111827;">${escapeHtml(fmt(c.totalPaise))}</td>
                    </tr>
                  </table>
                  <div style="height:5px;background:#F3F4F6;border-radius:999px;overflow:hidden;">
                    <div style="height:5px;width:${pct}%;background:#0F766E;border-radius:999px;"></div>
                  </div>
                </div>`;
            }).join('')}
          </div>
        ` : ''}

        ${s.topMerchants.length ? `
          <div style="margin-bottom:22px;">
            <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.05em;color:#6B7280;margin-bottom:8px;">Top merchants</div>
            <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:13px;border-top:1px solid #E5E7EB;">
              ${s.topMerchants.map((m) => `
                <tr>
                  <td style="padding:9px 0;color:#374151;border-bottom:1px solid #F3F4F6;">${escapeHtml(m.merchant)}</td>
                  <td class="pp-num" style="padding:9px 0;text-align:right;font-weight:600;color:#111827;border-bottom:1px solid #F3F4F6;">${escapeHtml(fmt(m.totalPaise))}</td>
                </tr>
              `).join('')}
            </table>
          </div>
        ` : ''}

        ${s.unusualInsights.length ? `
          <div style="margin-bottom:22px;padding:12px 14px;background:#FFFBEB;border:1px solid #FDE68A;border-radius:8px;font-size:12px;color:#92400E;line-height:1.5;">
            <strong>Worth noting:</strong>
            <ul style="margin:6px 0 0;padding-left:18px;">
              ${s.unusualInsights.map((ins) => `<li>${escapeHtml(ins.title)}</li>`).join('')}
            </ul>
          </div>
        ` : ''}

        <div style="padding-top:4px;">
          <a href="${escapeHtml(s.appUrl)}/dashboard" style="display:inline-block;background:#0F766E;color:#FFFFFF;font-weight:600;text-decoration:none;padding:11px 22px;border-radius:8px;font-size:13px;">Open Dashboard</a>
        </div>
      </td>
    </tr>

    <tr>
      <td style="padding:14px 28px;border-top:1px solid #E5E7EB;background:#F9FAFB;font-size:11px;color:#6B7280;line-height:1.5;">
        ${s.isPeriodEnd ? 'Sent automatically on your budget period end date' : 'Sent every Sunday at 11:00 PM'} &middot; Needs review: <strong style="color:#374151;">${s.uncategorizedOrReview}</strong> &middot; Account numbers and raw references are omitted.
      </td>
    </tr>
  </table>
</body>
</html>`;
}

async function sendViaBrevo({ toEmail, toName, subject, htmlContent, idempotencyKey }) {
  if (!isBrevoConfigured()) {
    return {
      ok: false,
      transient: false,
      httpStatus: 0,
      error: 'Brevo is not configured on the server (set BREVO_API_KEY and verified BREVO_SENDER_EMAIL in .env).'
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'accept': 'application/json',
        'content-type': 'application/json',
        'api-key': process.env.BREVO_API_KEY.trim()
      },
      body: JSON.stringify({
        sender: {
          name: process.env.BREVO_SENDER_NAME || 'PaisaPilot',
          email: process.env.BREVO_SENDER_EMAIL.trim()
        },
        to: [{ email: toEmail, name: toName || toEmail }],
        subject,
        htmlContent,
        headers: {
          'X-Idempotency-Key': idempotencyKey
        }
      }),
      signal: controller.signal
    });
    const text = await resp.text();
    let parsed = {};
    try { parsed = JSON.parse(text); } catch { parsed = { raw: text.slice(0, 200) }; }

    if (resp.ok) {
      return { ok: true, httpStatus: resp.status, messageId: parsed.messageId || null, response: parsed };
    }
    const transient = resp.status >= 500 || resp.status === 429;
    return {
      ok: false,
      transient,
      httpStatus: resp.status,
      error: parsed.message || `Brevo API error (${resp.status})`,
      response: parsed
    };
  } catch (err) {
    return { ok: false, transient: true, httpStatus: 0, error: err.message };
  } finally {
    clearTimeout(timer);
  }
}

async function deliverDailyReportForUser({ userId, localDate = null, reportType = 'daily_summary', force = false }) {
  const settings = await db.get(`SELECT * FROM user_settings WHERE user_id = ?`, [userId]);
  const user = await db.get(`SELECT id, name, email FROM users WHERE id = ? AND deleted_at IS NULL`, [userId]);
  if (!user || !settings) throw new Error('User not found');

  const tz = settings.timezone || 'Asia/Kolkata';
  const targetDate = localDate || getDatePartsInTz(new Date(), tz).localDate;
  const recipient = settings.email_recipient || user.email;
  const idempotencyKey = `${userId}:${targetDate}:${reportType}`;

  if (!force && reportType === 'daily_summary') {
    const existingSent = await db.get(
      `SELECT id, status FROM daily_reports WHERE idempotency_key = ? AND status = 'sent'`,
      [idempotencyKey]
    );
    if (existingSent) {
      return { skipped: true, reason: 'Already sent for this local date', reportId: existingSent.id };
    }
  }

  const { summary, html, subject } = await buildDailySummaryData(userId, targetDate, tz);
  const now = new Date().toISOString();
  let reportId;

  const existingReport = await db.get(`SELECT id FROM daily_reports WHERE idempotency_key = ?`, [idempotencyKey]);
  if (existingReport) {
    reportId = existingReport.id;
    await db.run(
      `UPDATE daily_reports SET summary_json = ?, html_preview = ?, status = 'pending' WHERE id = ?`,
      [JSON.stringify(summary), html, reportId]
    );
  } else {
    reportId = newId('rep');
    await db.run(
      `INSERT INTO daily_reports (id, user_id, report_date, timezone, idempotency_key, summary_json, html_preview, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      [reportId, userId, targetDate, tz, idempotencyKey, JSON.stringify(summary), html, now]
    );
  }

  const logId = newId('eml');
  await db.run(
    `INSERT INTO email_delivery_logs (id, user_id, daily_report_id, recipient_email, report_type, idempotency_key, provider, status, retry_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'brevo', 'queued', 0, ?, ?)`,
    [logId, userId, reportId, recipient, reportType, idempotencyKey, now, now]
  );

  // Send with bounded exponential backoff retries for transient failures only
  let attempt = 0;
  let lastResult = null;
  const maxRetries = 3;

  while (attempt <= maxRetries) {
    lastResult = await sendViaBrevo({
      toEmail: recipient,
      toName: user.name,
      subject,
      htmlContent: html,
      idempotencyKey
    });
    if (lastResult.ok || !lastResult.transient || attempt === maxRetries) break;
    attempt++;
    await new Promise((r) => setTimeout(r, 300 * Math.pow(2, attempt)));
  }

  const doneAt = new Date().toISOString();
  if (lastResult.ok) {
    await db.run(`UPDATE daily_reports SET status = 'sent' WHERE id = ?`, [reportId]);
    await db.run(
      `UPDATE email_delivery_logs SET status = 'sent', provider_message_id = ?, http_status = ?, retry_count = ?, response_json = ?, updated_at = ? WHERE id = ?`,
      [lastResult.messageId, lastResult.httpStatus, attempt, JSON.stringify(lastResult.response || {}), doneAt, logId]
    );
    return { ok: true, reportId, logId, messageId: lastResult.messageId, recipient };
  }

  await db.run(`UPDATE daily_reports SET status = 'failed' WHERE id = ?`, [reportId]);
  await db.run(
    `UPDATE email_delivery_logs SET status = 'failed', http_status = ?, retry_count = ?, failure_reason = ?, response_json = ?, updated_at = ? WHERE id = ?`,
    [lastResult.httpStatus || 0, attempt, lastResult.error, JSON.stringify(lastResult.response || {}), doneAt, logId]
  );
  logger.warn('Brevo email delivery failed', { userId, reportType, httpStatus: lastResult.httpStatus, error: lastResult.error });
  return { ok: false, reportId, logId, error: lastResult.error, recipient };
}

async function dispatchImmediateEmail({ userId, recipient, recipientName, subject, html, reportType, idempotencyKey }) {
  const now = new Date().toISOString();
  const logId = newId('eml');
  await db.run(
    `INSERT INTO email_delivery_logs (id, user_id, daily_report_id, recipient_email, report_type, idempotency_key, provider, status, retry_count, created_at, updated_at)
     VALUES (?, ?, NULL, ?, ?, ?, 'brevo', 'queued', 0, ?, ?)`,
    [logId, userId, recipient, reportType, idempotencyKey, now, now]
  );

  const result = await sendViaBrevo({
    toEmail: recipient,
    toName: recipientName,
    subject,
    htmlContent: html,
    idempotencyKey
  });

  const doneAt = new Date().toISOString();
  if (result.ok) {
    await db.run(
      `UPDATE email_delivery_logs SET status = 'sent', provider_message_id = ?, http_status = ?, response_json = ?, updated_at = ? WHERE id = ?`,
      [result.messageId, result.httpStatus, JSON.stringify(result.response || {}), doneAt, logId]
    );
    return { ok: true, logId, messageId: result.messageId, recipient };
  }

  await db.run(
    `UPDATE email_delivery_logs SET status = 'failed', http_status = ?, failure_reason = ?, response_json = ?, updated_at = ? WHERE id = ?`,
    [result.httpStatus || 0, result.error, JSON.stringify(result.response || {}), doneAt, logId]
  );
  return { ok: false, logId, error: result.error, recipient };
}

function renderBudgetExceededHtml({ userName, scopeLabel, monthKey, spentPaise, limitPaise, overPaise, triggerMerchant, triggerAmountPaise, locale, currency, appUrl }) {
  const fmt = (p) => formatINR(p, locale, currency);
  const isDaily = String(scopeLabel || '').toLowerCase().includes('daily');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  ${renderEmailStyles()}
</head>
<body class="pp-body-pad" style="margin:0;padding:28px 16px;background:#F3F4F6;color:#111827;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#FFFFFF;border:1px solid #E5E7EB;border-radius:12px;overflow:hidden;">
    <tr>
      <td style="height:4px;background:#DC2626;"></td>
    </tr>
    <tr>
      <td style="padding:18px 28px;border-bottom:1px solid #E5E7EB;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
          <tr>
            <td style="vertical-align:middle;">
              <table role="presentation" cellspacing="0" cellpadding="0">
                <tr>
                  <td style="width:28px;height:28px;border-radius:7px;background:#111827;text-align:center;vertical-align:middle;font-size:15px;font-weight:700;color:#FFFFFF;">&#8377;</td>
                  <td style="padding-left:10px;font-size:15px;font-weight:600;color:#111827;">PaisaPilot</td>
                </tr>
              </table>
            </td>
            <td style="text-align:right;vertical-align:middle;">
              <span style="display:inline-block;padding:3px 10px;border-radius:999px;background:#FEF2F2;border:1px solid #FECACA;font-size:11px;font-weight:600;color:#B91C1C;">${isDaily ? 'Instant Budget Alert' : 'Budget Alert'}</span>
            </td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td class="pp-inner-pad" style="padding:28px;">
        <h1 style="margin:0 0 8px;font-size:20px;font-weight:600;color:#111827;letter-spacing:-0.02em;">${escapeHtml(scopeLabel)} exceeded</h1>
        <p style="margin:0 0 22px;font-size:13px;color:#4B5563;line-height:1.55;">
          Hi ${escapeHtml(userName)}, your spending for <strong style="color:#111827;">${escapeHtml(monthKey)}</strong> exceeded your limit by <strong class="pp-num" style="color:#B91C1C;">${escapeHtml(fmt(overPaise))}</strong>.
        </p>

        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-bottom:18px;border:1px solid #E5E7EB;border-radius:10px;background:#F9FAFB;border-collapse:separate;">
          <tr>
            <td class="pp-stack" style="width:33.33%;padding:14px 16px;border-right:1px solid #E5E7EB;vertical-align:top;">
              <div style="font-size:11px;color:#6B7280;font-weight:500;">Limit</div>
              <div class="pp-num" style="font-size:16px;font-weight:600;color:#111827;margin-top:4px;">${escapeHtml(fmt(limitPaise))}</div>
            </td>
            <td class="pp-stack" style="width:33.33%;padding:14px 16px;border-right:1px solid #E5E7EB;vertical-align:top;">
              <div style="font-size:11px;color:#6B7280;font-weight:500;">Spent</div>
              <div class="pp-num" style="font-size:16px;font-weight:600;color:#B91C1C;margin-top:4px;">${escapeHtml(fmt(spentPaise))}</div>
            </td>
            <td class="pp-stack-last" style="width:33.33%;padding:14px 16px;vertical-align:top;">
              <div style="font-size:11px;color:#6B7280;font-weight:500;">Over by</div>
              <div class="pp-num" style="font-size:16px;font-weight:600;color:#B91C1C;margin-top:4px;">+${escapeHtml(fmt(overPaise))}</div>
            </td>
          </tr>
        </table>

        <div style="height:6px;background:#F3F4F6;border-radius:999px;overflow:hidden;margin-bottom:16px;">
          <div style="height:6px;width:100%;background:#DC2626;border-radius:999px;"></div>
        </div>

        ${triggerMerchant ? `
          <div style="padding:12px 14px;border:1px solid #E5E7EB;border-radius:8px;font-size:12px;color:#374151;margin-bottom:22px;">
            Latest entry: <strong style="color:#111827;">${escapeHtml(triggerMerchant)}</strong> &middot; <span class="pp-num" style="font-weight:600;color:#B91C1C;">${escapeHtml(fmt(triggerAmountPaise))}</span>
          </div>
        ` : ''}

        <a href="${escapeHtml(appUrl)}/budgets" style="display:inline-block;background:#111827;color:#FFFFFF;font-weight:600;text-decoration:none;padding:11px 22px;border-radius:8px;font-size:13px;">Review Budgets</a>
      </td>
    </tr>
    <tr>
      <td style="padding:14px 28px;border-top:1px solid #E5E7EB;background:#F9FAFB;font-size:11px;color:#6B7280;">
        ${isDaily ? 'Sent immediately when your daily budget limit is exceeded.' : 'Sent after your monthly budget limit was exceeded.'}
      </td>
    </tr>
  </table>
</body>
</html>`;
}

const BUDGET_ALERT_DELAY_MS = 60 * 60 * 1000; // 1 hour after uploading/adding a bill

async function scheduleDelayedBudgetAlert({ userId, recipient, recipientName, subject, html, idempotencyKey, delayMs = BUDGET_ALERT_DELAY_MS }) {
  const now = new Date();
  const nowIso = now.toISOString();
  const sendAfter = new Date(now.getTime() + delayMs).toISOString();
  const logId = newId('eml');
  const payload = JSON.stringify({ sendAfter, subject, html, recipientName: recipientName || recipient });

  await db.run(
    `INSERT INTO email_delivery_logs (id, user_id, daily_report_id, recipient_email, report_type, idempotency_key, provider, status, retry_count, failure_reason, response_json, created_at, updated_at)
     VALUES (?, ?, NULL, ?, 'budget_exceeded', ?, 'brevo', 'queued', 0, ?, ?, ?, ?)`,
    [logId, userId, recipient, idempotencyKey, `Scheduled for ${sendAfter} (1 hr after upload)`, payload, nowIso, nowIso]
  );

  return { ok: true, queued: true, logId, sendAfter, recipient };
}

async function processDueBudgetAlerts(nowDate = new Date()) {
  const queued = await db.query(
    `SELECT id, user_id, recipient_email, idempotency_key, response_json
     FROM email_delivery_logs
     WHERE report_type = 'budget_exceeded' AND status = 'queued'
     ORDER BY created_at ASC
     LIMIT 50`
  );
  const nowMs = nowDate.getTime();
  let processed = 0;

  for (const row of queued) {
    let meta = {};
    try {
      meta = JSON.parse(row.response_json || '{}');
    } catch {
      meta = {};
    }
    const sendAfterMs = meta.sendAfter ? new Date(meta.sendAfter).getTime() : 0;
    if (sendAfterMs > nowMs) continue;

    const result = await sendViaBrevo({
      toEmail: row.recipient_email,
      toName: meta.recipientName || row.recipient_email,
      subject: meta.subject || 'PaisaPilot Budget Alert',
      htmlContent: meta.html || '',
      idempotencyKey: row.idempotency_key
    });

    const doneAt = new Date().toISOString();
    if (result.ok) {
      await db.run(
        `UPDATE email_delivery_logs
         SET status = 'sent', provider_message_id = ?, http_status = ?, failure_reason = NULL, response_json = ?, updated_at = ?
         WHERE id = ?`,
        [result.messageId, result.httpStatus, JSON.stringify(result.response || {}), doneAt, row.id]
      );
    } else {
      await db.run(
        `UPDATE email_delivery_logs
         SET status = 'failed', http_status = ?, failure_reason = ?, response_json = ?, updated_at = ?
         WHERE id = ?`,
        [result.httpStatus || 0, result.error, JSON.stringify(result.response || {}), doneAt, row.id]
      );
    }
    processed++;
  }
  return { processed };
}

function getDaysInMonth(monthKey) {
  const [y, m] = String(monthKey || '').split('-').map(Number);
  if (!y || !m) return 30;
  return new Date(y, m, 0).getDate();
}

async function getDayNetSpentPaise(userId, localDate) {
  const row = await db.get(
    `SELECT
       COALESCE(SUM(CASE WHEN type = 'expense' THEN amount_paise ELSE 0 END), 0) AS exp_paise,
       COALESCE(SUM(CASE WHEN type = 'refund' THEN amount_paise ELSE 0 END), 0) AS ref_paise
     FROM transactions
     WHERE user_id = ? AND local_date = ?`,
    [userId, localDate]
  );
  return Math.max(0, Number(row?.exp_paise || 0) - Number(row?.ref_paise || 0));
}

async function buildBudgetAlertPreviewHtml(userId, timezone = 'Asia/Kolkata') {
  const user = await db.get(`SELECT id, name FROM users WHERE id = ?`, [userId]);
  const settings = await db.get(`SELECT * FROM user_settings WHERE user_id = ?`, [userId]);
  const tz = timezone || settings?.timezone || 'Asia/Kolkata';
  const locale = settings?.locale || 'en-IN';
  const currency = settings?.currency || 'INR';
  const { localDate, monthKey: activeMonth } = getDatePartsInTz(new Date(), tz);
  const appUrl = (process.env.APP_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
  const monthSummary = await getAnalyticsSummary(userId, { monthKey: activeMonth, timezone: tz });

  const explicitDailyLimit = Number(monthSummary.dailyBudgetPaise || 0);
  const dailyLimitPaise = explicitDailyLimit > 0 ? explicitDailyLimit : 50000;
  const actualDaySpent = await getDayNetSpentPaise(userId, localDate);
  const spentPaise = actualDaySpent > dailyLimitPaise ? actualDaySpent : dailyLimitPaise + 25000;
  const overPaise = Math.max(0, spentPaise - dailyLimitPaise);
  const topMerch = monthSummary.topMerchants?.[0];

  return renderBudgetExceededHtml({
    userName: user?.name || 'PaisaPilot User',
    scopeLabel: 'Daily Budget',
    monthKey: localDate,
    spentPaise,
    limitPaise: dailyLimitPaise,
    overPaise,
    triggerMerchant: topMerch?.merchant || 'Sample Bill Upload',
    triggerAmountPaise: topMerch?.totalPaise || 75000,
    locale,
    currency,
    appUrl
  });
}

async function hasBudgetAlertToday(userId, todayDate, tz) {
  const logs = await db.query(
    `SELECT status, created_at FROM email_delivery_logs
     WHERE user_id = ? AND report_type = 'budget_exceeded'
     ORDER BY created_at DESC LIMIT 20`,
    [userId]
  );
  for (const row of logs) {
    if (row.status !== 'sent' && row.status !== 'queued' && row.status !== 'failed') continue;
    if (!row.created_at) continue;
    const logLocalDate = getDatePartsInTz(new Date(row.created_at), tz).localDate;
    if (logLocalDate === todayDate) return true;
  }
  return false;
}

async function checkAndSendBudgetExceededAlert({ userId, monthKey, localDate = null, categoryId = null, triggerMerchant = '', triggerAmountPaise = 0, timezone = null }) {
  const alerts = [];
  try {
    const user = await db.get(`SELECT id, name, email FROM users WHERE id = ? AND deleted_at IS NULL`, [userId]);
    const settings = await db.get(`SELECT * FROM user_settings WHERE user_id = ?`, [userId]);
    if (!user) return { alerts };

    const tz = timezone || settings?.timezone || 'Asia/Kolkata';
    const locale = settings?.locale || 'en-IN';
    const currency = settings?.currency || 'INR';
    const recipient = settings?.email_recipient || user.email;
    const nowParts = getDatePartsInTz(new Date(), tz);
    const activeMonth = monthKey || nowParts.monthKey;
    const targetDate = localDate || nowParts.localDate;
    const appUrl = (process.env.APP_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');

    // Strict cap: at most ONE budget alert email per user per local calendar day
    if (await hasBudgetAlertToday(userId, nowParts.localDate, tz)) {
      return { alerts, skipped: 'Already sent a budget alert today' };
    }

    const monthSummary = await getAnalyticsSummary(userId, { monthKey: activeMonth, timezone: tz });
    const fmt = (p) => formatINR(p, locale, currency);

    // 1. Check separate Daily Budget exceedance — send IMMEDIATELY (no 1-hour delay)
    const dailyLimit = Number(monthSummary.dailyBudgetPaise || 0);
    const daySpent = dailyLimit > 0 ? await getDayNetSpentPaise(userId, targetDate) : 0;
    if (dailyLimit > 0 && daySpent > dailyLimit) {
      const idempotencyKey = `${userId}:${nowParts.localDate}:daily_budget_exceeded`;
      const existing = await db.get(
        `SELECT status FROM email_delivery_logs WHERE idempotency_key = ? ORDER BY created_at DESC LIMIT 1`,
        [idempotencyKey]
      );
      if (!existing) {
        const overPaise = daySpent - dailyLimit;
        const subject = `Daily budget exceeded: ${fmt(daySpent)} spent on ${targetDate} (limit ${fmt(dailyLimit)})`;
        const html = renderBudgetExceededHtml({
          userName: user.name || 'PaisaPilot User',
          scopeLabel: 'Daily Budget',
          monthKey: targetDate,
          spentPaise: daySpent,
          limitPaise: dailyLimit,
          overPaise,
          triggerMerchant,
          triggerAmountPaise,
          locale,
          currency,
          appUrl
        });
        const delivery = await dispatchImmediateEmail({
          userId,
          recipient,
          recipientName: user.name,
          subject,
          html,
          reportType: 'budget_exceeded',
          idempotencyKey
        });
        alerts.push({ scope: 'daily', immediate: true, ...delivery });
        return { alerts };
      }
    }

    // 2. Check overall budget period exceedance (calendar month or custom Start→End dates, queued for 1 hour)
    const overallLimit = Number(monthSummary.overallBudgetPaise || 0);
    const overallSpent = Number(monthSummary.budgetPeriodSpentPaise ?? monthSummary.monthNetSpentPaise ?? monthSummary.netSpentPaise ?? 0);
    const budgetPeriodLabel = monthSummary.budgetIsCustomPeriod
      ? `${monthSummary.budgetPeriodStart} to ${monthSummary.budgetPeriodEnd}`
      : activeMonth;
    if (overallLimit > 0 && overallSpent > overallLimit) {
      const idempotencyKey = `${userId}:${activeMonth}:overall_budget_exceeded`;
      const existing = await db.get(
        `SELECT status FROM email_delivery_logs WHERE idempotency_key = ? ORDER BY created_at DESC LIMIT 1`,
        [idempotencyKey]
      );
      const alreadyHandled = existing && (existing.status === 'sent' || existing.status === 'queued' || (existing.status === 'failed' && !isBrevoConfigured()));
      if (!alreadyHandled) {
        const overPaise = overallSpent - overallLimit;
        const subject = `PaisaPilot Budget Alert: Budget (${fmt(overallLimit)}) exceeded`;
        const html = renderBudgetExceededHtml({
          userName: user.name || 'PaisaPilot User',
          scopeLabel: monthSummary.budgetIsCustomPeriod ? 'Custom Period Budget' : 'Overall Monthly Budget',
          monthKey: budgetPeriodLabel,
          spentPaise: overallSpent,
          limitPaise: overallLimit,
          overPaise,
          triggerMerchant,
          triggerAmountPaise,
          locale,
          currency,
          appUrl
        });
        const delivery = await scheduleDelayedBudgetAlert({
          userId,
          recipient,
          recipientName: user.name,
          subject,
          html,
          idempotencyKey
        });
        alerts.push({ scope: 'overall', ...delivery });
        return { alerts };
      }
    }

    // 3. Check category-level budgets (if budget exists for month or 'default')
    let budgetRow = await db.get(`SELECT id FROM budgets WHERE user_id = ? AND month_key = ?`, [userId, activeMonth]);
    if (!budgetRow) {
      budgetRow = await db.get(`SELECT id FROM budgets WHERE user_id = ? AND month_key = 'default'`, [userId]);
    }
    if (budgetRow) {
      const catLimits = await db.query(
        `SELECT bc.category_id, bc.limit_paise, c.name AS category_name
         FROM budget_categories bc
         JOIN categories c ON c.id = bc.category_id
         WHERE bc.budget_id = ? AND bc.user_id = ? AND bc.limit_paise > 0`,
        [budgetRow.id, userId]
      );
      const spentByCat = new Map((monthSummary.categories || []).map((c) => [c.categoryId, Number(c.totalPaise || 0)]));
      for (const cl of catLimits) {
        if (categoryId && cl.category_id !== categoryId) continue;
        const catSpent = spentByCat.get(cl.category_id) || 0;
        if (catSpent > cl.limit_paise) {
          const idempotencyKey = `${userId}:${activeMonth}:cat_budget_exceeded:${cl.category_id}`;
          const existing = await db.get(
            `SELECT status FROM email_delivery_logs WHERE idempotency_key = ? ORDER BY created_at DESC LIMIT 1`,
            [idempotencyKey]
          );
          const alreadyHandled = existing && (existing.status === 'sent' || existing.status === 'queued' || (existing.status === 'failed' && !isBrevoConfigured()));
          if (!alreadyHandled) {
            const overPaise = catSpent - cl.limit_paise;
            const subject = `PaisaPilot Budget Alert: ${cl.category_name} budget (${fmt(cl.limit_paise)}) exceeded`;
            const html = renderBudgetExceededHtml({
              userName: user.name || 'PaisaPilot User',
              scopeLabel: `${cl.category_name} Category Budget`,
              monthKey: activeMonth,
              spentPaise: catSpent,
              limitPaise: cl.limit_paise,
              overPaise,
              triggerMerchant,
              triggerAmountPaise,
              locale,
              currency,
              appUrl
            });
            const delivery = await scheduleDelayedBudgetAlert({
              userId,
              recipient,
              recipientName: user.name,
              subject,
              html,
              idempotencyKey
            });
            alerts.push({ scope: 'category', categoryId: cl.category_id, ...delivery });
            return { alerts };
          }
        }
      }
    }

    // 4. Check active custom date-range budgets covering targetDate
    const customBudgets = await db.query(
      `SELECT * FROM custom_budgets WHERE user_id = ? AND start_date <= ? AND end_date >= ?`,
      [userId, targetDate, targetDate]
    );
    for (const cb of customBudgets) {
      const agg = await db.get(
        `SELECT
           COALESCE(SUM(CASE WHEN type = 'expense' THEN amount_paise ELSE 0 END), 0) AS exp_paise,
           COALESCE(SUM(CASE WHEN type = 'refund' THEN amount_paise ELSE 0 END), 0) AS ref_paise
         FROM transactions
         WHERE user_id = ? AND local_date >= ? AND local_date <= ?`,
        [userId, cb.start_date, cb.end_date]
      );
      const cbSpent = Math.max(0, Number(agg?.exp_paise || 0) - Number(agg?.ref_paise || 0));
      const cbLimit = Number(cb.limit_paise || 0);
      if (cbLimit > 0 && cbSpent > cbLimit) {
        const idempotencyKey = `${userId}:${nowParts.localDate}:custom_budget_exceeded:${cb.id}`;
        const overPaise = cbSpent - cbLimit;
        const subject = `Budget exceeded: ${cb.name} (${fmt(cbSpent)} of ${fmt(cbLimit)})`;
        const html = renderBudgetExceededHtml({
          userName: user.name || 'PaisaPilot User',
          scopeLabel: `${cb.name} Budget`,
          monthKey: `${cb.start_date} to ${cb.end_date}`,
          spentPaise: cbSpent,
          limitPaise: cbLimit,
          overPaise,
          triggerMerchant,
          triggerAmountPaise,
          locale,
          currency,
          appUrl
        });
        const delivery = await dispatchImmediateEmail({
          userId,
          recipient,
          recipientName: user.name,
          subject,
          html,
          reportType: 'budget_exceeded',
          idempotencyKey
        });
        alerts.push({ scope: 'custom', customBudgetId: cb.id, immediate: true, ...delivery });
        return { alerts };
      }
    }
  } catch (err) {
    logger.warn('Budget exceeded email check failed', { userId, error: err.message });
  }
  return { alerts };
}

async function processDueBillReminders(nowDate = new Date()) {
  if (!isBrevoConfigured()) return { processed: 0 };
  let processed = 0;
  try {
    const rows = await db.query(
      `SELECT r.id, r.user_id, r.title, r.merchant, r.amount_paise, r.cadence, r.next_due_date, r.payment_method,
              u.name AS user_name, u.email AS user_email,
              us.email_recipient, us.timezone, us.locale, us.currency
       FROM recurring_rules r
       JOIN users u ON u.id = r.user_id
       JOIN user_settings us ON us.user_id = r.user_id
       WHERE r.is_active = 1 AND r.type = 'expense' AND us.email_verified = 1 AND u.deleted_at IS NULL`
    );
    const appUrl = (process.env.APP_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
    for (const r of rows) {
      const tz = r.timezone || 'Asia/Kolkata';
      const today = getDatePartsInTz(nowDate, tz).localDate;
      const tomorrow = shiftDate(today, 1);
      if (r.next_due_date !== today && r.next_due_date !== tomorrow) continue;

      const idempotencyKey = `${r.user_id}:${r.id}:${r.next_due_date}:bill_reminder`;
      const existing = await db.get(
        `SELECT status FROM email_delivery_logs WHERE idempotency_key = ? LIMIT 1`,
        [idempotencyKey]
      );
      if (existing) continue;

      const recipient = r.email_recipient || r.user_email;
      const fmt = (p) => formatINR(Number(p) || 0, r.locale || 'en-IN', r.currency || 'INR');
      const whenLabel = r.next_due_date === today ? 'today' : 'tomorrow';
      const subject = `Bill reminder: ${r.title} (${fmt(r.amount_paise)}) due ${whenLabel}`;
      const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${renderEmailStyles()}</head>
<body class="pp-body-pad" style="margin:0;padding:28px 16px;background:#F3F4F6;color:#111827;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;margin:0 auto;background:#FFFFFF;border:1px solid #E5E7EB;border-radius:12px;overflow:hidden;">
    <tr><td style="height:4px;background:#0F766E;"></td></tr>
    <tr>
      <td style="padding:18px 24px;border-bottom:1px solid #E5E7EB;">
        <strong style="font-size:15px;color:#111827;">PaisaPilot</strong>
        <span style="float:right;font-size:11px;font-weight:600;color:#0F766E;background:#F0FDFA;border:1px solid #99F6E4;padding:2px 8px;border-radius:999px;">Due ${whenLabel}</span>
      </td>
    </tr>
    <tr>
      <td style="padding:24px;">
        <h1 style="margin:0 0 8px;font-size:18px;font-weight:600;color:#111827;">${escapeHtml(r.title)}</h1>
        <p style="margin:0 0 18px;font-size:13px;color:#4B5563;line-height:1.5;">Hi ${escapeHtml(r.user_name || 'there')}, this recurring payment is due on <strong>${escapeHtml(r.next_due_date)}</strong>.</p>
        <div style="padding:14px 16px;border:1px solid #E5E7EB;border-radius:10px;background:#F9FAFB;margin-bottom:20px;">
          <div style="font-size:11px;color:#6B7280;">Amount</div>
          <div class="pp-num" style="font-size:20px;font-weight:600;color:#111827;margin-top:2px;">${escapeHtml(fmt(r.amount_paise))}</div>
          <div style="font-size:12px;color:#6B7280;margin-top:6px;">${escapeHtml(r.merchant)} &middot; ${escapeHtml(r.payment_method || 'UPI')} &middot; ${escapeHtml(r.cadence)}</div>
        </div>
        <a href="${escapeHtml(appUrl)}/upcoming" style="display:inline-block;background:#0F766E;color:#FFFFFF;font-weight:600;text-decoration:none;padding:10px 20px;border-radius:8px;font-size:13px;">Open Upcoming Bills</a>
      </td>
    </tr>
  </table>
</body>
</html>`;

      await dispatchImmediateEmail({
        userId: r.user_id,
        recipient,
        recipientName: r.user_name,
        subject,
        html,
        reportType: 'bill_reminder',
        idempotencyKey
      });
      processed++;
    }
  } catch (err) {
    logger.warn('Bill reminder check failed', { error: err.message });
  }
  return { processed };
}

async function deliverPeriodEndDigestForUser({ userId, startDate, endDate, isCustomPeriod = false, force = false }) {
  const settings = await db.get(`SELECT * FROM user_settings WHERE user_id = ?`, [userId]);
  const user = await db.get(`SELECT id, name, email FROM users WHERE id = ? AND deleted_at IS NULL`, [userId]);
  if (!user || !settings) throw new Error('User not found');

  const tz = settings.timezone || 'Asia/Kolkata';
  const recipient = settings.email_recipient || user.email;
  const idempotencyKey = `${userId}:${startDate}:${endDate}:period_end_summary`;

  if (!force) {
    const existing = await db.get(
      `SELECT id, status FROM email_delivery_logs WHERE idempotency_key = ? LIMIT 1`,
      [idempotencyKey]
    );
    if (existing && (existing.status === 'sent' || (existing.status === 'failed' && !isBrevoConfigured()))) {
      return { skipped: true, reason: 'Period summary already sent for this date range' };
    }
  }

  const label = isCustomPeriod ? 'Period Summary' : 'Monthly Summary';
  const { html, subject } = await buildDailySummaryData(userId, endDate, tz, 30, {
    startDateOverride: startDate,
    endDateOverride: endDate,
    periodLabel: label
  });

  return dispatchImmediateEmail({
    userId,
    recipient,
    recipientName: user.name,
    subject,
    html,
    reportType: 'period_summary',
    idempotencyKey
  });
}

module.exports = {
  isBrevoConfigured,
  buildDailySummaryData,
  buildBudgetAlertPreviewHtml,
  deliverDailyReportForUser,
  deliverPeriodEndDigestForUser,
  checkAndSendBudgetExceededAlert,
  processDueBudgetAlerts,
  processDueBillReminders
};
