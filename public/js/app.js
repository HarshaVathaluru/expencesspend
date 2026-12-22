import { api, state, esc, fmtINR, animateCountUp, showToast, showConfirm, getTodayInUserTz } from './api.js?v=21';
import { mountDashboardHero3D, mountCategoryExplorer3D, cleanupAllScenes } from './scenes3d.js?v=9';
import {
  renderImportView,
  renderBudgetsView,
  renderGoalsView,
  renderReportsView,
  renderEmailSettingsView,
  renderSettingsView,
  renderUpcomingView,
  renderCalendarView
} from './views-extra.js?v=21';

const ROUTE_TITLES = {
  dashboard: 'Dashboard',
  transactions: 'Transactions',
  upcoming: 'Upcoming Transactions',
  calendar: 'Spending Calendar',
  import: 'Import & Scan',
  budgets: 'Budgets',
  goals: 'Savings Goals',
  reports: 'Reports & Exports',
  'email-settings': 'Email Alerts',
  settings: 'Settings'
};

function updateReviewBadge(count) {
  const badge = document.getElementById('nav-review-badge');
  if (!badge) return;
  const n = Number(count) || 0;
  badge.textContent = String(n);
  badge.classList.toggle('hidden', n <= 0);
}

function txStatusPill(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'verified') return 'pp-pill-verified';
  if (s === 'captured') return 'pp-pill-captured';
  if (s === 'possible_duplicate') return 'pp-pill-possible_duplicate';
  if (s === 'needs_review') return 'pp-pill-needs_review';
  return 'pp-pill-neutral';
}

function setSidebarOpen(open) {
  const sb = document.getElementById('sidebar');
  const bd = document.getElementById('sidebar-backdrop');
  if (sb) {
    sb.classList.toggle('translate-x-0', open);
    sb.classList.toggle('-translate-x-full', !open);
  }
  if (bd) bd.classList.toggle('hidden', !open);
}

function applyThemeAndMotion() {
  const isLight = state.settings.theme === 'light';
  document.documentElement.dataset.theme = isLight ? 'light' : 'dark';
  document.documentElement.dataset.reducedMotion = state.settings.reduced_motion ? 'true' : 'false';
  const btn3d = document.getElementById('btn-toggle-3d');
  if (btn3d) btn3d.textContent = state.settings.enable_3d && !state.settings.reduced_motion ? '3D: On' : '3D: Off';
  const btnTheme = document.getElementById('btn-toggle-theme');
  if (btnTheme) btnTheme.textContent = isLight ? 'Dark' : 'Light';
  const tzEl = document.getElementById('sidebar-tz');
  if (tzEl) tzEl.textContent = `${state.settings.timezone || 'Asia/Kolkata'} · ${state.settings.currency || 'INR'}`;
}

function getDateFilterParams() {
  const today = getTodayInUserTz();
  const dt = new Date(`${today}T12:00:00Z`);
  const shift = (days) => new Date(dt.getTime() + days * 86400000).toISOString().slice(0, 10);
  const monthKey = today.slice(0, 7);

  if (state.datePreset === 'today') return { startDate: today, endDate: today, monthKey };
  if (state.datePreset === 'yesterday') {
    const y = shift(-1);
    return { startDate: y, endDate: y, monthKey: y.slice(0, 7) };
  }
  if (state.datePreset === 'this_week') return { startDate: shift(-6), endDate: today, monthKey };
  if (state.datePreset === 'last_month') {
    const [y, m] = monthKey.split('-').map(Number);
    const pm = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
    return { startDate: `${pm}-01`, endDate: `${pm}-31`, monthKey: pm };
  }
  if (state.datePreset === 'custom' && state.customRange.startDate && state.customRange.endDate) {
    return { startDate: state.customRange.startDate, endDate: state.customRange.endDate, monthKey: state.customRange.startDate.slice(0, 7) };
  }
  return { startDate: `${monthKey}-01`, endDate: `${monthKey}-31`, monthKey };
}

function renderDailyTrendSvg(dailyTrend) {
  if (!dailyTrend || dailyTrend.length === 0) {
    return `<div class="flex flex-col items-center justify-center gap-2 py-8 text-center">
      <div class="text-xs font-medium text-slate-400">No expenses recorded in this period.</div>
    </div>`;
  }
  const w = 520;
  const h = 176;
  const padL = 56;
  const padR = 14;
  const padT = 14;
  const padB = 28;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxP = Math.max(...dailyTrend.map((d) => Number(d.totalPaise) || 0), 100);
  const niceMax = Math.ceil(maxP / 10000) * 10000 || maxP;
  const midVal = Math.round(niceMax / 2);
  const fmtCompact = (p) => {
    const r = Math.round(p / 100);
    if (r >= 100000) return `₹${(r / 100000).toFixed(1)}L`;
    if (r >= 1000) return `₹${(r / 1000).toFixed(r % 1000 === 0 ? 0 : 1)}k`;
    return `₹${r}`;
  };

  const count = dailyTrend.length;
  const slotW = plotW / count;
  const barW = Math.min(44, Math.max(8, slotW * (count === 1 ? 0.14 : 0.62)));

  const gridLines = [0, 0.5, 1].map((frac) => {
    const y = padT + plotH * (1 - frac);
    const val = frac === 1 ? niceMax : frac === 0.5 ? midVal : 0;
    return `
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="currentColor" stroke-opacity="0.10" ${frac > 0 ? 'stroke-dasharray="3 3"' : ''}/>
      <text x="${padL - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="#8b94a5" font-size="10" style="font-variant-numeric:tabular-nums">${fmtCompact(val)}</text>
    `;
  }).join('');

  const bars = dailyTrend.map((d, i) => {
    const val = Number(d.totalPaise) || 0;
    const bh = Math.max(val > 0 ? 4 : 0, (val / niceMax) * plotH);
    const x = padL + i * slotW + (slotW - barW) / 2;
    const y = padT + plotH - bh;
    const shortDate = String(d.date || '').slice(5);
    const showLabel = count <= 10 || i === 0 || i === count - 1 || i === Math.floor(count / 2);
    return `
      <g>
        <rect class="pp-bar-rise" style="animation-delay:${Math.min(i * 35, 320)}ms" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="4" fill="#0f766e" fill-opacity="0.88">
          <title>${esc(d.date)}: ${fmtINR(val)}</title>
        </rect>
        ${showLabel ? `<text x="${(x + barW / 2).toFixed(1)}" y="${h - 8}" text-anchor="middle" fill="#8b94a5" font-size="10" style="font-variant-numeric:tabular-nums">${esc(shortDate)}</text>` : ''}
      </g>
    `;
  }).join('');

  return `
    <svg viewBox="0 0 ${w} ${h}" class="h-44 w-full" role="img" aria-label="Daily spending bar chart">
      ${gridLines}
      ${bars}
    </svg>
  `;
}

