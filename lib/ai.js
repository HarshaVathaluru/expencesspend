const db = require('./db');
const { toPaise, formatINR, shiftDate } = require('./money');
const { ensureOrCreateCategory } = require('./categories');
const logger = require('./logger');

const MONTH_MAP = {
  jan: '01', january: '01',
  feb: '02', february: '02',
  mar: '03', march: '03',
  apr: '04', april: '04',
  may: '05',
  jun: '06', june: '06',
  jul: '07', july: '07',
  aug: '08', august: '08',
  sep: '09', sept: '09', september: '09',
  oct: '10', october: '10',
  nov: '11', november: '11',
  dec: '12', december: '12'
};

function normalizeLocalDate(raw, todayLocalDate) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const lower = s.toLowerCase();
  if (lower === 'today') return todayLocalDate;
  if (lower === 'yesterday') return shiftDate(todayLocalDate, -1);
  const daysAgo = lower.match(/(\d+)\s+days?\s+ago/);
  if (daysAgo) return shiftDate(todayLocalDate, -Number(daysAgo[1]));

  // Indian DD/MM/YYYY or DD-MM-YYYY or DD/MM/YY
  const dmy = s.match(/\b(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})\b/);
  if (dmy) {
    const dd = Number(dmy[1]);
    const mm = Number(dmy[2]);
    const yy = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      return `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    }
  }

  // "18 Dec 2026" or "18 Dec"
  const dMon = s.match(/\b(\d{1,2})\s+([A-Za-z]{3,9})(?:,?\s+(\d{4}))?\b/);
  if (dMon && MONTH_MAP[dMon[2].toLowerCase()]) {
    const dd = String(Number(dMon[1])).padStart(2, '0');
    const mm = MONTH_MAP[dMon[2].toLowerCase()];
    const yy = dMon[3] || String(todayLocalDate || '').slice(0, 4);
    return `${yy}-${mm}-${dd}`;
  }

  // "Dec 18, 2026" or "Dec 18"
  const monD = s.match(/\b([A-Za-z]{3,9})\s+(\d{1,2})(?:,?\s+(\d{4}))?\b/);
  if (monD && MONTH_MAP[monD[1].toLowerCase()]) {
    const mm = MONTH_MAP[monD[1].toLowerCase()];
    const dd = String(Number(monD[2])).padStart(2, '0');
    const yy = monD[3] || String(todayLocalDate || '').slice(0, 4);
    return `${yy}-${mm}-${dd}`;
  }

  return null;
}

const BUILTIN_MERCHANT_KEYWORDS = [
  { pattern: /swiggy|zomato|eatsure|dominos|pizza|kfc|mcdonald|starbucks|cafe|chai|restaurant|biryani|bakery/i, slug: 'food', reason: 'Food & dining merchant keyword' },
  { pattern: /blinkit|zepto|instamart|bigbasket|dmart|reliance\s*smart|more\s*supermarket|kirana|grocery|milk|dairy|fruits|vegetables/i, slug: 'groceries', reason: 'Groceries merchant keyword' },
  { pattern: /uber|ola|rapido|metro|irctc|redbus|fuel|petrol|diesel|bpcl|hpcl|iocl|shell|fastag|parking|auto/i, slug: 'transport', reason: 'Transport & commute keyword' },
  { pattern: /amazon|flipkart|myntra|ajio|meesho|nykaa|croma|decathlon|ikea|mall|retail/i, slug: 'shopping', reason: 'Retail & shopping merchant keyword' },
  { pattern: /rent|landlord|nobroker|housing|society|maintenance/i, slug: 'rent', reason: 'Rent & housing keyword' },
  { pattern: /bescom|tatapower|electricity|water|gas|piped|airtel|jio|vi\b|bsnl|broadband|fiber|recharge|billdesk|bharatbill/i, slug: 'utilities', reason: 'Utility or telecom bill keyword' },
  { pattern: /netflix|spotify|prime\s*video|hotstar|youtube|apple\.com|google\s*one|icloud|chatgpt|openai|claude/i, slug: 'subscriptions', reason: 'Recurring subscription keyword' },
  { pattern: /apollo|pharmeasy|1mg|medplus|hospital|clinic|pharmacy|medical|doctor|dental|lab|diag/i, slug: 'health', reason: 'Medical or pharmacy keyword' },
  { pattern: /makemytrip|goibibo|indigo|air\s*india|vistara|oyo|hotel|flight|airbnb/i, slug: 'travel', reason: 'Travel & stay keyword' },
  { pattern: /udemy|coursera|school|college|tuition|books|exam|byju|unacademy/i, slug: 'education', reason: 'Education keyword' },
  { pattern: /bookmyshow|pvr|inox|cinema|movie|game|steam|playstation/i, slug: 'entertainment', reason: 'Entertainment keyword' },
  { pattern: /zerodha|groww|kite|sip|mutual\s*fund|ppf|nps|rd\b|fd\b|savings/i, slug: 'savings', reason: 'Savings & investment keyword' },
  { pattern: /salon|urban\s*company|barber|grooming|spa/i, slug: 'personal_care', reason: 'Personal care keyword' },
  { pattern: /salary|payroll|dividend|interest\s*credit|cashback|stipend/i, slug: 'income', reason: 'Income keyword' }
];

function isGeminiConfigured() {
  const key = (process.env.GEMINI_API_KEY || '').trim();
  return Boolean(key && key !== 'YOUR_GEMINI_API_KEY');
}

function getAiStatus() {
  return {
    geminiConfigured: isGeminiConfigured(),
    model: process.env.GEMINI_MODEL || 'gemini-3-flash-preview',
    mode: isGeminiConfigured() ? 'gemini+rules' : 'rules-only'
  };
}

function getModelCandidates() {
  const primary = process.env.GEMINI_MODEL || 'gemini-3-flash-preview';
  return Array.from(new Set([primary, 'gemini-3-flash-preview', 'gemini-flash-latest', 'gemini-3.1-flash-lite-preview']));
}

async function callGeminiRequest(promptText, responseMimeType = null, inlineParts = []) {
  if (!isGeminiConfigured()) return null;
  const apiKey = process.env.GEMINI_API_KEY.trim();
  const models = getModelCandidates();
  const parts = [{ text: promptText }, ...(Array.isArray(inlineParts) ? inlineParts : [])];

  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), inlineParts.length ? 25000 : 9000);
    try {
      const generationConfig = { temperature: responseMimeType ? 0.1 : 0.25 };
      if (responseMimeType) generationConfig.responseMimeType = responseMimeType;

      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig
        }),
        signal: controller.signal
      });
      if (resp.status === 404 || resp.status === 503) {
        logger.warn('Gemini model unavailable, trying fallback model', { model, status: resp.status });
        continue;
      }
      if (!resp.ok) {
        logger.warn('Gemini API returned non-OK status', { model, status: resp.status });
        return null;
      }
      const data = await resp.json();
      return data?.candidates?.[0]?.content?.parts?.[0]?.text || null;
    } catch (err) {
      logger.warn('Gemini API call failed; trying fallback or rules', { model, error: err.message });
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

async function callGeminiJson(promptText, inlineParts = []) {
  const text = await callGeminiRequest(promptText, 'application/json', inlineParts);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    const cleaned = String(text).replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    try {
      return JSON.parse(cleaned);
    } catch {
      return null;
    }
  }
}

async function callGeminiText(promptText) {
  return callGeminiRequest(promptText, null);
}

async function suggestCategory({ userId, merchant = '', description = '', type = 'expense', paymentMethod = '' }) {
  const categories = await db.query(
    `SELECT id, slug, name, kind FROM categories WHERE user_id = ?`,
    [userId]
  );
  const bySlug = new Map(categories.map((c) => [c.slug, c]));
  const byId = new Map(categories.map((c) => [c.id, c]));

  if (type === 'transfer' && bySlug.has('transfer')) {
    const c = bySlug.get('transfer');
    return { categoryId: c.id, slug: c.slug, name: c.name, confidence: 'high', source: 'type_rule', reason: 'Self transfer transaction type' };
  }
  if (type === 'income' && bySlug.has('income')) {
    const c = bySlug.get('income');
    return { categoryId: c.id, slug: c.slug, name: c.name, confidence: 'high', source: 'type_rule', reason: 'Income transaction type' };
  }

  // 1. Check user's learned/custom merchant rules first
  const rules = await db.query(
    `SELECT * FROM merchant_category_rules WHERE user_id = ? ORDER BY priority ASC, hit_count DESC`,
    [userId]
  );
  const haystack = `${merchant} ${description}`.trim();
  const hayLower = haystack.toLowerCase();

  for (const r of rules) {
    const pat = (r.merchant_pattern || '').toLowerCase();
    if (!pat) continue;
    let matched = false;
    if (r.match_type === 'exact') matched = merchant.trim().toLowerCase() === pat;
    else if (r.match_type === 'regex') {
      try { matched = new RegExp(r.merchant_pattern, 'i').test(haystack); } catch { matched = false; }
    } else {
      matched = hayLower.includes(pat);
    }
    if (matched && byId.has(r.category_id)) {
      const c = byId.get(r.category_id);
      return {
        categoryId: c.id,
        slug: c.slug,
        name: c.name,
        confidence: 'high',
        source: 'user_rule',
        ruleId: r.id,
        reason: `Matched your saved rule "${r.merchant_pattern}"`
      };
    }
  }

  // 2. Built-in Indian merchant keyword rules
  for (const kw of BUILTIN_MERCHANT_KEYWORDS) {
    if (kw.pattern.test(haystack) && bySlug.has(kw.slug)) {
      const c = bySlug.get(kw.slug);
      return {
        categoryId: c.id,
        slug: c.slug,
        name: c.name,
        confidence: 'medium',
        source: 'keyword_rule',
        reason: kw.reason
      };
    }
  }

  // 3. Gemini AI classification if configured
  if (isGeminiConfigured() && haystack) {
    const slugList = categories.map((c) => `${c.slug} (${c.name})`).join(', ');
    const aiResp = await callGeminiJson(
      `Classify this Indian personal-finance transaction into exactly one category slug from: [${slugList}].
Merchant: ${JSON.stringify(merchant)}
Description: ${JSON.stringify(description)}
Payment Method: ${JSON.stringify(paymentMethod)}
Return JSON: {"slug":"<slug>","confidence":"high|medium|low","reason":"<brief 6-12 word reason>"}`
    );
    if (aiResp && aiResp.slug && bySlug.has(aiResp.slug)) {
      const c = bySlug.get(aiResp.slug);
      return {
        categoryId: c.id,
        slug: c.slug,
        name: c.name,
        confidence: ['high', 'medium', 'low'].includes(aiResp.confidence) ? aiResp.confidence : 'medium',
        source: 'gemini_ai',
        reason: String(aiResp.reason || 'Classified by Gemini AI').slice(0, 120)
      };
    }
  }

  const fallback = bySlug.get('uncategorized') || categories[0];
  return {
    categoryId: fallback?.id || null,
    slug: fallback?.slug || 'uncategorized',
    name: fallback?.name || 'Uncategorized',
    confidence: 'low',
    source: 'fallback',
    reason: 'No merchant match; marked for review'
  };
}

async function parseNaturalLanguageExpense({ userId, text, todayLocalDate }) {
  const raw = String(text || '').trim();
  if (!raw) throw new Error('Input text is required');

  const categories = await db.query(`SELECT id, slug, name FROM categories WHERE user_id = ?`, [userId]);
  const slugList = categories.map((c) => c.slug).join(', ');

  // Try Gemini first
  if (isGeminiConfigured()) {
    const parsed = await callGeminiJson(
      `Extract structured transaction details from this user note or PhonePe/UPI payment message in India.
Today's local date is ${todayLocalDate}.
DATE RULE: Read the EXACT date/heading shown for each payment row (e.g., "18 Dec", "18/12/2026", "Yesterday", "2 days ago", or section headers like "18 Dec 2026") and convert it accurately to YYYY-MM-DD relative to today (${todayLocalDate}). NEVER default to today's date if another date is visible. If NO date is visible for a payment, return "" for local_date instead of guessing today.
Valid types: expense, income, transfer, refund.
Valid payment_method: PhonePe UPI, Other UPI, Debit Card, Credit Card, Cash, Bank Transfer, Wallet, Other.
Valid category_slug: [${slugList}].
Text: ${JSON.stringify(raw)}
Return JSON: {"amount":"<decimal string like 420.00 or null>","merchant":"<string>","type":"expense|income|transfer|refund","payment_method":"<valid method>","category_slug":"<slug>","local_date":"YYYY-MM-DD","notes":"<short note>","confidence":"high|medium|low"}`
    );
    if (parsed && parsed.amount && !Number.isNaN(Number(parsed.amount))) {
      try {
        const amountPaise = toPaise(String(parsed.amount));
        const cat = categories.find((c) => c.slug === parsed.category_slug) || categories.find((c) => c.slug === 'uncategorized');
        return {
          amountPaise,
          amountRupees: (amountPaise / 100).toFixed(2),
          merchant: String(parsed.merchant || 'Unknown Merchant').slice(0, 100),
          type: ['expense', 'income', 'transfer', 'refund'].includes(parsed.type) ? parsed.type : 'expense',
          paymentMethod: parsed.payment_method || 'PhonePe UPI',
          categoryId: cat?.id || null,
          categorySlug: cat?.slug || 'uncategorized',
          localDate: normalizeLocalDate(parsed.local_date, todayLocalDate) || todayLocalDate,
          notes: String(parsed.notes || raw).slice(0, 200),
          confidence: parsed.confidence || 'medium',
          parsedBy: 'gemini_ai'
        };
      } catch {
        // fall through to deterministic parser
      }
    }
  }

  // Deterministic regex fallback for Indian UPI/PhonePe/plain notes
  const amtMatch = raw.match(/(?:rs\.?|inr|₹)\s*([0-9,]+(?:\.[0-9]{1,2})?)/i) || raw.match(/\b([0-9,]+(?:\.[0-9]{1,2})?)\b/);
  if (!amtMatch) {
    throw new Error('Could not find a rupee amount in that text. Please include an amount like "Rs 420" or "₹250".');
  }
  const amountPaise = toPaise(amtMatch[1]);
  const isIncome = /\b(received|credited|salary|income|got from)\b/i.test(raw);
  const isRefund = /\b(refund|reversed|cashback|reversal)\b/i.test(raw);
  const isTransfer = /\b(self transfer|own account|transferred to own)\b/i.test(raw);
  const type = isTransfer ? 'transfer' : isRefund ? 'refund' : isIncome ? 'income' : 'expense';

  let paymentMethod = 'PhonePe UPI';
  if (/gpay|google pay|paytm|bhim|upi/i.test(raw) && !/phonepe/i.test(raw)) paymentMethod = 'Other UPI';
  else if (/credit card/i.test(raw)) paymentMethod = 'Credit Card';
  else if (/debit card/i.test(raw)) paymentMethod = 'Debit Card';
  else if (/cash/i.test(raw)) paymentMethod = 'Cash';
  else if (/neft|imps|rtgs|bank/i.test(raw)) paymentMethod = 'Bank Transfer';

  const merchantMatch = raw.match(/(?:to|at|from)\s+([A-Za-z0-9 &._-]{2,40}?)(?:\s+(?:via|using|on|for|through)\b|$)/i);
  const merchant = merchantMatch ? merchantMatch[1].trim() : 'Quick Entry';

  const catSuggestion = await suggestCategory({ userId, merchant, description: raw, type, paymentMethod });

  return {
    amountPaise,
    amountRupees: (amountPaise / 100).toFixed(2),
    merchant,
    type,
    paymentMethod,
    categoryId: catSuggestion.categoryId,
    categorySlug: catSuggestion.slug,
    localDate: todayLocalDate,
    notes: raw.slice(0, 200),
    confidence: catSuggestion.confidence,
    parsedBy: 'rule_parser'
  };
}

function formatDayBreakdown(dayInfo, label) {
  if (!dayInfo) return `${label}: ₹0.00 recorded.`;
  const expItems = (dayInfo.items || []).filter((it) => it.type === 'expense');
  if (expItems.length === 0 && !dayInfo.spentPaise) {
    return `You had ₹0.00 in recorded expenses ${label.toLowerCase()} (${dayInfo.date}).`;
  }
  const lines = expItems.slice(0, 5).map((it) => `• ${it.merchant}: ${it.amount} (${it.category})`).join('\n');
  return `${label} (${dayInfo.date}) you spent ${dayInfo.spent} across ${expItems.length} expense(s)${lines ? `:\n${lines}` : '.'}`;
}

function answerQuestionDeterministically(q, summary) {
  const lower = q.toLowerCase();
  const fmt = (p) => formatINR(Number(p) || 0, summary.locale || 'en-IN', summary.currency || 'INR');

  // 1. Yesterday
  if (/\byesterday\b/.test(lower)) {
    return formatDayBreakdown(summary.yesterday, 'Yesterday');
  }

  // 2. Today
  if (/\btoday\b|\bspent today\b/.test(lower) && !/\bbudget\b/.test(lower)) {
    const base = formatDayBreakdown(summary.today, 'Today');
    if (summary.dailyBudgetPaise > 0) {
      const rem = summary.dailyBudgetRemainingPaise;
      return `${base}\nDaily budget: ${summary.dailyBudget} (${rem < 0 ? `${fmt(Math.abs(rem))} over` : `${fmt(rem)} remaining`}).`;
    }
    return base;
  }

  // 3. Specific YYYY-MM-DD or "19 dec" / "dec 19"
  const isoMatch = lower.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (isoMatch) {
    const hit = (summary.byDay || []).find((d) => d.date === isoMatch[1]);
    return formatDayBreakdown(hit || { date: isoMatch[1], spentPaise: 0, spent: fmt(0), items: [] }, `On ${isoMatch[1]}`);
  }
  const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const dm = lower.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/)
    || lower.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s*(\d{1,2})(?:st|nd|rd|th)?\b/);
  if (dm) {
    const isNumFirst = /^\d/.test(dm[1]);
    const dayNum = String(Number(isNumFirst ? dm[1] : dm[2])).padStart(2, '0');
    const monIdx = monthNames.indexOf((isNumFirst ? dm[2] : dm[1]).slice(0, 3));
    const yr = (summary.todayDate || '2026-12-21').slice(0, 4);
    if (monIdx >= 0) {
      const target = `${yr}-${String(monIdx + 1).padStart(2, '0')}-${dayNum}`;
      const hit = (summary.byDay || []).find((d) => d.date === target);
      return formatDayBreakdown(hit || { date: target, spentPaise: 0, spent: fmt(0), items: [] }, `On ${target}`);
    }
  }

  // 4. This week / last 7 days
  if (/\b(week|7\s*days|seven days|weekly)\b/.test(lower)) {
    return `In the last 7 days (${summary.weekStart} to ${summary.todayDate}), your net spending is ${summary.weekSpent}.`;
  }

  // 5. Last month / previous month
  if (/\b(last month|previous month|prev month)\b/.test(lower)) {
    return `Last month (${summary.prevMonthKey}), you spent ${summary.prevMonthSpent}. This month (${summary.monthKey}) is ${summary.monthSpent}.`;
  }

  // 6. Upcoming bills / recurring
  if (/\b(upcoming|bill|bills|due|recurring|subscription|rent due|emi)\b/.test(lower)) {
    const bills = summary.upcomingBills || [];
    if (!bills.length) return 'You have no upcoming recurring bills scheduled yet. Add them under Upcoming.';
    return `Upcoming bills:\n${bills.slice(0, 5).map((b) => `• ${b.title}: ${b.amount} (due ${b.dueDate}, ${b.cadence})`).join('\n')}`;
  }

  // 7. Daily or Monthly budget
  if (/\bdaily budget\b|\btoday'?s budget\b|\bdaily limit\b/.test(lower)) {
    if (!summary.dailyBudgetPaise) return 'No daily budget is set yet. Set one independently under Budgets.';
    const rem = summary.dailyBudgetRemainingPaise;
    return `Daily budget: ${summary.dailyBudget}\nSpent today: ${summary.today?.spent || fmt(0)} (${summary.dailyBudgetUsedPercent}%)\n${rem < 0 ? `Over by ${fmt(Math.abs(rem))}.` : `Remaining: ${fmt(rem)}.`}`;
  }
  if (/\b(budget|remaining|left|limit)\b/.test(lower)) {
    const parts = [];
    if (summary.overallBudgetPaise > 0) {
      parts.push(`Monthly (${summary.monthKey}): ${summary.monthSpent} of ${summary.overallBudget} (${summary.budgetUsedPercent}% used, ${summary.budgetRemainingPaise < 0 ? `${fmt(Math.abs(summary.budgetRemainingPaise))} over` : `${summary.budgetRemaining} left`}).`);
    } else {
      parts.push('No monthly budget set.');
    }
    if (summary.dailyBudgetPaise > 0) {
      parts.push(`Daily (${summary.todayDate}): ${summary.today?.spent || fmt(0)} of ${summary.dailyBudget} (${summary.dailyBudgetUsedPercent}% used, ${summary.dailyBudgetRemainingPaise < 0 ? `${fmt(Math.abs(summary.dailyBudgetRemainingPaise))} over` : `${summary.dailyBudgetRemaining} left`}).`);
    }
    return parts.join('\n');
  }

  // 8. Income / cash flow
  if (/\b(income|salary|earn|earned|received|cash flow|balance)\b/.test(lower)) {
    return `For ${summary.monthKey}: Income is ${summary.monthIncome}, Spending is ${summary.monthSpent}, and Net Cash Flow is ${summary.netCashFlow}.`;
  }

  // 9. Largest / biggest expenses / spikes
  if (/\b(largest|biggest|highest|max|spike|unusual|most expensive)\b/.test(lower)) {
    const list = summary.largestTransactions || [];
    if (!list.length) return `No expenses recorded yet for ${summary.monthKey}.`;
    return `Largest expenses in ${summary.monthKey}:\n${list.slice(0, 5).map((t) => `• ${t.merchant}: ${t.amount} (${t.date}, ${t.category})`).join('\n')}`;
  }

  // 10. Specific merchant match
  const matchedMerch = (summary.topMerchants || []).find((m) => m.merchant && m.merchant.length >= 3 && lower.includes(m.merchant.toLowerCase()));
  if (matchedMerch) {
    return `In ${summary.monthKey}, you spent ${matchedMerch.total} at ${matchedMerch.merchant} across ${matchedMerch.count} transaction(s).`;
  }

  // 11. Top merchants
  if (/\b(merchant|merchants|payee|where did i spend|shops|stores)\b/.test(lower)) {
    const list = summary.topMerchants || [];
    if (!list.length) return `No merchant spending recorded in ${summary.monthKey}.`;
    return `Top merchants in ${summary.monthKey}:\n${list.slice(0, 5).map((m, i) => `${i + 1}. ${m.merchant}: ${m.total} (${m.count}x)`).join('\n')}`;
  }

  // 12. Specific category match (or "food", "rent", etc.)
  const matchedCat = (summary.topCategories || []).find((c) => {
    const cname = String(c.name || '').toLowerCase();
    return cname.split(/[\s&/]+/).some((tok) => tok.length >= 3 && lower.includes(tok));
  });
  if (matchedCat) {
    return `In ${summary.monthKey}, you spent ${matchedCat.total} on ${matchedCat.name} (${matchedCat.sharePercent}% of total, ${matchedCat.count} entries).`;
  }
  if (/\b(category|categories|breakdown)\b/.test(lower)) {
    const list = summary.topCategories || [];
    if (!list.length) return `No category spend recorded in ${summary.monthKey}.`;
    return `Top categories in ${summary.monthKey}:\n${list.slice(0, 6).map((c) => `• ${c.name}: ${c.total} (${c.sharePercent}%)`).join('\n')}`;
  }

  // 13. Payment methods
  if (/\b(upi|phonepe|card|cash|payment method|how did i pay)\b/.test(lower)) {
    const list = summary.paymentMethods || [];
    if (!list.length) return `No payment method data in ${summary.monthKey}.`;
    return `Spending by payment method (${summary.monthKey}):\n${list.map((pm) => `• ${pm.method}: ${pm.total}`).join('\n')}`;
  }

  // 14. Needs review / duplicates
  if (/\b(review|duplicate|flag|flagged|verify)\b/.test(lower)) {
    const nr = Number(summary.reconciliationCounts?.needs_review || 0);
    const dup = Number(summary.reconciliationCounts?.possible_duplicate || 0);
    return `You currently have ${nr} item(s) needing review and ${dup} possible duplicate(s) in ${summary.monthKey}.`;
  }

  // 15. General concise overview
  const topCat = summary.topCategories?.[0];
  return `Snapshot for ${summary.monthKey}:\n• Today (${summary.todayDate}): ${summary.today?.spent || fmt(0)}\n• Yesterday (${summary.yesterdayDate}): ${summary.yesterday?.spent || fmt(0)}\n• Month spent: ${summary.monthSpent} (${summary.txCount || 0} entries)\n• Income: ${summary.monthIncome}${topCat ? `\n• Top category: ${topCat.name} (${topCat.total})` : ''}`;
}

async function askMoneyAssistant({ question, summary }) {
  const q = String(question || '').trim();
  if (!q) throw new Error('Question is required');

  // Guardrail: Refuse investment, tax, or credit advice per spec Section D
  if (/\b(stock|mutual fund pick|crypto|which share|tax saving|itr|credit card apply|loan|invest in)\b/i.test(q)) {
    return {
      answer:
        'PaisaPilot is a spending tracker and money-organization tool. I can summarize your persisted expenses, category spikes, budgets, and reconciliation gaps, but I do not provide investment, tax, or credit advice.',
      source: 'policy_guardrail'
    };
  }

  if (isGeminiConfigured()) {
    const prompt = `You are PaisaPilot Assistant, a precise, calm personal spending analyst in India.
Strict accuracy rules:
- Use ONLY the pre-formatted INR strings in the JSON below (do NOT divide or convert paise — always use fields like "spent", "amount", "total", "monthSpent", "dailyBudget", etc.).
- Answer the EXACT timeframe or entity the user asked about:
  * "yesterday" -> use summary.yesterday (${summary.yesterdayDate})
  * "today" -> use summary.today (${summary.todayDate})
  * specific date -> look up in summary.byDay
  * "last 7 days"/"week" -> use summary.weekSpent
  * "last month" -> use summary.prevMonthSpent
  * "daily budget" -> use summary.dailyBudget / dailyBudgetRemaining
  * "monthly budget" -> use summary.overallBudget / budgetRemaining
  * "upcoming"/"bills" -> use summary.upcomingBills
- If the requested day/category has ₹0.00 or 0 items, say ₹0.00 clearly — NEVER substitute the monthly total!
- Do NOT give investment, tax, or credit advice.
- Keep your answer crisp (1-4 short lines or bullets).

Persisted Ledger Snapshot (use formatted strings verbatim):
${JSON.stringify({
  todayDate: summary.todayDate,
  yesterdayDate: summary.yesterdayDate,
  monthKey: summary.monthKey,
  prevMonthKey: summary.prevMonthKey,
  today: { date: summary.today?.date, spent: summary.today?.spent, txCount: summary.today?.txCount, items: summary.today?.items?.map((i) => ({ merchant: i.merchant, amount: i.amount, type: i.type, category: i.category })) },
  yesterday: { date: summary.yesterday?.date, spent: summary.yesterday?.spent, txCount: summary.yesterday?.txCount, items: summary.yesterday?.items?.map((i) => ({ merchant: i.merchant, amount: i.amount, type: i.type, category: i.category })) },
  weekSpent: summary.weekSpent,
  monthSpent: summary.monthSpent,
  monthIncome: summary.monthIncome,
  netCashFlow: summary.netCashFlow,
  prevMonthSpent: summary.prevMonthSpent,
  monthlyBudget: { limit: summary.overallBudget, remaining: summary.budgetRemaining, usedPercent: summary.budgetUsedPercent },
  dailyBudget: { limit: summary.dailyBudget, remaining: summary.dailyBudgetRemaining, usedPercent: summary.dailyBudgetUsedPercent },
  categories: (summary.topCategories || []).map((c) => ({ name: c.name, total: c.total, count: c.count, sharePercent: c.sharePercent })),
  merchants: (summary.topMerchants || []).map((m) => ({ merchant: m.merchant, total: m.total, count: m.count })),
  paymentMethods: (summary.paymentMethods || []).map((pm) => ({ method: pm.method, total: pm.total })),
  largestTransactions: (summary.largestTransactions || []).map((t) => ({ merchant: t.merchant, date: t.date, amount: t.amount, category: t.category })),
  upcomingBills: (summary.upcomingBills || []).map((b) => ({ title: b.title, dueDate: b.dueDate, amount: b.amount, cadence: b.cadence })),
  byDay: (summary.byDay || []).slice(0, 14).map((d) => ({ date: d.date, spent: d.spent, txCount: d.txCount, items: d.items?.slice(0, 4).map((i) => ({ merchant: i.merchant, amount: i.amount, type: i.type })) }))
})}

User Question: ${JSON.stringify(q)}`;

    const text = await callGeminiText(prompt);
    if (text) {
      return { answer: text.trim(), source: 'gemini_ai' };
    }
  }

  return {
    answer: answerQuestionDeterministically(q, summary),
    source: 'ledger_answer'
  };
}

async function normalizeParsedPaymentItem(item, { userId, categories, defaultCat, filename, todayLocalDate }) {
  if (!item || item.amount === undefined || item.amount === null || item.amount === '') return null;
  const cleanedAmt = String(item.amount).replace(/[₹,\s]/g, '').replace(/^(?:rs\.?|inr)/i, '');
  if (!cleanedAmt || Number.isNaN(Number(cleanedAmt)) || Number(cleanedAmt) <= 0) return null;

  const amountPaise = toPaise(cleanedAmt);
  const merchant = String(item.merchant || 'Scanned Payment').trim().slice(0, 100) || 'Scanned Payment';
  const type = ['expense', 'income', 'transfer', 'refund'].includes(item.type) ? item.type : 'expense';
  const paymentMethod = item.payment_method || item.paymentMethod || 'Other UPI';
  const rawCatName = String(item.category_name || '').trim();
  const rawCatSlug = String(item.category_slug || '').trim().toLowerCase();

  let cat = categories.find(
    (c) =>
      (rawCatSlug && c.slug === rawCatSlug) ||
      (rawCatName && c.name.toLowerCase() === rawCatName.toLowerCase())
  ) || null;
  let autoCreatedCategory = false;

  if (!cat) {
    const candidateName = rawCatName || (rawCatSlug && !['uncategorized', 'other', 'unknown', 'none'].includes(rawCatSlug)
      ? rawCatSlug.replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase())
      : '');
    if (candidateName && !['uncategorized', 'other', 'unknown', 'none'].includes(candidateName.toLowerCase())) {
      const catKind = type === 'income' ? 'income' : type === 'transfer' ? 'transfer' : 'expense';
      const ensured = await ensureOrCreateCategory(userId, { name: candidateName, slug: rawCatSlug || null, kind: catKind });
      if (ensured?.category) {
        cat = ensured.category;
        autoCreatedCategory = Boolean(ensured.created);
        if (!categories.some((existing) => existing.id === cat.id)) {
          categories.push(cat);
        }
      }
    }
  }

  if (!cat) {
    const suggested = await suggestCategory({ userId, merchant, description: item.notes || '', type, paymentMethod });
    cat = categories.find((c) => c.id === suggested.categoryId) || defaultCat;
  }

  const normalizedDate = normalizeLocalDate(item.local_date, todayLocalDate);

  return {
    detected: item.detected !== false,
    amountPaise,
    amountRupees: (amountPaise / 100).toFixed(2),
    merchant,
    type,
    paymentMethod,
    categoryId: cat?.id || null,
    categorySlug: cat?.slug || 'uncategorized',
    categoryName: cat?.name || 'Uncategorized',
    autoCreatedCategory,
    localDate: normalizedDate || todayLocalDate,
    dateMissing: !normalizedDate,
    reference: String(item.reference || '').trim().slice(0, 80),
    notes: String(item.notes || `Uploaded image: ${filename}`).trim().slice(0, 200),
    confidence: item.confidence || 'high',
    parsedBy: 'gemini_vision'
  };
}

async function parsePaymentImages({ userId, buffer, mimeType, filename = 'receipt.png', todayLocalDate }) {
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('Image buffer is required');
  }
  const categories = await db.query(`SELECT id, slug, name FROM categories WHERE user_id = ?`, [userId]);
  const slugList = categories.map((c) => c.slug).join(', ');
  const defaultCat = categories.find((c) => c.slug === 'uncategorized') || categories[0] || null;

  if (isGeminiConfigured()) {
    const prompt = `Extract ALL payment/transaction entries visible in this payment screenshot, UPI transaction history list (PhonePe/Google Pay/Paytm/bank app), receipt, or bill image.
CRITICAL: If the screenshot shows a list/history with multiple payments, extract EVERY SINGLE visible payment row from top to bottom — do NOT stop at the first payment. Skip failed/declined/pending-cancelled payments only if clearly marked failed; otherwise include all completed debits/credits.
Today's local date is ${todayLocalDate}.
DATE RULE: Read the EXACT date/heading shown for each payment row (e.g., "18 Dec", "18/12/2026", "Yesterday", "2 days ago", or section headers like "18 Dec 2026") and convert it accurately to YYYY-MM-DD relative to today (${todayLocalDate}). NEVER default to today's date if another date is visible. If NO date is visible for a payment, return "" for local_date instead of guessing today.
For Indian apps: "Paid to X" / "-₹..." / "Debited" = expense; "Received from X" / "+₹..." / "Credited" = income; "Refund" / "Cashback" = refund; "Self transfer" / own bank transfer = transfer.
Valid types: expense, income, transfer, refund.
Valid payment_method: PhonePe UPI, Other UPI, Debit Card, Credit Card, Cash, Bank Transfer, Wallet, Other.
Existing user categories: [${slugList}].
If an existing category fits well, set category_slug to it and category_name to its name. If a payment clearly belongs to a more specific missing category (e.g. "Fuel", "Coffee & Snacks", "Gym & Fitness", "Pet Care", "Electronics", "Pharmacy"), provide a concise 1-3 word category_name and its snake_case category_slug so it can be auto-added.
Filename hint: ${JSON.stringify(filename)}
Return strictly JSON:
{"detected":true|false,"payments":[{"amount":"<decimal string like 420.00>","merchant":"<merchant or payee name>","type":"expense|income|transfer|refund","payment_method":"<valid method>","category_slug":"<slug>","category_name":"<human readable category name>","local_date":"YYYY-MM-DD","reference":"<UTR or transaction reference id or empty string>","notes":"<short 3-8 word summary>","confidence":"high|medium|low"}]}`;

    const parsed = await callGeminiJson(prompt, [
      {
        inlineData: {
          mimeType,
          data: buffer.toString('base64')
        }
      }
    ]);

    const rawList = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.payments)
        ? parsed.payments
        : Array.isArray(parsed?.transactions)
          ? parsed.transactions
          : parsed && parsed.amount !== undefined
            ? [parsed]
            : [];

    const drafts = [];
    for (const item of rawList.slice(0, 50)) {
      try {
        const normalized = await normalizeParsedPaymentItem(item, {
          userId,
          categories,
          defaultCat,
          filename,
          todayLocalDate
        });
        if (normalized) drafts.push(normalized);
      } catch (err) {
        logger.warn('Skipped malformed vision payment entry', { error: err.message });
      }
    }

    if (drafts.length > 0) {
      return drafts;
    }
  }

  return [
    {
      detected: false,
      amountPaise: 0,
      amountRupees: '',
      merchant: '',
      type: 'expense',
      paymentMethod: 'Other UPI',
      categoryId: defaultCat?.id || null,
      categorySlug: defaultCat?.slug || 'uncategorized',
      categoryName: defaultCat?.name || 'Uncategorized',
      autoCreatedCategory: false,
      localDate: todayLocalDate,
      reference: '',
      notes: `Uploaded payment image (${filename})`,
      confidence: 'low',
      parsedBy: 'manual_review'
    }
  ];
}

async function parsePaymentImage(args) {
  const drafts = await parsePaymentImages(args);
  return drafts[0];
}

module.exports = {
  isGeminiConfigured,
  getAiStatus,
  suggestCategory,
  parseNaturalLanguageExpense,
  parsePaymentImage,
  parsePaymentImages,
  askMoneyAssistant
};
