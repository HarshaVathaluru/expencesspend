const PDFDocument = require('pdfkit');
const db = require('./db');
const { formatINR } = require('./money');
const { getAnalyticsSummary } = require('./transactions');

function csvEscape(val) {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

async function generateTransactionsCsv(userId, { startDate, endDate }) {
  const rows = await db.query(
    `SELECT t.local_date, t.occurred_at, t.type, t.merchant, t.amount_paise, c.name AS category_name,
            t.payment_method, t.import_source, t.reconciliation_status, t.confidence, t.notes, t.tags_json
     FROM transactions t
     LEFT JOIN categories c ON t.category_id = c.id
     WHERE t.user_id = ? AND t.local_date >= ? AND t.local_date <= ?
     ORDER BY t.local_date DESC, t.occurred_at DESC`,
    [userId, startDate, endDate]
  );

  const header = [
    'Date',
    'TimestampUTC',
    'Type',
    'Merchant',
    'AmountINR',
    'Category',
    'PaymentMethod',
    'ImportSource',
    'ReconciliationStatus',
    'Confidence',
    'Notes',
    'Tags'
  ].join(',');

  const lines = rows.map((r) => [
    r.local_date,
    r.occurred_at,
    r.type,
    r.merchant,
    (r.amount_paise / 100).toFixed(2),
    r.category_name || 'Uncategorized',
    r.payment_method,
    r.import_source,
    r.reconciliation_status,
    r.confidence,
    r.notes || '',
    r.tags_json || '[]'
  ].map(csvEscape).join(','));

  return [header, ...lines].join('\n');
}

function safePdfText(val) {
  // Standard PDFKit Helvetica only supports WinAnsi; strip unsupported symbols (like ₹) safely
  return String(val ?? '')
    .replace(/₹/g, 'INR ')
    .replace(/[^\x20-\x7E\u00A0-\u00FF]/g, ' ')
    .trim();
}

function truncateText(text, maxChars) {
  const s = safePdfText(text);
  return s.length > maxChars ? `${s.slice(0, Math.max(1, maxChars - 1))}…` : s;
}

function validHex(c, fallback = '#0F766E') {
  return /^#[0-9a-fA-F]{6}$/.test(String(c || '')) ? c : fallback;
}

function drawRoundedBar(doc, x, y, width, height, pct, fillColor, trackColor = '#E5E7EB') {
  const r = height / 2;
  doc.save();
  doc.roundedRect(x, y, width, height, r).fill(trackColor);
  const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
  if (clamped > 0) {
    const fw = Math.max(height, (width * clamped) / 100);
    doc.roundedRect(x, y, fw, height, r).fill(fillColor);
  }
  doc.restore();
}

async function generateMonthlyStatementPdfBuffer(userId, { monthKey, startDate, endDate, timezone = 'Asia/Kolkata', locale = 'en-IN', currency = 'INR' }) {
  const user = await db.get(`SELECT name, email FROM users WHERE id = ?`, [userId]);
  const summary = await getAnalyticsSummary(userId, { startDate, endDate, monthKey, timezone });
  const txs = await db.query(
    `SELECT t.local_date, t.type, t.merchant, t.amount_paise, t.payment_method, t.reconciliation_status, c.name AS category_name
     FROM transactions t
     LEFT JOIN categories c ON t.category_id = c.id
     WHERE t.user_id = ? AND t.local_date >= ? AND t.local_date <= ?
     ORDER BY t.local_date DESC, t.occurred_at DESC LIMIT 250`,
    [userId, summary.rangeStart, summary.rangeEnd]
  );

  // Include custom date-range budgets that overlap this statement period
  let customBudgets = [];
  try {
    const cbRows = await db.query(
      `SELECT * FROM custom_budgets WHERE user_id = ? AND start_date <= ? AND end_date >= ? ORDER BY start_date ASC`,
      [userId, summary.rangeEnd, summary.rangeStart]
    );
    for (const cb of cbRows) {
      const agg = await db.get(
        `SELECT
           COALESCE(SUM(CASE WHEN type = 'expense' THEN amount_paise ELSE 0 END), 0) AS exp_paise,
           COALESCE(SUM(CASE WHEN type = 'refund' THEN amount_paise ELSE 0 END), 0) AS ref_paise
         FROM transactions
         WHERE user_id = ? AND local_date >= ? AND local_date <= ?`,
        [userId, cb.start_date, cb.end_date]
      );
      const spentPaise = Math.max(0, Number(agg?.exp_paise || 0) - Number(agg?.ref_paise || 0));
      const limitPaise = Number(cb.limit_paise || 0);
      customBudgets.push({
        name: cb.name,
        startDate: cb.start_date,
        endDate: cb.end_date,
        spentPaise,
        limitPaise,
        pct: limitPaise > 0 ? Math.round((spentPaise / limitPaise) * 1000) / 10 : 0
      });
    }
  } catch {
    customBudgets = [];
  }

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 0,
      bufferPages: true,
      info: {
        Title: `PaisaPilot Statement ${summary.rangeStart} to ${summary.rangeEnd}`,
        Author: 'PaisaPilot'
      }
    });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageW = doc.page.width; // 595.28
    const pageH = doc.page.height; // 841.89
    const padX = 36;
    const contentW = pageW - padX * 2;
    const bottomLimit = pageH - 50;

    const moneyPrefix = currency === 'INR' ? 'INR ' : `${currency} `;
    const fmt = (p) => {
      const s = formatINR(Number(p) || 0, locale, currency);
      return safePdfText(s.replace(/^₹\s*/, moneyPrefix));
    };

    const drawPageHeaderBand = (compact = false) => {
      const h = compact ? 50 : 104;
      // Rich pine-charcoal executive banner
      doc.rect(0, 0, pageW, h).fill('#0D2420');
      // Crisp teal accent line
      doc.rect(0, h, pageW, 3).fill('#14B8A6');

      if (!compact) {
        // Logo monogram
        doc.roundedRect(padX, 26, 36, 36, 9).fill('#14B8A6');
        doc.fillColor('#04201B').font('Helvetica-Bold').fontSize(18)
          .text('P', padX, 34, { width: 36, align: 'center', lineBreak: false });

        // Title & subtitle
        doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(18)
          .text('PaisaPilot', padX + 48, 25, { lineBreak: false });
        doc.fillColor('#99F6E4').font('Helvetica').fontSize(9.5)
          .text('Financial Statement & Spending Report', padX + 48, 47, { lineBreak: false });

        // Account line
        const acctLine = `${safePdfText(user?.name || 'Account Holder')}  •  ${safePdfText(user?.email || '')}`;
        doc.fillColor('#94A3B8').font('Helvetica').fontSize(8)
          .text(acctLine, padX, 78, { width: 320, lineBreak: false });

        // Period badge on right
        const pillW = 190;
        const pillX = pageW - padX - pillW;
        doc.roundedRect(pillX, 28, pillW, 44, 8).fill('#14352F');
        doc.roundedRect(pillX, 28, pillW, 44, 8).lineWidth(0.75).stroke('#1F544A');
        doc.fillColor('#5EEAD4').font('Helvetica-Bold').fontSize(7)
          .text('STATEMENT PERIOD', pillX + 12, 37, { width: pillW - 24, lineBreak: false });
        doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(9.5)
          .text(`${summary.rangeStart}  to  ${summary.rangeEnd}`, pillX + 12, 50, { width: pillW - 24, lineBreak: false });

        doc.fillColor('#94A3B8').font('Helvetica').fontSize(7.5)
          .text(`Timezone: ${safePdfText(timezone)}`, pillX, 78, { width: pillW, align: 'right', lineBreak: false });
      } else {
        doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(11)
          .text('PaisaPilot Statement', padX, 18, { lineBreak: false });
        doc.fillColor('#99F6E4').font('Helvetica').fontSize(8.5)
          .text(`${summary.rangeStart} to ${summary.rangeEnd}  •  Transactions Ledger (cont.)`, pageW - padX - 280, 19, { width: 280, align: 'right', lineBreak: false });
      }
    };

    const drawSectionTitle = (title, yPos, rightNote = '') => {
      doc.fillColor('#101828').font('Helvetica-Bold').fontSize(10.5)
        .text(title, padX, yPos, { lineBreak: false });
      if (rightNote) {
        doc.fillColor('#667085').font('Helvetica').fontSize(8)
          .text(rightNote, pageW - padX - 220, yPos + 1.5, { width: 220, align: 'right', lineBreak: false });
      }
      doc.moveTo(padX, yPos + 15).lineTo(pageW - padX, yPos + 15).lineWidth(0.75).stroke('#E4E7EC');
      return yPos + 24;
    };

    // --- PAGE 1 ---
    drawPageHeaderBand(false);
    let y = 126;

    // 4-Card KPI Strip
    const gap = 10;
    const cardW = (contentW - gap * 3) / 4;
    const cardH = 66;
    const kpis = [
      {
        label: 'NET SPENT',
        value: fmt(summary.netSpentPaise),
        sub: `Prev mo: ${fmt(summary.prevMonthSpentPaise)}`,
        accent: '#DC2626',
        valColor: '#101828'
      },
      {
        label: 'INCOME',
        value: fmt(summary.incomePaise),
        sub: `Refunds netted`,
        accent: '#059669',
        valColor: '#067647'
      },
      {
        label: 'NET CASH FLOW',
        value: `${summary.netCashFlowPaise < 0 ? '-' : ''}${fmt(Math.abs(summary.netCashFlowPaise))}`,
        sub: summary.netCashFlowPaise >= 0 ? 'Positive flow' : 'Net outflow',
        accent: '#0F766E',
        valColor: summary.netCashFlowPaise >= 0 ? '#067647' : '#B42318'
      },
      {
        label: 'TRANSACTIONS',
        value: String(summary.transactionCount),
        sub: `${summary.reconciliationCounts.verified} verified • ${summary.reconciliationCounts.needs_review} review`,
        accent: '#475569',
        valColor: '#101828'
      }
    ];

    kpis.forEach((k, idx) => {
      const cx = padX + idx * (cardW + gap);
      doc.roundedRect(cx, y, cardW, cardH, 8).fill('#F9FAFB');
      doc.roundedRect(cx, y, cardW, cardH, 8).lineWidth(0.75).stroke('#E4E7EC');
      doc.roundedRect(cx + 10, y, cardW - 20, 2.5, 1.5).fill(k.accent);

      doc.fillColor('#667085').font('Helvetica-Bold').fontSize(6.8)
        .text(k.label, cx + 10, y + 12, { width: cardW - 20, lineBreak: false });
      doc.fillColor(k.valColor).font('Helvetica-Bold').fontSize(12)
        .text(k.value, cx + 10, y + 25, { width: cardW - 20, lineBreak: false });
      doc.fillColor('#667085').font('Helvetica').fontSize(6.8)
        .text(k.sub, cx + 10, y + 46, { width: cardW - 20, lineBreak: false });
    });

    y += cardH + 20;

    // --- Budget Snapshot (Period/Monthly + Daily) ---
    const budgetRows = [];
    if (Number(summary.overallBudgetPaise) > 0) {
      const spent = Number(summary.budgetPeriodSpentPaise ?? summary.monthNetSpentPaise ?? summary.netSpentPaise ?? 0);
      const limit = Number(summary.overallBudgetPaise);
      budgetRows.push({
        label: summary.budgetIsCustomPeriod
          ? `Budget (${summary.budgetPeriodStart} to ${summary.budgetPeriodEnd})`
          : `Monthly Budget (${summary.monthKey})`,
        spent,
        limit,
        pct: Number(summary.budgetUsedPercent || 0)
      });
    }
    if (Number(summary.dailyBudgetPaise) > 0) {
      budgetRows.push({
        label: `Daily Budget (${summary.todayDate})`,
        spent: Number(summary.todaySpentPaise || 0),
        limit: Number(summary.dailyBudgetPaise),
        pct: Number(summary.dailyBudgetUsedPercent || 0)
      });
    }
    for (const cb of customBudgets) {
      if (cb.startDate === summary.budgetPeriodStart && cb.endDate === summary.budgetPeriodEnd) continue;
      budgetRows.push({
        label: `${safePdfText(cb.name)} (${cb.startDate} to ${cb.endDate})`,
        spent: cb.spentPaise,
        limit: cb.limitPaise,
        pct: cb.pct
      });
    }

    if (budgetRows.length > 0) {
      y = drawSectionTitle('Budget Tracking', y, 'Configured limits & live usage');
      for (const br of budgetRows.slice(0, 5)) {
        const barColor = br.pct >= 100 ? '#DC2626' : br.pct >= 75 ? '#D97706' : '#0F766E';
        doc.fillColor('#101828').font('Helvetica-Bold').fontSize(8.5)
          .text(truncateText(br.label, 48), padX, y, { width: 290, lineBreak: false });
        const rem = br.limit - br.spent;
        const rightText = `${fmt(br.spent)} / ${fmt(br.limit)}  (${br.pct}%  •  ${rem < 0 ? `${fmt(Math.abs(rem))} over` : `${fmt(rem)} left`})`;
        doc.fillColor(rem < 0 ? '#B42318' : '#475569').font('Helvetica').fontSize(7.8)
          .text(rightText, padX + 240, y + 0.5, { width: contentW - 240, align: 'right', lineBreak: false });
        drawRoundedBar(doc, padX, y + 13, contentW, 5.5, Math.min(100, br.pct), barColor, '#EAECF0');
        y += 26;
      }
      y += 6;
    }

    // --- Two-Column Analytics: Category Breakdown | Top Merchants & Payment Methods ---
    const colGap = 20;
    const leftW = Math.round(contentW * 0.56);
    const rightX = padX + leftW + colGap;
    const rightW = contentW - leftW - colGap;

    const sectionTop = y;
    doc.fillColor('#101828').font('Helvetica-Bold').fontSize(10.5)
      .text('Spending by Category', padX, sectionTop, { lineBreak: false });
    doc.moveTo(padX, sectionTop + 15).lineTo(padX + leftW, sectionTop + 15).lineWidth(0.75).stroke('#E4E7EC');

    let leftY = sectionTop + 24;
    const topCats = (summary.categories || []).slice(0, 7);
    const maxCat = Math.max(...topCats.map((c) => Number(c.totalPaise) || 0), 1);
    if (topCats.length === 0) {
      doc.fillColor('#667085').font('Helvetica').fontSize(8.5)
        .text('No expenses recorded in this period.', padX, leftY);
      leftY += 18;
    } else {
      for (const c of topCats) {
        const pctWidth = Math.max(4, ((Number(c.totalPaise) || 0) / maxCat) * 100);
        const colHex = validHex(c.color, '#0F766E');
        doc.circle(padX + 4, leftY + 4.5, 3).fill(colHex);
        doc.fillColor('#1F2937').font('Helvetica-Bold').fontSize(8.2)
          .text(truncateText(c.name, 26), padX + 12, leftY, { width: 140, lineBreak: false });
        doc.fillColor('#667085').font('Helvetica').fontSize(7.5)
          .text(`${c.sharePercent}%`, padX + 145, leftY + 0.5, { width: 38, align: 'right', lineBreak: false });
        doc.fillColor('#101828').font('Helvetica-Bold').fontSize(8.2)
          .text(fmt(c.totalPaise), padX + leftW - 95, leftY, { width: 95, align: 'right', lineBreak: false });
        drawRoundedBar(doc, padX + 12, leftY + 12, leftW - 12, 4.5, pctWidth, colHex, '#EEF2F6');
        leftY += 23;
      }
    }

    // Right column: Top Merchants + Payment Methods
    doc.fillColor('#101828').font('Helvetica-Bold').fontSize(10.5)
      .text('Top Merchants', rightX, sectionTop, { lineBreak: false });
    doc.moveTo(rightX, sectionTop + 15).lineTo(rightX + rightW, sectionTop + 15).lineWidth(0.75).stroke('#E4E7EC');

    let rightY = sectionTop + 24;
    const topMerch = (summary.topMerchants || []).slice(0, 5);
    if (topMerch.length === 0) {
      doc.fillColor('#667085').font('Helvetica').fontSize(8.5).text('No merchants recorded.', rightX, rightY);
      rightY += 16;
    } else {
      for (const m of topMerch) {
        doc.fillColor('#344054').font('Helvetica').fontSize(8)
          .text(truncateText(`${m.merchant} (${m.count}x)`, 22), rightX, rightY, { width: rightW - 82, lineBreak: false });
        doc.fillColor('#101828').font('Helvetica-Bold').fontSize(8)
          .text(fmt(m.totalPaise), rightX + rightW - 82, rightY, { width: 82, align: 'right', lineBreak: false });
        doc.moveTo(rightX, rightY + 12.5).lineTo(rightX + rightW, rightY + 12.5).lineWidth(0.4).stroke('#EAECF0');
        rightY += 16.5;
      }
    }

    rightY += 10;
    doc.fillColor('#101828').font('Helvetica-Bold').fontSize(9.5)
      .text('Payment Methods', rightX, rightY, { lineBreak: false });
    doc.moveTo(rightX, rightY + 13).lineTo(rightX + rightW, rightY + 13).lineWidth(0.75).stroke('#E4E7EC');
    rightY += 20;
    const methods = (summary.paymentMethods || []).slice(0, 4);
    if (methods.length === 0) {
      doc.fillColor('#667085').font('Helvetica').fontSize(8).text('No payment data.', rightX, rightY);
      rightY += 14;
    } else {
      for (const pm of methods) {
        doc.fillColor('#344054').font('Helvetica').fontSize(8)
          .text(truncateText(pm.method, 18), rightX, rightY, { width: rightW - 82, lineBreak: false });
        doc.fillColor('#101828').font('Helvetica-Bold').fontSize(8)
          .text(fmt(pm.totalPaise), rightX + rightW - 82, rightY, { width: 82, align: 'right', lineBreak: false });
        rightY += 14.5;
      }
    }

    y = Math.max(leftY, rightY) + 18;

    // --- Transactions Ledger Table ---
    const colDefs = [
      { key: 'date', label: 'DATE', x: padX + 6, w: 62, align: 'left' },
      { key: 'merchant', label: 'MERCHANT', x: padX + 70, w: 145, align: 'left' },
      { key: 'category', label: 'CATEGORY', x: padX + 218, w: 96, align: 'left' },
      { key: 'method', label: 'METHOD', x: padX + 316, w: 72, align: 'left' },
      { key: 'status', label: 'STATUS', x: padX + 390, w: 58, align: 'left' },
      { key: 'amount', label: 'AMOUNT', x: padX + 448, w: contentW - 454, align: 'right' }
    ];

    const drawTableHeader = () => {
      doc.roundedRect(padX, y, contentW, 20, 4).fill('#F2F4F7');
      doc.fillColor('#475569').font('Helvetica-Bold').fontSize(7);
      for (const c of colDefs) {
        doc.text(c.label, c.x, y + 6.5, { width: c.w, align: c.align, lineBreak: false });
      }
      y += 22;
    };

    if (y > bottomLimit - 80) {
      doc.addPage();
      drawPageHeaderBand(true);
      y = 72;
    }

    y = drawSectionTitle('Transactions Ledger', y, `${txs.length} entry(s)${txs.length >= 250 ? ' (latest 250)' : ''}`);
    drawTableHeader();

    if (txs.length === 0) {
      doc.fillColor('#667085').font('Helvetica').fontSize(8.5)
        .text('No transactions recorded in this date range.', padX + 6, y + 8);
    } else {
      txs.forEach((t, i) => {
        if (y + 20 > bottomLimit) {
          doc.addPage();
          drawPageHeaderBand(true);
          y = 68;
          drawTableHeader();
        }

        if (i % 2 === 1) {
          doc.rect(padX, y, contentW, 19).fill('#F9FAFB');
        }
        const isCredit = t.type === 'income' || t.type === 'refund';
        const isTransfer = t.type === 'transfer';
        const amtText = `${isCredit ? '+ ' : isTransfer ? '~ ' : ''}${fmt(t.amount_paise)}`;
        const stRaw = String(t.reconciliation_status || 'verified').toLowerCase();
        const stLabel = stRaw === 'possible_duplicate' ? 'Duplicate' : stRaw === 'needs_review' ? 'Review' : stRaw === 'captured' ? 'Captured' : 'Verified';
        const stColor = stRaw === 'possible_duplicate' ? '#B42318' : stRaw === 'needs_review' ? '#B54708' : stRaw === 'captured' ? '#0F766E' : '#067647';

        doc.fillColor('#667085').font('Helvetica').fontSize(7.5)
          .text(safePdfText(t.local_date), colDefs[0].x, y + 5.5, { width: colDefs[0].w, lineBreak: false });
        doc.fillColor('#101828').font('Helvetica-Bold').fontSize(7.6)
          .text(truncateText(t.merchant, 26), colDefs[1].x, y + 5.5, { width: colDefs[1].w, lineBreak: false });
        doc.fillColor('#344054').font('Helvetica').fontSize(7.4)
          .text(truncateText(t.category_name || 'Uncategorized', 18), colDefs[2].x, y + 5.5, { width: colDefs[2].w, lineBreak: false });
        doc.fillColor('#667085').font('Helvetica').fontSize(7.2)
          .text(truncateText(t.payment_method, 13), colDefs[3].x, y + 5.5, { width: colDefs[3].w, lineBreak: false });
        doc.fillColor(stColor).font('Helvetica-Bold').fontSize(6.9)
          .text(stLabel, colDefs[4].x, y + 5.8, { width: colDefs[4].w, lineBreak: false });
        doc.fillColor(isCredit ? '#067647' : isTransfer ? '#667085' : '#101828').font('Helvetica-Bold').fontSize(7.6)
          .text(amtText, colDefs[5].x, y + 5.5, { width: colDefs[5].w, align: 'right', lineBreak: false });

        doc.moveTo(padX, y + 19).lineTo(pageW - padX, y + 19).lineWidth(0.35).stroke('#EAECF0');
        y += 19;
      });
    }

    // --- Add Page Footers (Page X of Y) ---
    const range = doc.bufferedPageRange();
    const generatedAt = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      const fy = pageH - 34;
      doc.moveTo(padX, fy - 8).lineTo(pageW - padX, fy - 8).lineWidth(0.5).stroke('#E4E7EC');
      doc.fillColor('#98A2B3').font('Helvetica').fontSize(7)
        .text(`Generated by PaisaPilot  •  ${generatedAt}  •  Private statement (account numbers & UPI PINs omitted)`, padX, fy, { width: contentW - 80, lineBreak: false });
      doc.fillColor('#667085').font('Helvetica-Bold').fontSize(7)
        .text(`Page ${i + 1} of ${range.count}`, pageW - padX - 80, fy, { width: 80, align: 'right', lineBreak: false });
    }

    doc.end();
  });
}