// --- DASHBOARD VIEW ---
async function renderDashboardView(root) {
  root.innerHTML = `
    <div class="space-y-4">
      <div class="grid grid-cols-2 gap-3 lg:grid-cols-4">${'<div class="skeleton h-24"></div>'.repeat(4)}</div>
      <div class="skeleton h-64"></div>
    </div>
  `;
  const range = getDateFilterParams();
  state.monthKey = range.monthKey;

  const [{ summary }, customBudgetRes] = await Promise.all([
    api(`/api/v1/dashboard/summary?startDate=${range.startDate}&endDate=${range.endDate}&monthKey=${range.monthKey}`),
    api('/api/v1/budgets/custom').catch(() => ({ customBudgets: [] }))
  ]);
  const activeCustomBudgets = (customBudgetRes.customBudgets || []).filter((b) => b.status === 'active');

  // Use full active-month spent for Monthly Budget & Month-over-Month (never resets when switching to Today/This Week)
  const monthSpent = Number(summary.monthNetSpentPaise ?? summary.netSpentPaise ?? 0);
  const overallLimit = Number(summary.overallBudgetPaise || 0);
  const budgetRemain = overallLimit > 0 ? overallLimit - monthSpent : null;
  const budgetPct = overallLimit > 0 ? Math.min(100, Math.max(0, Math.round((monthSpent / overallLimit) * 100))) : 0;
  const dailyLimit = Number(summary.dailyBudgetPaise || 0);
  const todaySpent = Number(summary.todaySpentPaise || 0);
  const dailyPct = dailyLimit > 0 ? Math.min(100, Math.max(0, Math.round((todaySpent / dailyLimit) * 100))) : 0;

  const maxCmp = Math.max(Number(summary.prevMonthSpentPaise || 0), monthSpent, 100);
  const prevW = Math.round((Number(summary.prevMonthSpentPaise || 0) / maxCmp) * 100);
  const curW = Math.round((monthSpent / maxCmp) * 100);
  const periodLabel = {
    today: 'Today',
    yesterday: 'Yesterday',
    this_week: 'Last 7 Days',
    this_month: 'This Month',
    last_month: 'Last Month',
    custom: 'Selected Period'
  }[state.datePreset] || 'Period';

  const reviewCount = Number(summary.reconciliationCounts?.needs_review || 0) + Number(summary.reconciliationCounts?.possible_duplicate || 0);
  updateReviewBadge(reviewCount);

  // Informational Month-End Pace Forecast (never modifies user's set Daily/Monthly limits)
  const todayParts = getTodayInUserTz().split('-').map(Number);
  const daysInActiveMonth = todayParts[0] && todayParts[1] ? new Date(todayParts[0], todayParts[1], 0).getDate() : 30;
  const elapsedDays = Math.max(1, todayParts[2] || 1);
  const forecastMonthPaise = summary.monthKey === getTodayInUserTz().slice(0, 7) && monthSpent > 0
    ? Math.round((monthSpent / elapsedDays) * daysInActiveMonth)
    : 0;
  const upcoming = Array.isArray(summary.upcomingRecurring) ? summary.upcomingRecurring.slice(0, 4) : [];
  const topCats = Array.isArray(summary.categories) ? summary.categories.slice(0, 5) : [];
  const maxCatPaise = Math.max(...topCats.map((c) => Number(c.totalPaise) || 0), 1);

  const dismissedFailKey = (() => {
    try { return localStorage.getItem('pp_dismissed_email_fail') || ''; } catch { return ''; }
  })();
  const emailFail = summary.latestEmailFailure && summary.latestEmailFailure.created_at !== dismissedFailKey
    ? summary.latestEmailFailure
    : null;

  root.innerHTML = `
    <div class="space-y-4">
      ${emailFail ? `
        <div class="pp-alert-danger flex flex-col sm:flex-row sm:items-center justify-between gap-2.5" id="email-fail-banner">
          <span class="min-w-0"><strong>Last Email Failed:</strong> ${esc(emailFail.failure_reason || 'Brevo did not accept the last digest.')}</span>
          <div class="flex items-center gap-2 shrink-0">
            <button type="button" class="pp-btn pp-btn-ghost pp-btn-sm" data-nav="email-settings">Send Test</button>
            <button type="button" class="pp-btn pp-btn-ghost pp-btn-sm px-2.5" id="btn-dismiss-email-fail" aria-label="Dismiss">&times;</button>
          </div>
        </div>
      ` : ''}
      ${reviewCount > 0 ? `
        <div class="pp-alert-warning flex flex-wrap items-center justify-between gap-2">
          <span><strong>${reviewCount} transaction(s)</strong> need review or look like duplicates.</span>
          <button type="button" class="pp-btn pp-btn-ghost pp-btn-sm" id="btn-dash-review">Review now &rarr;</button>
        </div>
      ` : ''}
      ${summary.demoCount > 0 ? `
        <div class="pp-alert-info flex flex-wrap items-center justify-between gap-2">
          <span><strong>Sample data active:</strong> Showing ${summary.demoCount} demo transaction(s).</span>
          <button type="button" class="pp-btn pp-btn-secondary pp-btn-sm" id="btn-dash-clear-demo">Remove Sample Data</button>
        </div>
      ` : ''}

      <!-- Period Selector -->
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div class="pp-seg-group overflow-x-auto no-scrollbar max-w-full">
          ${[
            ['today', 'Today'],
            ['yesterday', 'Yesterday'],
            ['this_week', '7 Days'],
            ['this_month', 'Month'],
            ['last_month', 'Last Month'],
            ['custom', 'Custom']
          ].map(([k, lbl]) => `<button type="button" class="pp-seg-btn ${state.datePreset === k ? 'active' : ''}" data-preset="${k}">${lbl}</button>`).join('')}
        </div>
        <div class="${state.datePreset === 'custom' ? 'flex' : 'hidden'} flex-wrap items-center gap-2" id="custom-range-box">
            <input type="date" id="dash-start" value="${range.startDate}" class="pp-input w-36 text-xs">
            <input type="date" id="dash-end" value="${range.endDate}" class="pp-input w-36 text-xs">
            <button type="button" class="pp-btn pp-btn-secondary pp-btn-sm" id="btn-apply-custom">Apply</button>
          </div>
      </div>

      <!-- 4 Core KPIs -->
      <div class="pp-stagger grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div class="pp-card pp-card-interactive min-w-0 overflow-hidden p-3.5 sm:p-4 flex flex-col justify-between gap-2">
          <div>
            <div class="text-[11px] font-medium text-slate-400">Spent Today</div>
            <div class="pp-num mt-1 text-lg sm:text-[22px] font-semibold tracking-tight truncate" id="kpi-today">₹0.00</div>
          </div>
          ${dailyLimit > 0 ? `
            <div class="space-y-1">
              <div class="pp-progress-track h-1.5"><div class="h-full rounded-full ${dailyPct >= 100 ? 'bg-rose-500' : dailyPct >= 75 ? 'bg-amber-500' : 'bg-teal-600 dark:bg-teal-400'}" style="width:${dailyPct}%"></div></div>
              <div class="pp-num text-[11px] text-slate-400 truncate">${summary.dailyBudgetUsedPercent}% of ${fmtINR(dailyLimit)} limit</div>
            </div>
          ` : `<div class="pp-num text-[11px] text-slate-400 truncate">${esc(summary.todayDate)} · 7d: ${fmtINR(summary.weekSpentPaise)}</div>`}
        </div>

        <div class="pp-card pp-card-interactive min-w-0 overflow-hidden p-3.5 sm:p-4 flex flex-col justify-between gap-2">
          <div>
            <div class="text-[11px] font-medium text-slate-400">${esc(periodLabel)} Spent</div>
            <div class="pp-num mt-1 text-lg sm:text-[22px] font-semibold tracking-tight truncate" id="kpi-month">₹0.00</div>
          </div>
          <div class="pp-num text-[11px] text-slate-400 truncate">${summary.transactionCount} entries · ${esc(range.startDate.slice(5))}–${esc(range.endDate.slice(5))}</div>
        </div>

        <div class="pp-card pp-card-interactive min-w-0 overflow-hidden p-3.5 sm:p-4 flex flex-col justify-between gap-2">
          <div>
            <div class="text-[11px] font-medium text-slate-400">Income</div>
            <div class="pp-num mt-1 text-lg sm:text-[22px] font-semibold tracking-tight text-emerald-700 dark:text-emerald-400 truncate" id="kpi-income">₹0.00</div>
          </div>
          <div class="pp-num text-[11px] text-slate-400 truncate">Net flow: ${fmtINR(summary.netCashFlowPaise)}</div>
        </div>

        <div class="pp-card pp-card-interactive min-w-0 overflow-hidden p-3.5 sm:p-4 flex flex-col justify-between gap-2">
          <div>
            <div class="text-[11px] font-medium text-slate-400">Monthly Budget Left</div>
            <div class="pp-num mt-1 text-lg sm:text-[22px] font-semibold tracking-tight truncate ${budgetRemain !== null && budgetRemain < 0 ? 'text-rose-600 dark:text-rose-400' : ''}" id="kpi-budget">${budgetRemain !== null ? '₹0.00' : 'Not set'}</div>
          </div>
          ${overallLimit > 0 ? `
            <div class="space-y-1">
              <div class="pp-progress-track h-1.5"><div class="pp-bar-grow h-full rounded-full ${budgetPct >= 100 ? 'bg-rose-500' : budgetPct >= 75 ? 'bg-amber-500' : 'bg-teal-600 dark:bg-teal-400'}" style="width:${budgetPct}%"></div></div>
              <div class="pp-num text-[11px] text-slate-400 truncate">${summary.budgetUsedPercent}% of ${fmtINR(overallLimit)}${forecastMonthPaise > 0 ? ` · Pace: ${fmtINR(forecastMonthPaise)}` : ''}</div>
            </div>
          ` : `<button type="button" class="text-left text-[11px] font-medium text-teal-700 dark:text-teal-400 hover:underline" data-nav="budgets">Set monthly budget →</button>`}
        </div>
      </div>

      ${activeCustomBudgets.length ? `
        <div class="pp-card p-4 space-y-2.5">
          <div class="flex items-center justify-between gap-2">
            <h3 class="text-xs font-semibold uppercase tracking-wide text-slate-400">Active Custom Budgets</h3>
            <button type="button" class="text-[11px] font-medium text-teal-700 dark:text-teal-400 hover:underline" data-nav="budgets">Manage &rarr;</button>
          </div>
          <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            ${activeCustomBudgets.slice(0, 3).map((cb) => {
              const p = Math.min(100, Math.round(Number(cb.usedPercent || 0)));
              const isOver = Number(cb.remainingPaise) < 0;
              return `
                <div class="pp-surface-sub p-3 space-y-1.5">
                  <div class="flex items-center justify-between gap-2 text-xs">
                    <strong class="truncate">${esc(cb.name)}</strong>
                    <span class="pp-num shrink-0 font-semibold ${isOver ? 'text-rose-600 dark:text-rose-400' : ''}">${cb.usedPercent}%</span>
                  </div>
                  <div class="pp-progress-track h-1.5">
                    <div class="pp-bar-grow h-full rounded-full ${isOver ? 'bg-rose-500' : p >= 75 ? 'bg-amber-500' : 'bg-teal-600 dark:bg-teal-400'}" style="width:${p}%"></div>
                  </div>
                  <div class="flex items-center justify-between text-[11px] text-slate-400 pp-num">
                    <span>${esc(cb.start_date.slice(5))}–${esc(cb.end_date.slice(5))}</span>
                    <span class="${isOver ? 'text-rose-600 dark:text-rose-400 font-medium' : ''}">${isOver ? `${fmtINR(Math.abs(cb.remainingPaise))} over` : `${fmtINR(cb.remainingPaise)} left`}</span>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      ` : ''}

      <!-- Trend & Monthly Comparison -->
      <div class="grid gap-4 lg:grid-cols-2">
        <div class="pp-card space-y-2 p-4 sm:p-5">
          <div class="flex items-center justify-between gap-2">
            <h3 class="text-sm font-semibold tracking-tight">Spending Trend</h3>
            <span class="pp-num text-[11px] text-slate-400">${esc(range.startDate)} → ${esc(range.endDate)}</span>
          </div>
          ${renderDailyTrendSvg(summary.dailyTrend)}
        </div>

        <div class="pp-card space-y-4 p-4 sm:p-5 flex flex-col justify-between">
          <div class="space-y-3">
            <div class="flex items-center justify-between gap-2">
              <h3 class="text-sm font-semibold tracking-tight">Month-over-Month</h3>
              <span class="pp-num text-[11px] font-medium ${summary.deltaPaise > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'}">${summary.deltaPaise >= 0 ? '+' : ''}${fmtINR(summary.deltaPaise)}</span>
            </div>
            <div class="space-y-2.5">
              <div class="space-y-1">
                <div class="flex justify-between text-xs"><span class="text-slate-400">${esc(summary.prevMonthKey)}</span><strong class="pp-num font-medium">${fmtINR(summary.prevMonthSpentPaise)}</strong></div>
                <div class="pp-progress-track"><div class="h-full rounded-full bg-slate-400/60" style="width:${prevW}%"></div></div>
              </div>
              <div class="space-y-1">
                <div class="flex justify-between text-xs"><span class="font-medium">${esc(summary.monthKey)} (full month)</span><strong class="pp-num font-semibold">${fmtINR(monthSpent)}</strong></div>
                <div class="pp-progress-track"><div class="h-full rounded-full bg-teal-600 dark:bg-teal-400" style="width:${curW}%"></div></div>
              </div>
            </div>
          </div>
          <div class="grid grid-cols-3 gap-2 border-t border-slate-200 dark:border-slate-800 pt-3 text-center text-xs">
            <div><div class="text-[11px] text-slate-400">Period In</div><strong class="pp-num text-emerald-700 dark:text-emerald-400">${fmtINR(summary.incomePaise)}</strong></div>
            <div><div class="text-[11px] text-slate-400">Period Out</div><strong class="pp-num">${fmtINR(summary.netSpentPaise)}</strong></div>
            <div><div class="text-[11px] text-slate-400">Net Flow</div><strong class="pp-num ${summary.netCashFlowPaise >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}">${fmtINR(summary.netCashFlowPaise)}</strong></div>
          </div>
        </div>
      </div>

      <!-- Upcoming Transactions & Category Breakdown -->
      <div class="grid gap-4 lg:grid-cols-2">
        <div class="pp-card space-y-3 p-4 sm:p-5">
          <div class="flex items-center justify-between gap-2">
            <h3 class="text-sm font-semibold tracking-tight">Upcoming Transactions</h3>
            <button type="button" class="pp-btn pp-btn-ghost pp-btn-sm" data-nav="upcoming">Manage</button>
          </div>
          ${upcoming.length === 0 ? `
            <div class="py-3 space-y-2 text-xs text-slate-400">
              <div>No recurring bills scheduled yet.</div>
              <button type="button" class="pp-btn pp-btn-secondary pp-btn-sm" data-nav="upcoming">+ Schedule bill</button>
            </div>
          ` : `
            <div class="divide-y divide-slate-200/80 dark:divide-slate-800/80 text-xs">
              ${upcoming.map((u) => `
                <div class="flex items-center justify-between gap-2 py-2.5">
                  <div class="min-w-0">
                    <div class="font-medium truncate">${esc(u.title)}</div>
                    <div class="pp-num text-[11px] text-slate-400">Due ${esc(u.next_due_date)} · ${esc(u.cadence)}</div>
                  </div>
                  <div class="flex items-center gap-2 shrink-0">
                    <strong class="pp-num">${fmtINR(u.amount_paise)}</strong>
                    <button type="button" class="pp-btn pp-btn-secondary pp-btn-sm" data-dash-pay="${u.id}">Paid</button>
                  </div>
                </div>
              `).join('')}
            </div>
          `}
        </div>

        <div class="pp-card space-y-3 p-4 sm:p-5">
          <div class="flex items-center justify-between gap-2">
            <h3 class="text-sm font-semibold tracking-tight">Spending by Category</h3>
            <button type="button" class="pp-btn pp-btn-ghost pp-btn-sm" data-nav="calendar">Calendar</button>
          </div>
          ${topCats.length === 0 ? `
            <div class="py-3 text-xs text-slate-400">Category breakdown appears once expenses are added.</div>
          ` : `
            <div class="space-y-3">
              ${topCats.map((c) => {
                const w = Math.max(4, Math.round(((Number(c.totalPaise) || 0) / maxCatPaise) * 100));
                return `
                  <div class="space-y-1">
                    <div class="flex items-center justify-between text-xs">
                      <span class="font-medium truncate">${esc(c.name)} <span class="text-slate-400 font-normal">${c.sharePercent}%</span></span>
                      <strong class="pp-num shrink-0">${fmtINR(c.totalPaise)}</strong>
                    </div>
                    <div class="pp-progress-track h-1.5">
                      <div class="pp-bar-grow h-full rounded-full" style="width:${w}%;background:${esc(c.color || '#0f766e')}"></div>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          `}
        </div>
      </div>

      <!-- Top Merchants & Payment Methods -->
      <div class="grid gap-4 lg:grid-cols-2">
        <div class="pp-card space-y-3 p-4 sm:p-5">
          <div class="flex items-center justify-between gap-2">
            <h3 class="text-sm font-semibold tracking-tight">Top Merchants</h3>
            <button type="button" class="pp-btn pp-btn-ghost pp-btn-sm" data-nav="transactions">View all</button>
          </div>
          ${summary.topMerchants.length === 0 ? `
            <div class="py-3 text-xs text-slate-400">Add expenses to see your top merchants.</div>
          ` : `
            <div class="divide-y divide-slate-200/80 dark:divide-slate-800/80 text-xs">
              ${summary.topMerchants.slice(0, 5).map((m) => `
                <div class="flex items-center justify-between gap-2 py-2.5">
                  <span class="min-w-0 truncate font-medium">${esc(m.merchant)} <span class="text-slate-400 font-normal">· ${m.count}x</span></span>
                  <strong class="pp-num shrink-0 font-semibold">${fmtINR(m.totalPaise)}</strong>
                </div>
              `).join('')}
            </div>
          `}
        </div>

        <div class="pp-card space-y-3 p-4 sm:p-5">
          <div class="flex items-center justify-between gap-2">
            <h3 class="text-sm font-semibold tracking-tight">Payment Methods</h3>
            <button type="button" class="pp-btn pp-btn-ghost pp-btn-sm" data-nav="reports">Export</button>
          </div>
          ${summary.paymentMethods.length === 0 ? `
            <div class="py-3 text-xs text-slate-400">No payments recorded in this period.</div>
          ` : `
            <div class="divide-y divide-slate-200/80 dark:divide-slate-800/80 text-xs">
              ${summary.paymentMethods.map((pm) => `
                <div class="flex items-center justify-between gap-2 py-2.5">
                  <span class="min-w-0 truncate font-medium">${esc(pm.method)}</span>
                  <strong class="pp-num shrink-0 font-semibold">${fmtINR(pm.totalPaise)}</strong>
                </div>
              `).join('')}
            </div>
          `}
        </div>
      </div>
    </div>
  `;

  animateCountUp(root.querySelector('#kpi-today'), summary.todaySpentPaise);
  animateCountUp(root.querySelector('#kpi-month'), summary.netSpentPaise);
  animateCountUp(root.querySelector('#kpi-income'), summary.incomePaise);
  if (budgetRemain !== null) animateCountUp(root.querySelector('#kpi-budget'), budgetRemain);

  root.querySelector('#btn-dismiss-email-fail')?.addEventListener('click', () => {
    try {
      if (emailFail?.created_at) localStorage.setItem('pp_dismissed_email_fail', emailFail.created_at);
    } catch {}
    root.querySelector('#email-fail-banner')?.remove();
  });

  root.querySelectorAll('[data-preset]').forEach((b) => {
    b.addEventListener('click', () => {
      state.datePreset = b.dataset.preset;
      renderDashboardView(root);
    });
  });
  root.querySelector('#btn-apply-custom')?.addEventListener('click', () => {
    state.customRange.startDate = root.querySelector('#dash-start').value;
    state.customRange.endDate = root.querySelector('#dash-end').value;
    renderDashboardView(root);
  });
  root.querySelector('#btn-dash-clear-demo')?.addEventListener('click', async () => {
    const r = await api('/api/v1/transactions/demo-seed', { method: 'DELETE' });
    showToast(`Removed ${r.deleted} demo transaction(s)`);
    renderDashboardView(root);
  });
  root.querySelector('#btn-dash-review')?.addEventListener('click', () => {
    state.txPresetStatus = 'needs_review';
    navigateTo('transactions');
  });
  root.querySelectorAll('[data-dash-pay]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = '...';
      try {
        const res = await api(`/api/v1/recurring/${btn.dataset.dashPay}/record`, { method: 'POST' });
        showToast(res.completed ? 'Marked paid & added to Transactions!' : `Paid! Next due ${res.nextDueDate}`);
        renderDashboardView(root);
      } catch (err) {
        btn.disabled = false;
        btn.textContent = 'Paid';
        showToast(err.message, true);
      }
    });
  });
  root.querySelectorAll('[data-nav]').forEach((el) => {
    el.addEventListener('click', () => navigateTo(el.dataset.nav));
  });
}

