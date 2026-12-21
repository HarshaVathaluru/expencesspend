const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../lib/db');
const { requireAuth } = require('../lib/auth');
const ai = require('../lib/ai');
const { formatINR, getDatePartsInTz, shiftDate } = require('../lib/money');
const { getAnalyticsSummary } = require('../lib/transactions');

const router = express.Router();
router.use(requireAuth);

const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'AI rate limit reached; please wait a moment.' }
});

router.get('/status', (req, res) => {
  res.json(ai.getAiStatus());
});

router.post('/parse-expense', aiLimiter, async (req, res, next) => {
  try {
    const tz = req.userSettings.timezone || 'Asia/Kolkata';
    const todayLocalDate = getDatePartsInTz(new Date(), tz).localDate;
    const draft = await ai.parseNaturalLanguageExpense({
      userId: req.user.id,
      text: req.body?.text,
      todayLocalDate
    });
    res.json({ draft });
  } catch (err) {
    err.statusCode = 400;
    next(err);
  }
});

router.post('/suggest-category', aiLimiter, async (req, res, next) => {
  try {
    const suggestion = await ai.suggestCategory({
      userId: req.user.id,
      merchant: req.body?.merchant || '',
      description: req.body?.description || '',
      type: req.body?.type || 'expense',
      paymentMethod: req.body?.paymentMethod || ''
    });
    res.json({ suggestion });
  } catch (err) {
    next(err);
  }
});

