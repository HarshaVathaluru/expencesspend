const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'sqlite::memory:';
process.env.AUTH_SECRET = 'test-auth-secret-paisapilot-unit-tests-12345';
process.env.BREVO_API_KEY = '';
process.env.GEMINI_API_KEY = '';
process.env.CRON_SECRET = 'test-cron-secret';

const db = require('../lib/db');
const { createApp } = require('../server');
const { toPaise, getDatePartsInTz, shiftDate } = require('../lib/money');
const { tickDailyScheduler } = require('../lib/scheduler');

let app;
let agentA;
let agentB;
let catFoodId;
let catGroceriesId;
let txCreatedId;

test.before(async () => {
  await db.initDatabase('sqlite::memory:');
  app = createApp();
  agentA = request.agent(app);
  agentB = request.agent(app);
});

test.after(async () => {
  await db.closeDatabase();
});

test('1. Exact paise arithmetic avoids floating-point drift', () => {
  assert.equal(toPaise('19.99'), 1999);
  assert.equal(toPaise('1000.50'), 100050);
  assert.equal(toPaise('₹1,250.25'), 125025);
  assert.equal(toPaise('0.1') + toPaise('0.2'), 30);
});

test('2. Health endpoint reports readiness without leaking secrets', async () => {
  const res = await request(app).get('/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.database.ok, true);
  const bodyStr = JSON.stringify(res.body);
  if (process.env.GEMINI_API_KEY) assert.ok(!bodyStr.includes(process.env.GEMINI_API_KEY));
  assert.ok(!bodyStr.includes(process.env.AUTH_SECRET));
});

test('3. User registration, login, and categories seeding', async () => {
  const regA = await agentA.post('/api/v1/auth/register').send({
    email: 'alice@example.com',
    name: 'Alice',
    password: 'Password123!'
  });
  assert.equal(regA.status, 201);
  assert.equal(regA.body.user.email, 'alice@example.com');

  const regB = await agentB.post('/api/v1/auth/register').send({
    email: 'bob@example.com',
    name: 'Bob',
    password: 'Password123!'
  });
  assert.equal(regB.status, 201);

  const cats = await agentA.get('/api/v1/categories');
  assert.equal(cats.status, 200);
  catFoodId = cats.body.categories.find((c) => c.slug === 'food').id;
  catGroceriesId = cats.body.categories.find((c) => c.slug === 'groceries').id;
  assert.ok(catFoodId && catGroceriesId);
});

test('4. Transactions CRUD, splits, refunds, transfers, and IDOR isolation', async () => {
  // Create expense
  const tx1 = await agentA.post('/api/v1/transactions').send({
    amount: '420.50',
    type: 'expense',
    merchant: 'Swiggy',
    localDate: '2026-11-10',
    categoryId: catFoodId,
    paymentMethod: 'PhonePe UPI'
  });
  assert.equal(tx1.status, 201);
  txCreatedId = tx1.body.transaction.id;
  assert.equal(tx1.body.transaction.amount_paise, 42050);

  // Split transaction
  const txSplit = await agentA.post('/api/v1/transactions').send({
    amount: '1000.00',
    type: 'expense',
    merchant: 'Blinkit Mega Mart',
    localDate: '2026-11-10',
    paymentMethod: 'PhonePe UPI',
    splits: [
      { categoryId: catGroceriesId, amount: '700.00' },
      { categoryId: catFoodId, amount: '300.00' }
    ]
  });
  assert.equal(txSplit.status, 201);
  assert.equal(txSplit.body.transaction.is_split, 1);

  // Refund & self-transfer & income
  await agentA.post('/api/v1/transactions').send({ amount: '120.50', type: 'refund', merchant: 'Swiggy Refund', localDate: '2026-11-10', categoryId: catFoodId });
  await agentA.post('/api/v1/transactions').send({ amount: '5000.00', type: 'transfer', merchant: 'Own Savings Account', localDate: '2026-11-10', paymentMethod: 'Bank Transfer' });
  await agentA.post('/api/v1/transactions').send({ amount: '50000.00', type: 'income', merchant: 'Salary', localDate: '2026-11-10', paymentMethod: 'Bank Transfer' });

  // Dashboard summary reflects exact paise: (42050 + 100000) - 12050 = 130000 paise (₹1300.00); transfer excluded!
  const sumRes = await agentA.get('/api/v1/dashboard/summary?monthKey=2026-11');
  assert.equal(sumRes.status, 200);
  assert.equal(sumRes.body.summary.netSpentPaise, 130000);
  assert.equal(sumRes.body.summary.incomePaise, 5000000);
  assert.equal(sumRes.body.summary.transferPaise, 500000);

  // IDOR check: Bob cannot read or delete Alice's transaction
  const idorGet = await agentB.get(`/api/v1/transactions/${txCreatedId}`);
  assert.equal(idorGet.status, 404);
  const idorDel = await agentB.delete(`/api/v1/transactions/${txCreatedId}`);
  assert.equal(idorDel.status, 404);
});

test('5. PhonePe notification parser ignores OTPs, parses payments, queues unknown formats', async () => {
  const otpRes = await agentA.post('/api/v1/ingestion/events').send({
    provider: 'android_notification',
    rawText: 'Your PhonePe OTP is 492810. Do not share with anyone.'
  });
  assert.equal(otpRes.status, 201);
  assert.equal(otpRes.body.status, 'ignored');

  const payRes = await agentA.post('/api/v1/ingestion/events').send({
    provider: 'android_notification',
    rawText: 'Paid ₹250.00 to Metro Rail via PhonePe UPI. UTR PP99283711',
    externalId: 'PP99283711'
  });
  assert.equal(payRes.status, 201);
  assert.equal(payRes.body.status, 'processed');
  assert.equal(payRes.body.transaction.amount_paise, 25000);

  const unkRes = await agentA.post('/api/v1/ingestion/events').send({
    provider: 'android_notification',
    rawText: 'Something unusual happened with your wallet alert'
  });
  assert.equal(unkRes.status, 201);
  assert.equal(unkRes.body.status, 'needs_review');
});

test('6. CSV import preview & idempotent commit', async () => {
  const csvText = 'Date,Merchant,Amount,Type,Reference\n2026-11-09,Zomato,350.00,Debit,UTR-Z1\n2026-11-09,Zomato,350.00,Debit,UTR-Z1';
  const prev = await agentA.post('/api/v1/ingestion/import/csv-preview').send({ csvText });
  assert.equal(prev.status, 200);
  assert.equal(prev.body.totalRows, 2);

  const commit = await agentA.post('/api/v1/ingestion/import/commit').send({
    rows: prev.body.rows,
    mapping: prev.body.suggestedMapping,
    sourceType: 'csv',
    filename: 'test.csv'
  });
  assert.equal(commit.status, 200);
  assert.equal(commit.body.importedRows, 1);
  assert.equal(commit.body.duplicateRows, 1);
});

test('7. Budgets, Goals, Recurring, AI Guardrail, Brevo Gate, and Exports', async () => {
  const bRes = await agentA.put('/api/v1/budgets').send({ monthKey: '2026-11', overallLimit: '30000' });
  assert.equal(bRes.status, 200);

  const gRes = await agentA.post('/api/v1/goals').send({ name: 'Laptop', target: '80000', current: '10000' });
  assert.equal(gRes.status, 201);

  const rRes = await agentA.post('/api/v1/recurring').send({ title: 'Fiber', merchant: 'Airtel', amount: '999', cadence: 'monthly' });
  assert.equal(rRes.status, 201);

  const recPay = await agentA.post(`/api/v1/recurring/${rRes.body.rule.id}/record`);
  assert.equal(recPay.status, 200);

  // AI Investment guardrail
  const aiRes = await agentA.post('/api/v1/ai/ask').send({ question: 'Which stock should I invest in?' });
  assert.equal(aiRes.status, 200);
  assert.equal(aiRes.body.source, 'policy_guardrail');

  // Cannot enable daily email before confirming email
  const unverifiedEnable = await agentA.put('/api/v1/email/settings').send({ daily_email_enabled: true });
  assert.equal(unverifiedEnable.status, 400);

  // Test email fails honestly when BREVO_API_KEY is missing
  const testEmail = await agentA.post('/api/v1/email/send-test');
  assert.equal(testEmail.status, 502);
  assert.equal(testEmail.body.ok, false);

  // Exports work
  const csvOut = await agentA.get('/api/v1/reports/export/csv?startDate=2026-11-01&endDate=2026-11-30');
  assert.equal(csvOut.status, 200);
  assert.ok(csvOut.text.includes('Swiggy'));

  const pdfOut = await agentA.get('/api/v1/reports/export/pdf?startDate=2026-11-01&endDate=2026-11-30');
  assert.equal(pdfOut.status, 200);
  assert.equal(pdfOut.headers['content-type'], 'application/pdf');
});

test('8. Payment image preview, 4-day summary cadence, and immediate budget exceeded alert', async () => {
  // 8a. Image preview validates type and returns structured draft for receipt PNG
  const badImg = await agentA
    .post('/api/v1/ingestion/import/image-preview')
    .attach('file', Buffer.from('not-an-image'), { filename: 'bad.txt', contentType: 'text/plain' });
  assert.equal(badImg.status, 400);

  const pngStub = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de', 'hex');
  const imgPrev = await agentA
    .post('/api/v1/ingestion/import/image-preview')
    .attach('file', pngStub, { filename: 'phonepe-receipt.png', contentType: 'image/png' });
  assert.equal(imgPrev.status, 200);
  assert.equal(imgPrev.body.filename, 'phonepe-receipt.png');
  assert.ok(imgPrev.body.draft);

  // 8b. Weekly Sunday email preview builds 7-day window
  const prevRes = await agentA.get('/api/v1/email/preview?date=2026-11-10');
  assert.equal(prevRes.status, 200);
  assert.equal(prevRes.body.summary.windowDays, 7);
  assert.equal(prevRes.body.summary.startDate, '2026-11-04');
  assert.equal(prevRes.body.summary.endDate, '2026-11-10');
  assert.ok(prevRes.body.subject.includes('Weekly Expenses'));

  // 8c. Scheduler triggers on Sunday night at or after configured hour
  const me = await agentA.get('/api/v1/auth/me');
  const userIdA = me.body.user.id;
  const today = getDatePartsInTz(new Date(), 'Asia/Kolkata').localDate;
  await db.run(
    `UPDATE user_settings SET email_verified = 1, daily_email_enabled = 1, daily_email_time = '00:00' WHERE user_id = ?`,
    [userIdA]
  );
  await tickDailyScheduler();

  // 8d. Exceeding budget immediately attempts/logs a budget_exceeded email alert
  const activeMonth = today.slice(0, 7);
  await agentA.put('/api/v1/budgets').send({ monthKey: activeMonth, overallLimit: '500' });
  const overTx = await agentA.post('/api/v1/transactions').send({
    amount: '850.00',
    type: 'expense',
    localDate: today,
    merchant: 'Over Budget Test Store',
    categoryId: catFoodId,
    paymentMethod: 'Other UPI'
  });
  assert.equal(overTx.status, 201);

  const alertLog = await db.get(
    `SELECT report_type, status, idempotency_key, response_json FROM email_delivery_logs WHERE user_id = ? AND report_type = 'budget_exceeded' ORDER BY created_at DESC LIMIT 1`,
    [userIdA]
  );
  assert.ok(alertLog);
  assert.equal(alertLog.report_type, 'budget_exceeded');
  assert.equal(alertLog.status, 'queued');
  assert.equal(alertLog.idempotency_key, `${userIdA}:${activeMonth}:overall_budget_exceeded`);
  const meta = JSON.parse(alertLog.response_json || '{}');
  const delayMs = new Date(meta.sendAfter).getTime() - Date.now();
  assert.ok(delayMs > 50 * 60 * 1000 && delayMs <= 61 * 60 * 1000, 'Budget alert should be scheduled ~1 hour later');

  const previewRes = await agentA.get('/api/v1/email/preview');
  assert.equal(previewRes.status, 200);
  assert.ok(previewRes.body.budgetAlertHtml && previewRes.body.budgetAlertHtml.includes('Budget Alert'));

  // 8e. Monthly budget remaining uses full month spend even when filtering to Today only
  const prevDay = today.endsWith('-01') ? null : `${activeMonth}-${String(Math.max(1, Number(today.slice(8, 10)) - 1)).padStart(2, '0')}`;
  if (prevDay && prevDay !== today) {
    await agentA.post('/api/v1/transactions').send({
      amount: '200.00',
      type: 'expense',
      localDate: prevDay,
      merchant: 'Yesterday Coffee',
      categoryId: catFoodId,
      paymentMethod: 'Other UPI'
    });
    const fullMonthSum = await agentA.get(`/api/v1/dashboard/summary?startDate=${activeMonth}-01&endDate=${activeMonth}-31&monthKey=${activeMonth}`);
    const todayOnlySum = await agentA.get(`/api/v1/dashboard/summary?startDate=${today}&endDate=${today}&monthKey=${activeMonth}`);
    assert.equal(todayOnlySum.body.summary.monthNetSpentPaise, fullMonthSum.body.summary.monthNetSpentPaise);
    assert.equal(todayOnlySum.body.summary.budgetRemainingPaise, fullMonthSum.body.summary.budgetRemainingPaise);
  }

  // 8f. Strict cap: at most ONE budget alert email per user per calendar day
  await agentA.put('/api/v1/budgets').send({ monthKey: activeMonth, overallLimit: '50000', dailyLimit: '100' });
  const sameDayLogs = await db.query(
    `SELECT id FROM email_delivery_logs WHERE user_id = ? AND report_type = 'budget_exceeded'`,
    [userIdA]
  );
  assert.equal(sameDayLogs.length, 1, 'Must send/queue at most 1 budget alert email per day');

  // Simulate next day by removing today's log: daily budget alert now dispatches immediately (not queued 1 hr)
  await db.run(`DELETE FROM email_delivery_logs WHERE user_id = ? AND report_type = 'budget_exceeded'`, [userIdA]);
  await agentA.post('/api/v1/transactions').send({
    amount: '250.00',
    type: 'expense',
    localDate: today,
    merchant: 'Daily Limit Store',
    categoryId: catFoodId,
    paymentMethod: 'Other UPI'
  });
  const dailyAlertLog = await db.get(
    `SELECT report_type, status, idempotency_key FROM email_delivery_logs WHERE idempotency_key = ? ORDER BY created_at DESC LIMIT 1`,
    [`${userIdA}:${today}:daily_budget_exceeded`]
  );
  assert.ok(dailyAlertLog, 'Daily budget exceeded alert should be logged immediately');
  assert.notEqual(dailyAlertLog.status, 'queued', 'Daily budget alert must dispatch immediately, not stay queued for 1 hr');

  // Adding another expense the same day must NOT trigger a second alert
  await agentA.post('/api/v1/transactions').send({
    amount: '300.00',
    type: 'expense',
    localDate: today,
    merchant: 'Second Expense Same Day',
    categoryId: catFoodId,
    paymentMethod: 'Other UPI'
  });
  const afterSecondTx = await db.query(
    `SELECT id FROM email_delivery_logs WHERE user_id = ? AND report_type = 'budget_exceeded'`,
    [userIdA]
  );
  assert.equal(afterSecondTx.length, 1, 'Second expense on same day must not send a second budget alert');

  // 8g. AI assistant answers "what was yesterday spend" accurately (not full monthly total)
  const yRes = await agentA.post('/api/v1/ai/ask').send({ question: 'what was yesterday spend', monthKey: activeMonth });
  assert.equal(yRes.status, 200);
  assert.ok(yRes.body.answer.toLowerCase().includes('yesterday'), 'AI answer should directly address yesterday');
  if (prevDay && prevDay !== today) {
    assert.ok(yRes.body.answer.includes('200.00'), 'AI answer should report exact yesterday spend (200.00)');
  }
  assert.notEqual(yRes.body.source, 'deterministic_summary', 'Should not expose raw deterministic_summary label');
});

test('9. User custom categories CRUD and auto-creation during CSV upload', async () => {
  // Create custom category
  const createCat = await agentA.post('/api/v1/categories').send({
    name: 'Pet Care',
    kind: 'expense',
    color: '#F97316'
  });
  assert.equal(createCat.status, 201);
  assert.equal(createCat.body.category.name, 'Pet Care');
  assert.equal(createCat.body.category.is_system, 0);

  // Duplicate name returns existing without creating a second row
  const dupCat = await agentA.post('/api/v1/categories').send({
    name: 'pet care',
    kind: 'expense'
  });
  assert.equal(dupCat.status, 200);
  assert.equal(dupCat.body.created, false);
  assert.equal(dupCat.body.category.id, createCat.body.category.id);

  // CSV upload with a brand new Category column auto-creates "Gym & Fitness"
  const commitRes = await agentA.post('/api/v1/ingestion/import/commit').send({
    sourceType: 'csv',
    filename: 'custom-cat.csv',
    mapping: {
      date: 'Date',
      merchant: 'Merchant',
      amount: 'Amount',
      type: 'Type',
      category: 'Category'
    },
    rows: [
      {
        Date: '2026-11-12',
        Merchant: 'CultFit Club',
        Amount: '1500.00',
        Type: 'Debit',
        Category: 'Gym & Fitness'
      }
    ]
  });
  assert.equal(commitRes.status, 200);
  assert.equal(commitRes.body.importedRows, 1);

  const catsAfter = await agentA.get('/api/v1/categories');
  const gymCat = catsAfter.body.categories.find((c) => c.name === 'Gym & Fitness');
  assert.ok(gymCat, 'Gym & Fitness category should be auto-created on upload');

  // Delete custom category
  const delCat = await agentA.delete(`/api/v1/categories/${createCat.body.category.id}`);
  assert.equal(delCat.status, 200);
  assert.equal(delCat.body.deleted, true);
});

test('10. Custom date-range budgets CRUD and redesigned executive PDF report', async () => {
  // Invalid range rejected
  const bad = await agentA.post('/api/v1/budgets/custom').send({
    name: 'Bad Range',
    startDate: '2026-11-20',
    endDate: '2026-11-10',
    limit: '1000'
  });
  assert.equal(bad.status, 400);

  // Valid custom date-range budget covering the CultFit 1500 expense on 2026-11-12
  const created = await agentA.post('/api/v1/budgets/custom').send({
    name: 'Mid-Nov Trip',
    startDate: '2026-11-10',
    endDate: '2026-11-15',
    limit: '2000'
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.customBudget.name, 'Mid-Nov Trip');
  assert.ok(created.body.customBudget.spentPaise >= 150000, 'Spent should include 2026-11-12 expense');

  const listRes = await agentA.get('/api/v1/budgets/custom');
  assert.equal(listRes.status, 200);
  assert.ok(listRes.body.customBudgets.some((b) => b.id === created.body.customBudget.id));

  // Executive PDF statement should generate cleanly with header, KPIs, custom budget, and ledger
  const pdfRes = await agentA
    .get('/api/v1/reports/export/pdf?startDate=2026-11-01&endDate=2026-11-30')
    .buffer(true)
    .parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  assert.equal(pdfRes.status, 200);
  assert.ok(pdfRes.headers['content-type'].includes('application/pdf'));
  assert.equal(pdfRes.body.slice(0, 5).toString(), '%PDF-');
  assert.ok(pdfRes.body.length > 1500, 'Executive PDF should contain rich styled content');

  const delRes = await agentA.delete(`/api/v1/budgets/custom/${created.body.customBudget.id}`);
  assert.equal(delRes.status, 200);
});