// --- TRANSACTIONS LIST VIEW ---
async function renderTransactionsView(root) {
  root.innerHTML = `<div class="skeleton h-48"></div>`;
  const filters = { q: '', type: '', categoryId: '', paymentMethod: '', reconciliationStatus: state.txPresetStatus || '', page: 1 };
  state.txPresetStatus = '';

  const loadList = async () => {
    const qs = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => { if (v) qs.set(k, v); });
    qs.set('limit', '25');
    const data = await api(`/api/v1/transactions?${qs.toString()}`);

    root.innerHTML = `
      <div class="space-y-4">
        <div class="pp-card p-3 sm:p-3.5 space-y-2.5">
          <div class="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
            <input type="search" id="tx-f-q" value="${esc(filters.q)}" placeholder="Search merchant, notes, tags..." class="pp-input col-span-2 sm:min-w-[200px] sm:flex-1 text-xs">
            <select id="tx-f-type" class="pp-input sm:w-32 text-xs">
              <option value="">All Types</option>
              ${['expense', 'income', 'transfer', 'refund'].map((t) => `<option value="${t}" ${filters.type === t ? 'selected' : ''}>${t}</option>`).join('')}
            </select>
            <select id="tx-f-cat" class="pp-input sm:w-40 text-xs">
              <option value="">All Categories</option>
              ${state.categories.map((c) => `<option value="${c.id}" ${filters.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
            </select>
            <select id="tx-f-pm" class="pp-input sm:w-36 text-xs">
              <option value="">All Methods</option>
              ${['PhonePe UPI', 'Other UPI', 'Debit Card', 'Credit Card', 'Cash', 'Bank Transfer', 'Wallet', 'Other'].map((m) => `<option value="${m}" ${filters.paymentMethod === m ? 'selected' : ''}>${m}</option>`).join('')}
            </select>
            <select id="tx-f-status" class="pp-input sm:w-36 text-xs">
              <option value="">All Status</option>
              ${[['needs_review', 'Needs Review'], ['possible_duplicate', 'Duplicate'], ['verified', 'Verified'], ['captured', 'Captured']].map(([v, lbl]) => `<option value="${v}" ${filters.reconciliationStatus === v ? 'selected' : ''}>${lbl}</option>`).join('')}
            </select>
            <button type="button" class="pp-btn pp-btn-primary pp-btn-sm" id="tx-f-apply">Apply</button>
            <a class="pp-btn pp-btn-ghost pp-btn-sm" href="/api/v1/reports/export/csv?startDate=2000-01-01&endDate=2099-12-31">Export CSV</a>
          </div>
        </div>

        <div class="pp-card p-0 overflow-hidden">
          ${data.items.length === 0 ? `
            <div class="flex flex-col items-center justify-center gap-3 py-12 px-4 text-center">
              <strong class="text-sm font-semibold">No transactions found</strong>
              <p class="text-xs text-slate-400">Try clearing filters or add a new expense.</p>
              <button type="button" class="pp-btn pp-btn-primary pp-btn-sm" id="btn-empty-add">+ Add Expense</button>
            </div>
          ` : `
            <!-- Mobile Card List (zero horizontal scroll) -->
            <div class="pp-mobile-only divide-y divide-slate-200 dark:divide-slate-800 px-3.5">
              ${data.items.map((t) => {
                const isCredit = t.type === 'income' || t.type === 'refund';
                const amtStr = `${isCredit ? '+' : t.type === 'transfer' ? '⇄ ' : ''}${fmtINR(t.amount_paise)}`;
                return `
                  <div class="tx-row pp-tx-card" data-tx-id="${t.id}">
                    <div class="flex items-center gap-3 min-w-0">
                      <img src="${t.category_icon || '/images/categories/uncategorized.svg'}" alt="" width="28" height="28" class="shrink-0 rounded-lg">
                      <div class="min-w-0">
                        <div class="flex items-center gap-1.5 min-w-0">
                          <span class="text-sm font-medium truncate">${esc(t.merchant)}</span>
                          ${t.is_demo ? `<span class="pp-pill pp-pill-demo shrink-0">Demo</span>` : ''}
                        </div>
                        <div class="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-slate-400">
                          <span class="pp-num">${esc(t.local_date)}</span>
                          <span>·</span>
                          <span class="truncate">${t.is_split ? 'Split' : esc(t.category_name || 'Uncategorized')}</span>
                        </div>
                      </div>
                    </div>
                    <div class="text-right shrink-0">
                      <div class="pp-num text-sm font-semibold ${isCredit ? 'text-emerald-700 dark:text-emerald-400' : ''}">${amtStr}</div>
                      <div class="mt-0.5 text-[11px] text-slate-400">${esc(t.payment_method)}</div>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>

            <!-- Desktop Table -->
            <div class="pp-desktop-only overflow-x-auto">
              <table class="w-full text-left text-xs">
                <thead class="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 text-[11px] font-medium uppercase tracking-wide text-slate-400">
                  <tr>
                    <th class="py-2.5 pl-4 pr-3">Date</th>
                    <th class="py-2.5 pr-3">Merchant</th>
                    <th class="py-2.5 pr-3">Category</th>
                    <th class="py-2.5 pr-3">Method</th>
                    <th class="py-2.5 pr-3">Status</th>
                    <th class="py-2.5 pr-4 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-200/80 dark:divide-slate-800/80">
                  ${data.items.map((t) => {
                    const isCredit = t.type === 'income' || t.type === 'refund';
                    return `
                    <tr class="tx-row cursor-pointer" data-tx-id="${t.id}">
                      <td class="py-3 pl-4 pr-3 whitespace-nowrap pp-num text-slate-400">${esc(t.local_date)}</td>
                      <td class="py-3 pr-3">
                        <span class="font-medium">${esc(t.merchant)}</span>
                        ${t.is_demo ? `<span class="pp-pill pp-pill-demo ml-1.5">Demo</span>` : ''}
                        ${t.is_split ? `<span class="pp-pill pp-pill-neutral ml-1.5">Split (${t.splits.length})</span>` : ''}
                      </td>
                      <td class="py-3 pr-3">
                        <span class="inline-flex items-center gap-1.5">
                          <img src="${t.category_icon || '/images/categories/uncategorized.svg'}" alt="" width="18" height="18" class="shrink-0">
                          <span>${t.is_split ? 'Split Categories' : esc(t.category_name || 'Uncategorized')}</span>
                        </span>
                      </td>
                      <td class="py-3 pr-3 text-slate-500 dark:text-slate-400 whitespace-nowrap">${esc(t.payment_method)}</td>
                      <td class="py-3 pr-3 whitespace-nowrap">
                        <span class="pp-pill ${txStatusPill(t.reconciliation_status)}">${esc(t.reconciliation_status.replace(/_/g, ' '))}</span>
                        ${t.reconciliation_status === 'needs_review' || t.reconciliation_status === 'possible_duplicate' ? `<button type="button" class="ml-1.5 text-[11px] font-medium text-teal-700 dark:text-teal-400 hover:underline btn-quick-verify" data-verify-id="${t.id}">Verify</button>` : ''}
                      </td>
                      <td class="py-3 pr-4 text-right whitespace-nowrap pp-num font-semibold ${isCredit ? 'text-emerald-700 dark:text-emerald-400' : ''}">
                        ${isCredit ? '+' : t.type === 'transfer' ? '⇄ ' : ''}${fmtINR(t.amount_paise)}
                      </td>
                    </tr>`;
                  }).join('')}
                </tbody>
              </table>
            </div>

            <div class="flex items-center justify-between border-t border-slate-200 dark:border-slate-800 px-4 py-3">
              <span class="pp-num text-xs text-slate-400">${data.items.length} of ${data.total} · Page ${data.page}</span>
              <div class="flex gap-2">
                <button type="button" class="pp-btn pp-btn-ghost pp-btn-sm" id="tx-prev" ${data.page <= 1 ? 'disabled' : ''}>Prev</button>
                <button type="button" class="pp-btn pp-btn-ghost pp-btn-sm" id="tx-next" ${data.page * data.limit >= data.total ? 'disabled' : ''}>Next</button>
              </div>
            </div>
          `}
        </div>
      </div>
    `;

    root.querySelector('#tx-f-apply')?.addEventListener('click', () => {
      filters.q = root.querySelector('#tx-f-q').value;
      filters.type = root.querySelector('#tx-f-type').value;
      filters.categoryId = root.querySelector('#tx-f-cat').value;
      filters.paymentMethod = root.querySelector('#tx-f-pm').value;
      filters.reconciliationStatus = root.querySelector('#tx-f-status')?.value || '';
      filters.page = 1;
      loadList();
    });
    root.querySelector('#btn-empty-add')?.addEventListener('click', () => openTxModal());
    root.querySelector('#tx-prev')?.addEventListener('click', () => { filters.page--; loadList(); });
    root.querySelector('#tx-next')?.addEventListener('click', () => { filters.page++; loadList(); });
    root.querySelectorAll('.btn-quick-verify').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          await api(`/api/v1/transactions/${btn.dataset.verifyId}`, { method: 'PUT', body: { reconciliationStatus: 'verified' } });
          showToast('Marked as verified');
          loadList();
        } catch (err) { showToast(err.message, true); }
      });
    });
    root.querySelectorAll('.tx-row').forEach((tr) => {
      tr.addEventListener('click', async () => {
        const res = await api(`/api/v1/transactions/${tr.dataset.txId}`);
        openTxModal(res.transaction);
      });
    });
  };
  await loadList();
}