async function exportAllUserDataJson(userId) {
  const user = await db.get(`SELECT id, email, name, created_at FROM users WHERE id = ?`, [userId]);
  const settings = await db.get(`SELECT * FROM user_settings WHERE user_id = ?`, [userId]);
  if (settings) delete settings.email_verification_code;
  const categories = await db.query(`SELECT * FROM categories WHERE user_id = ?`, [userId]);
  const transactions = await db.query(`SELECT * FROM transactions WHERE user_id = ? ORDER BY local_date DESC`, [userId]);
  const budgets = await db.query(`SELECT * FROM budgets WHERE user_id = ?`, [userId]);
  const goals = await db.query(`SELECT * FROM savings_goals WHERE user_id = ?`, [userId]);
  const recurring = await db.query(`SELECT * FROM recurring_rules WHERE user_id = ?`, [userId]);
  const rules = await db.query(`SELECT * FROM merchant_category_rules WHERE user_id = ?`, [userId]);

  let customBudgets = [];
  try {
    customBudgets = await db.query(`SELECT * FROM custom_budgets WHERE user_id = ? ORDER BY start_date DESC`, [userId]);
  } catch {
    customBudgets = [];
  }

  return {
    exportedAt: new Date().toISOString(),
    user,
    settings,
    categories,
    transactions,
    budgets,
    customBudgets,
    savingsGoals: goals,
    recurringRules: recurring,
    merchantRules: rules
  };
}

module.exports = {
  generateTransactionsCsv,
  generateMonthlyStatementPdfBuffer,
  exportAllUserDataJson
};