router.post('/ask', aiLimiter, async (req, res, next) => {
  try {
    const tz = req.userSettings.timezone || 'Asia/Kolkata';
    const locale = req.userSettings.locale || 'en-IN';
    const currency = req.userSettings.currency || 'INR';
    const fmt = (p) => formatINR(Number(p) || 0, locale, currency);

    const nowParts = getDatePartsInTz(new Date(), tz);
    const todayDate = nowParts.localDate;
    const yesterdayDate = shiftDate(todayDate, -1);
    const weekStart = shiftDate(todayDate, -6);
    const monthKey = req.body?.monthKey || nowParts.monthKey;
    const rangeStart31 = shiftDate(todayDate, -30);

    const [analytics, recentRows] = await Promise.all([
      getAnalyticsSummary(req.user.id, { monthKey, timezone: tz }),
      db.query(
        `SELECT t.local_date, t.merchant, t.amount_paise, t.type, t.payment_method, c.name AS category_name
         FROM transactions t
         LEFT JOIN categories c ON t.category_id = c.id
         WHERE t.user_id = ? AND t.local_date >= ? AND t.local_date <= ?
         ORDER BY t.local_date DESC, t.occurred_at DESC`,
        [req.user.id, rangeStart31, todayDate]
      )
    ]);

    // Group recent 31 days accurately (exact per-day net expense = expenses - refunds)
    const byDayMap = new Map();
    for (const r of recentRows) {
      const d = r.local_date;
      if (!byDayMap.has(d)) byDayMap.set(d, { date: d, grossPaise: 0, refundPaise: 0, incomePaise: 0, items: [] });
      const bucket = byDayMap.get(d);
      const amt = Number(r.amount_paise) || 0;
      if (r.type === 'expense') bucket.grossPaise += amt;
      else if (r.type === 'refund') bucket.refundPaise += amt;
      else if (r.type === 'income') bucket.incomePaise += amt;
      bucket.items.push({
        merchant: r.merchant,
        amountPaise: amt,
        amount: fmt(amt),
        type: r.type,
        category: r.category_name || 'Uncategorized',
        method: r.payment_method
      });
    }

    const finalizeDay = (dateStr) => {
      const b = byDayMap.get(dateStr);
      if (!b) return { date: dateStr, spentPaise: 0, spent: fmt(0), incomePaise: 0, income: fmt(0), txCount: 0, items: [] };
      const net = Math.max(0, b.grossPaise - b.refundPaise);
      return {
        date: dateStr,
        spentPaise: net,
        spent: fmt(net),
        incomePaise: b.incomePaise,
        income: fmt(b.incomePaise),
        txCount: b.items.length,
        items: b.items.slice(0, 10)
      };
    };

    const todayInfo = finalizeDay(todayDate);
    const yesterdayInfo = finalizeDay(yesterdayDate);
    const byDay = Array.from(byDayMap.keys())
      .sort((a, b) => b.localeCompare(a))
      .map(finalizeDay);

    const monthSpentPaise = Number(analytics.monthNetSpentPaise ?? analytics.netSpentPaise ?? 0);
    const monthIncomePaise = Number(analytics.monthIncomePaise ?? analytics.incomePaise ?? 0);
    const overallBudgetPaise = Number(analytics.overallBudgetPaise || 0);
    const dailyBudgetPaise = Number(analytics.dailyBudgetPaise || 0);

    const groundedSummary = {
      currency,
      locale,
      timezone: tz,
      monthKey: analytics.monthKey,
      prevMonthKey: analytics.prevMonthKey,
      todayDate,
      yesterdayDate,
      weekStart,
      today: todayInfo,
      yesterday: yesterdayInfo,
      weekSpentPaise: Number(analytics.weekSpentPaise || 0),
      weekSpent: fmt(analytics.weekSpentPaise || 0),
      monthSpentPaise,
      monthSpent: fmt(monthSpentPaise),
      monthIncomePaise,
      monthIncome: fmt(monthIncomePaise),
      prevMonthSpentPaise: Number(analytics.prevMonthSpentPaise || 0),
      prevMonthSpent: fmt(analytics.prevMonthSpentPaise || 0),
      netCashFlowPaise: monthIncomePaise - monthSpentPaise,
      netCashFlow: fmt(monthIncomePaise - monthSpentPaise),
      overallBudgetPaise,
      overallBudget: fmt(overallBudgetPaise),
      budgetRemainingPaise: Number(analytics.budgetRemainingPaise || 0),
      budgetRemaining: fmt(analytics.budgetRemainingPaise || 0),
      budgetUsedPercent: Number(analytics.budgetUsedPercent || 0),
      dailyBudgetPaise,
      dailyBudget: fmt(dailyBudgetPaise),
      dailyBudgetRemainingPaise: Number(analytics.dailyBudgetRemainingPaise || 0),
      dailyBudgetRemaining: fmt(analytics.dailyBudgetRemainingPaise || 0),
      dailyBudgetUsedPercent: Number(analytics.dailyBudgetUsedPercent || 0),
      txCount: analytics.transactionCount,
      topCategories: (analytics.categories || []).map((c) => ({
        name: c.name,
        totalPaise: Number(c.totalPaise || 0),
        total: fmt(c.totalPaise || 0),
        count: Number(c.count || 0),
        sharePercent: Number(c.sharePercent || 0)
      })),
      topMerchants: (analytics.topMerchants || []).map((m) => ({
        merchant: m.merchant,
        totalPaise: Number(m.totalPaise || 0),
        total: fmt(m.totalPaise || 0),
        count: Number(m.count || 0)
      })),
      paymentMethods: (analytics.paymentMethods || []).map((pm) => ({
        method: pm.method,
        totalPaise: Number(pm.totalPaise || 0),
        total: fmt(pm.totalPaise || 0)
      })),
      largestTransactions: (analytics.largestTransactions || []).map((t) => ({
        merchant: t.merchant,
        date: t.local_date,
        amountPaise: Number(t.amount_paise || 0),
        amount: fmt(t.amount_paise || 0),
        category: t.category_name
      })),
      upcomingBills: (analytics.upcomingRecurring || []).map((u) => ({
        title: u.title,
        dueDate: u.next_due_date,
        amountPaise: Number(u.amount_paise || 0),
        amount: fmt(u.amount_paise || 0),
        cadence: u.cadence
      })),
      byDay,
      reconciliationCounts: analytics.reconciliationCounts
    };
    const reply = await ai.askMoneyAssistant({
      question: req.body?.question,
      summary: groundedSummary
    });
    res.json({ ...reply, monthKey });
  } catch (err) {
    err.statusCode = 400;
    next(err);
  }
});

module.exports = router;