// --- ADD / EDIT / SPLIT TRANSACTION MODAL ---
const txModal = document.getElementById('tx-modal');
const txForm = document.getElementById('tx-form');
let editingTxOrigCat = null;

function addSplitRow(split = { categoryId: '', amount_paise: 0, note: '' }) {
  const list = document.getElementById('tx-splits-list');
  const row = document.createElement('div');
  row.className = 'flex items-center gap-2 split-item';
  row.innerHTML = `
    <select class="pp-input sp-cat flex-1 text-xs">
      ${state.categories.map((c) => `<option value="${c.id}" ${c.id === split.categoryId || c.id === split.category_id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
    </select>
    <input type="number" step="0.01" class="pp-input sp-amt w-28 text-xs" value="${split.amount_paise ? (split.amount_paise / 100).toFixed(2) : ''}" placeholder="Amount ₹">
    <button type="button" class="pp-btn pp-btn-ghost pp-btn-sm sp-rm">&times;</button>
  `;
  row.querySelector('.sp-rm').addEventListener('click', () => row.remove());
  list.appendChild(row);
}

function openTxModal(existingTx = null, aiDraft = null) {
  const catSel = document.getElementById('tx-category');
  catSel.innerHTML = state.categories.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  document.getElementById('tx-splits-list').innerHTML = '';

  const isEdit = Boolean(existingTx);
  document.getElementById('tx-modal-title').textContent = isEdit ? 'Edit / Reconcile Transaction' : 'Add Transaction';
  document.getElementById('btn-delete-tx').classList.toggle('hidden', !isEdit);
  document.getElementById('tx-learn-rule-wrap').classList.toggle('hidden', !isEdit);
  document.getElementById('tx-receipt-box').classList.toggle('hidden', !isEdit);

  if (existingTx) {
    editingTxOrigCat = existingTx.category_id;
    document.getElementById('tx-id').value = existingTx.id;
    document.getElementById('tx-amount').value = (existingTx.amount_paise / 100).toFixed(2);
    document.getElementById('tx-type').value = existingTx.type;
    document.getElementById('tx-merchant').value = existingTx.merchant;
    document.getElementById('tx-date').value = existingTx.local_date;
    catSel.value = existingTx.category_id || state.categories[0]?.id || '';
    document.getElementById('tx-method').value = existingTx.payment_method;
    document.getElementById('tx-ref').value = existingTx.reference_id || '';
    document.getElementById('tx-status').value = existingTx.reconciliation_status;
    document.getElementById('tx-notes').value = existingTx.notes || '';
    document.getElementById('tx-tags').value = (existingTx.tags || []).join(', ');
    if (existingTx.splits?.length) existingTx.splits.forEach(addSplitRow);
    document.getElementById('tx-receipt-status').innerHTML = existingTx.receipt_path
      ? `<a href="/api/v1/transactions/${existingTx.id}/receipt" target="_blank" class="text-sky-400 hover:underline">View uploaded receipt</a>`
      : 'Attach receipt (PNG/JPG/PDF ≤5MB)';
  } else if (aiDraft) {
    editingTxOrigCat = null;
    document.getElementById('tx-id').value = '';
    document.getElementById('tx-amount').value = aiDraft.amountRupees || '';
    document.getElementById('tx-type').value = aiDraft.type || 'expense';
    document.getElementById('tx-merchant').value = aiDraft.merchant || '';
    document.getElementById('tx-date').value = aiDraft.localDate || getTodayInUserTz();
    if (aiDraft.categoryId) catSel.value = aiDraft.categoryId;
    document.getElementById('tx-method').value = aiDraft.paymentMethod || 'PhonePe UPI';
    document.getElementById('tx-ref').value = '';
    document.getElementById('tx-status').value = 'verified';
    document.getElementById('tx-notes').value = aiDraft.notes || '';
    document.getElementById('tx-tags').value = '';
    showToast(`Parsed via ${aiDraft.parsedBy} — review & Save!`);
  } else {
    editingTxOrigCat = null;
    txForm.reset();
    document.getElementById('tx-id').value = '';
    document.getElementById('tx-date').value = getTodayInUserTz();
    document.getElementById('tx-status').value = 'verified';
  }
  txModal.showModal();
}

document.getElementById('btn-close-tx-modal').addEventListener('click', () => txModal.close());
document.getElementById('btn-cancel-tx').addEventListener('click', () => txModal.close());
document.getElementById('btn-add-split').addEventListener('click', () => addSplitRow());

document.getElementById('btn-ai-parse').addEventListener('click', async () => {
  const text = document.getElementById('ai-parse-input').value.trim();
  if (!text) return showToast('Type a sentence like "Paid Rs 420 to Swiggy"', true);
  try {
    const { draft } = await api('/api/v1/ai/parse-expense', { method: 'POST', body: { text } });
    document.getElementById('tx-amount').value = draft.amountRupees;
    document.getElementById('tx-type').value = draft.type;
    document.getElementById('tx-merchant').value = draft.merchant;
    document.getElementById('tx-date').value = draft.localDate;
    if (draft.categoryId) document.getElementById('tx-category').value = draft.categoryId;
    document.getElementById('tx-method').value = draft.paymentMethod;
    document.getElementById('tx-notes').value = draft.notes || '';
    showToast(`AI extracted (${draft.parsedBy})`);
  } catch (e) { showToast(e.message, true); }
});

document.getElementById('btn-ai-cat').addEventListener('click', async () => {
  const merchant = document.getElementById('tx-merchant').value;
  if (!merchant) return showToast('Enter a merchant name first', true);
  try {
    const { suggestion } = await api('/api/v1/ai/suggest-category', {
      method: 'POST',
      body: { merchant, description: document.getElementById('tx-notes').value, type: document.getElementById('tx-type').value }
    });
    if (suggestion.categoryId) document.getElementById('tx-category').value = suggestion.categoryId;
    showToast(`Suggested: ${suggestion.name} (${suggestion.reason})`);
  } catch (e) { showToast(e.message, true); }
});

document.getElementById('btn-tx-add-cat')?.addEventListener('click', () => {
  const row = document.getElementById('tx-new-cat-row');
  row?.classList.toggle('hidden');
  if (!row?.classList.contains('hidden')) document.getElementById('tx-new-cat-name')?.focus();
});

document.getElementById('btn-tx-new-cat-save')?.addEventListener('click', async () => {
  const input = document.getElementById('tx-new-cat-name');
  const name = (input?.value || '').trim();
  if (name.length < 2) return showToast('Enter at least 2 characters for category name', true);
  try {
    const txType = document.getElementById('tx-type')?.value || 'expense';
    const kind = txType === 'income' ? 'income' : txType === 'transfer' ? 'transfer' : 'expense';
    const res = await api('/api/v1/categories', { method: 'POST', body: { name, kind } });
    const catRes = await api('/api/v1/categories');
    state.categories = catRes.categories;
    const catSel = document.getElementById('tx-category');
    catSel.innerHTML = state.categories.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
    if (res.category?.id) catSel.value = res.category.id;
    input.value = '';
    document.getElementById('tx-new-cat-row')?.classList.add('hidden');
    showToast(res.created ? `Category "${res.category.name}" added` : `Selected "${res.category.name}"`);
  } catch (e) { showToast(e.message, true); }
});

txForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('tx-id').value;
  const splits = Array.from(document.querySelectorAll('#tx-splits-list .split-item')).map((row) => ({
    categoryId: row.querySelector('.sp-cat').value,
    amount: row.querySelector('.sp-amt').value
  })).filter((s) => Number(s.amount) > 0);

  const payload = {
    amount: document.getElementById('tx-amount').value,
    type: document.getElementById('tx-type').value,
    merchant: document.getElementById('tx-merchant').value,
    localDate: document.getElementById('tx-date').value,
    categoryId: document.getElementById('tx-category').value,
    paymentMethod: document.getElementById('tx-method').value,
    referenceId: document.getElementById('tx-ref').value || null,
    reconciliationStatus: document.getElementById('tx-status').value,
    notes: document.getElementById('tx-notes').value,
    tags: document.getElementById('tx-tags').value.split(',').map((t) => t.trim()).filter(Boolean),
    splits: splits.length > 1 ? splits : undefined,
    learnRule: Boolean(id && document.getElementById('tx-learn-rule').checked && document.getElementById('tx-category').value !== editingTxOrigCat)
  };

  try {
    let savedId = id;
    if (id) {
      await api(`/api/v1/transactions/${id}`, { method: 'PUT', body: payload });
      showToast('Transaction updated');
    } else {
      const res = await api('/api/v1/transactions', { method: 'POST', body: payload });
      savedId = res.transaction?.id;
      showToast(res.duplicateWarning ? `Saved (Flagged: ${res.duplicateWarning})` : 'Transaction added');
    }
    const rcpFile = document.getElementById('tx-receipt-file')?.files?.[0];
    if (savedId && rcpFile) {
      const fd = new FormData();
      fd.append('receipt', rcpFile);
      await api(`/api/v1/transactions/${savedId}/receipt`, { method: 'POST', body: fd });
    }
    txModal.close();
    navigateTo(state.route, false);
  } catch (err) { showToast(err.message, true); }
});

document.getElementById('btn-delete-tx').addEventListener('click', async () => {
  const id = document.getElementById('tx-id').value;
  if (!id) return;
  const ok = await showConfirm({
    title: 'Delete transaction?',
    message: 'This transaction will be permanently removed from your ledger.',
    confirmText: 'Delete',
    danger: true
  });
  if (!ok) return;
  await api(`/api/v1/transactions/${id}`, { method: 'DELETE' });
  txModal.close();
  showToast('Transaction deleted');
  navigateTo(state.route, false);
});

// --- ROUTER & NAVIGATION ---
function trigger3DEntrance(el) {
  if (!el) return;
  el.classList.remove('pp-view-enter');
  void el.offsetWidth;
  el.classList.add('pp-view-enter');
}

async function renderActiveRoute(route) {
  cleanupAllScenes();
  document.querySelectorAll('.view-section').forEach((s) => s.classList.add('hidden'));
  document.querySelectorAll('.pp-nav-item, .pp-dock-item').forEach((a) => {
    if (a.dataset.route) a.classList.toggle('active', a.dataset.route === route);
  });

  const target = document.getElementById(`view-${route}`) || document.getElementById('view-dashboard');
  target.classList.remove('hidden');
  trigger3DEntrance(target);
  document.getElementById('page-title').textContent = ROUTE_TITLES[route] || 'Dashboard';

  const refreshAll = () => bootstrapUser().then(() => renderActiveRoute(state.route));

  try {
    if (route === 'dashboard') await renderDashboardView(target);
    else if (route === 'transactions' || route === 'transactions/new') await renderTransactionsView(target);
    else if (route === 'upcoming' || route === 'recurring') await renderUpcomingView(target);
    else if (route === 'calendar') await renderCalendarView(target);
    else if (route === 'import') await renderImportView(target, refreshAll);
    else if (route === 'budgets') await renderBudgetsView(target);
    else if (route === 'goals') await renderGoalsView(target);
    else if (route === 'reports') await renderReportsView(target);
    else if (route === 'email-settings') await renderEmailSettingsView(target);
    else if (route === 'settings') await renderSettingsView(target, refreshAll);
  } catch (err) {
    target.innerHTML = `<div class="pp-alert-danger p-4">Failed to load view: ${esc(err.message)}</div>`;
  }
}

function navigateTo(route, pushHistory = true) {
  const clean = ROUTE_TITLES[route] ? route : 'dashboard';
  state.route = clean;
  if (pushHistory) window.history.pushState({ route: clean }, '', `/${clean}`);
  setSidebarOpen(false);

  if (document.startViewTransition && !state.settings.reduced_motion) {
    document.startViewTransition(() => renderActiveRoute(clean));
  } else {
    renderActiveRoute(clean);
  }
}

async function bootstrapUser() {
  const [me, catRes, aiRes] = await Promise.all([
    api('/api/v1/auth/me'),
    api('/api/v1/categories'),
    api('/api/v1/ai/status')
  ]);
  state.user = me.user;
  state.settings = me.settings;
  state.categories = catRes.categories;
  state.aiStatus = aiRes;
  applyThemeAndMotion();
  document.getElementById('user-name-label').textContent = me.user.name;
  document.getElementById('user-email-label').textContent = me.user.email;
  const aiPill = document.getElementById('ai-status-pill');
  if (aiPill) aiPill.textContent = aiRes.geminiConfigured ? 'Gemini AI: Connected' : 'Smart Rules: Active';
  const chatMode = document.getElementById('ai-chat-mode');
  if (chatMode) chatMode.textContent = aiRes.geminiConfigured ? 'Assistant Ready · Grounded in ledger' : 'Rule Engine · Grounded in ledger';
}

// --- AUTH SCREEN WIRING (Link-based with smooth directional transitions) ---
const AUTH_COPY = {
  login: { title: 'Welcome back', subtitle: 'Sign in to your PaisaPilot ledger' },
  register: { title: 'Create your account', subtitle: 'Start tracking expenses and budgets in seconds' },
  reset: { title: 'Reset your password', subtitle: 'Enter your email to generate a reset token' }
};
let currentAuthMode = 'login';

function setAuthMode(mode, pushHistory = true) {
  const clean = AUTH_COPY[mode] ? mode : 'login';
  const order = { login: 0, register: 1, reset: 2 };
  const dirClass = order[clean] >= order[currentAuthMode] ? 'pp-auth-in-right' : 'pp-auth-in-left';
  currentAuthMode = clean;

  const headingWrap = document.getElementById('auth-heading-wrap');
  document.getElementById('auth-title').textContent = AUTH_COPY[clean].title;
  document.getElementById('auth-subtitle').textContent = AUTH_COPY[clean].subtitle;
  if (headingWrap) {
    headingWrap.classList.remove('pp-auth-in-right', 'pp-auth-in-left');
    void headingWrap.offsetWidth;
    headingWrap.classList.add(dirClass);
  }

  ['login', 'register', 'reset'].forEach((m) => {
    const form = document.getElementById(`form-${m}`);
    if (!form) return;
    const isActive = m === clean;
    form.classList.toggle('hidden', !isActive);
    if (isActive) {
      form.classList.remove('pp-auth-in-right', 'pp-auth-in-left');
      void form.offsetWidth;
      form.classList.add(dirClass);
    }
  });
  document.getElementById('auth-alert').classList.add('hidden');

  if (pushHistory) {
    const urlPath = clean === 'register' ? '/register' : clean === 'reset' ? '/reset' : '/auth';
    window.history.pushState({ authMode: clean }, '', urlPath);
  }
}

function showAuthAlert(msg, isInfo = false) {
  const el = document.getElementById('auth-alert');
  el.textContent = msg;
  el.className = `rounded-lg px-3.5 py-2.5 text-xs font-medium ${
    isInfo ? 'pp-alert-info' : 'pp-alert-danger'
  }`;
  el.classList.remove('hidden');
}

document.querySelectorAll('[data-auth-link]').forEach((a) => {
  a.addEventListener('click', (e) => {
    e.preventDefault();
    setAuthMode(a.dataset.authLink, true);
  });
});

document.querySelectorAll('[data-toggle-pwd]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const inp = document.getElementById(btn.dataset.togglePwd);
    if (!inp) return;
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  });
});

document.getElementById('form-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    await api('/api/v1/auth/login', { method: 'POST', body: Object.fromEntries(fd.entries()) });
    await enterApp('dashboard');
  } catch (err) { showAuthAlert(err.message); }
});

document.getElementById('form-register').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    await api('/api/v1/auth/register', {
      method: 'POST',
      body: { email: fd.get('email'), name: fd.get('name'), password: fd.get('password'), timezone: fd.get('timezone') }
    });
    if (fd.get('loadDemo')) {
      await api('/api/v1/transactions/demo-seed', { method: 'POST' });
    }
    await enterApp('dashboard');
  } catch (err) { showAuthAlert(err.message); }
});

document.getElementById('form-reset').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    const r = await api('/api/v1/auth/password-reset/request', { method: 'POST', body: { email: fd.get('email') } });
    document.getElementById('reset-confirm-box').classList.remove('hidden');
    if (r.devResetToken) {
      document.getElementById('reset-token-input').value = r.devResetToken;
      showAuthAlert(`Reset token generated (dev preview): ${r.devResetToken}`, true);
    } else {
      showAuthAlert(r.message, true);
    }
  } catch (err) { showAuthAlert(err.message); }
});

document.getElementById('btn-confirm-reset').addEventListener('click', async () => {
  try {
    await api('/api/v1/auth/password-reset/confirm', {
      method: 'POST',
      body: {
        token: document.getElementById('reset-token-input').value,
        newPassword: document.getElementById('reset-new-password').value
      }
    });
    showAuthAlert('Password reset! You can now sign in.', true);
  } catch (err) { showAuthAlert(err.message); }
});

async function enterApp(initialRoute) {
  await bootstrapUser();
  document.getElementById('auth-shell').classList.add('hidden');
  document.getElementById('app-shell').classList.remove('hidden');
  navigateTo(initialRoute || 'dashboard', false);
  if (window.location.pathname === '/transactions/new') openTxModal();
}

// Global shell actions
document.querySelectorAll('.pp-nav-item, .pp-dock-item[data-route]').forEach((a) => {
  a.addEventListener('click', (e) => {
    e.preventDefault();
    navigateTo(a.dataset.route);
  });
});

document.getElementById('btn-quick-add')?.addEventListener('click', () => openTxModal());
document.getElementById('btn-dock-add')?.addEventListener('click', () => openTxModal());
document.getElementById('btn-open-sidebar')?.addEventListener('click', () => setSidebarOpen(true));
document.getElementById('btn-mobile-more')?.addEventListener('click', () => setSidebarOpen(true));
document.getElementById('btn-close-sidebar')?.addEventListener('click', () => setSidebarOpen(false));
document.getElementById('sidebar-backdrop')?.addEventListener('click', () => setSidebarOpen(false));
document.getElementById('btn-logout').addEventListener('click', async () => {
  await api('/api/v1/auth/logout', { method: 'POST' });
  window.location.href = '/auth';
});

document.getElementById('btn-toggle-theme').addEventListener('click', async () => {
  state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
  applyThemeAndMotion();
  await api('/api/v1/settings', { method: 'PUT', body: { theme: state.settings.theme } });
});

document.getElementById('btn-toggle-3d').addEventListener('click', async () => {
  state.settings.enable_3d = !state.settings.enable_3d;
  applyThemeAndMotion();
  await api('/api/v1/settings', { method: 'PUT', body: { enable_3d: state.settings.enable_3d } });
  if (state.route === 'dashboard') renderActiveRoute('dashboard');
});

// Floating round AI Insights chatbot (bottom-right)
let aiChatLoaded = false;

function appendChatBubble(role, htmlBody) {
  const list = document.getElementById('ai-chat-messages');
  if (!list) return null;
  const wrap = document.createElement('div');
  wrap.className = role === 'user' ? 'flex justify-end' : 'flex justify-start';
  const bubble = document.createElement('div');
  bubble.className = role === 'user'
    ? 'pp-glass-accent max-w-[85%] rounded-2xl rounded-br-sm px-3 py-2 font-medium'
    : 'pp-chat-bubble-bot max-w-[90%] rounded-2xl rounded-bl-sm px-3 py-2 leading-relaxed';
  bubble.innerHTML = htmlBody;
  wrap.appendChild(bubble);
  list.appendChild(wrap);
  list.scrollTop = list.scrollHeight;
  return bubble;
}

async function ensureAiChatBootstrap() {
  if (aiChatLoaded) return;
  aiChatLoaded = true;
  const monthKey = state.monthKey || getTodayInUserTz().slice(0, 7);
  appendChatBubble('bot', `<strong>Hi ${esc(state.user?.name || 'there')}!</strong> Ask any question about your spending or budgets.`);
  try {
    const data = await api(`/api/v1/insights?monthKey=${encodeURIComponent(monthKey)}`);
    if (data.insights?.length) {
      const topHtml = data.insights.slice(0, 3).map((ins) => `<div class="mt-1"><strong>${esc(ins.title)}:</strong> ${esc(ins.detail)}</div>`).join('');
      appendChatBubble('bot', `<span class="text-[11px] font-semibold text-sky-600 dark:text-sky-400">Latest Insights (${esc(data.monthKey)})</span>${topHtml}`);
    }
    if (data.recurringCandidates?.length) {
      const repHtml = data.recurringCandidates.slice(0, 3).map((rc) => `<div class="flex justify-between gap-2 mt-1"><span>${esc(rc.merchant)} (${rc.cnt}x)</span><strong>${fmtINR(rc.amt)}</strong></div>`).join('');
      appendChatBubble('bot', `<span class="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">Repeat Merchants</span>${repHtml}`);
    }
  } catch {
    // Non-blocking: chat works even if initial insights summary isn't loaded
  }
}

async function askAiChat(question) {
  const q = String(question || '').trim();
  if (!q) return;
  const monthKey = state.monthKey || getTodayInUserTz().slice(0, 7);
  appendChatBubble('user', esc(q));
  const pending = appendChatBubble('bot', '<span class="text-slate-400">Analyzing your ledger...</span>');
  try {
    const res = await api('/api/v1/ai/ask', { method: 'POST', body: { question: q, monthKey } });
    if (pending) {
      const label = {
        gemini_ai: 'AI Assistant',
        ledger_answer: 'From your ledger',
        policy_guardrail: 'Notice'
      }[res.source] || 'Assistant';
      pending.innerHTML = `<div class="mb-1 text-[10px] font-semibold uppercase tracking-wide text-teal-700 dark:text-teal-400">${esc(label)}</div><div class="whitespace-pre-line">${esc(res.answer)}</div>`;
    }
  } catch (err) {
    if (pending) pending.textContent = err.message;
  }
}

document.getElementById('ai-chat-fab')?.addEventListener('click', () => {
  const panel = document.getElementById('ai-chat-panel');
  if (!panel) return;
  const opening = panel.classList.contains('hidden');
  panel.classList.toggle('hidden', !opening);
  if (opening) {
    ensureAiChatBootstrap();
    document.getElementById('ai-chat-input')?.focus();
  }
});

document.getElementById('btn-close-ai-chat')?.addEventListener('click', () => {
  document.getElementById('ai-chat-panel')?.classList.add('hidden');
});

document.querySelectorAll('.ai-chat-chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    ensureAiChatBootstrap().then(() => askAiChat(btn.dataset.q));
  });
});

document.getElementById('ai-chat-form')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const inp = document.getElementById('ai-chat-input');
  const q = inp.value;
  inp.value = '';
  ensureAiChatBootstrap().then(() => askAiChat(q));
});

window.addEventListener('popstate', () => {
  const pathRoute = window.location.pathname.replace(/^\/+/, '') || 'dashboard';
  if (state.user) navigateTo(pathRoute, false);
  else setAuthMode(pathRoute === 'register' ? 'register' : pathRoute === 'reset' ? 'reset' : 'login', false);
});

function dismissLaunchSplash() {
  const splash = document.getElementById('pp-launch-splash');
  if (!splash) return;
  const reduced = document.documentElement.dataset.reducedMotion === 'true'
    || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const delay = reduced ? 0 : 420;
  setTimeout(() => {
    splash.classList.add('is-leaving');
    setTimeout(() => splash.remove(), reduced ? 0 : 300);
  }, delay);
}

// Boot
(async () => {
  const path = window.location.pathname.replace(/^\/+/, '') || 'dashboard';
  const authModeFromPath = path === 'register' ? 'register' : path === 'reset' ? 'reset' : 'login';
  try {
    await enterApp(path === 'auth' || path === 'register' || path === 'reset' ? 'dashboard' : path);
  } catch {
    document.getElementById('app-shell').classList.add('hidden');
    document.getElementById('auth-shell').classList.remove('hidden');
    setAuthMode(authModeFromPath, false);
  } finally {
    dismissLaunchSplash();
  }
})();
