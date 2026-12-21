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
    const prompt = `You are PaisaPilot Assistant, a calm, non-judgmental personal spending analyst for a user in India.
Strict rules:
- Use ONLY the persisted numeric facts provided below. Never invent transactions or numbers.
- Format Indian Rupee figures clearly (e.g. ₹1,240.00).
- Do NOT give investment, tax, or credit advice.
- Keep your answer concise (3-5 sentences or bullet points) and cite the exact window/totals used.

Persisted Summary JSON:
${JSON.stringify(summary)}

User Question: ${JSON.stringify(q)}`;

    const text = await callGeminiText(prompt);
    if (text) {
      return { answer: text.trim(), source: 'gemini_ai' };
    }
  }

  // Deterministic grounded fallback
  const spent = formatINR(summary.monthSpentPaise || 0);
  const income = formatINR(summary.monthIncomePaise || 0);
  const topCat = summary.topCategories?.[0];
  const topMerch = summary.topMerchants?.[0];
  return {
    answer: `For ${summary.monthKey}, your persisted spending is ${spent} across ${summary.txCount || 0} transactions, with ${income} in recorded income.${
      topCat ? ` Your top spending category is ${topCat.name} (${formatINR(topCat.totalPaise)}).` : ''
    }${topMerch ? ` Your top merchant is ${topMerch.merchant} (${formatINR(topMerch.totalPaise)}).` : ''}`,
    source: 'deterministic_summary'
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
