import { api, state, esc, fmtINR, showToast, showConfirm, showPrompt, getTodayInUserTz } from './api.js?v=22';

function pillClass(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'verified' || s === 'active' || s === 'processed' || s === 'sent') return 'pp-pill-verified';
  if (s === 'captured') return 'pp-pill-captured';
  if (s === 'possible_duplicate' || s === 'failed') return 'pp-pill-possible_duplicate';
  if (s === 'needs_review' || s === 'paused' || s === 'pending') return 'pp-pill-needs_review';
  return 'pp-pill-neutral';
}

// 5. IMPORT CENTER & PAYMENT IMAGE SCANNER
export async function renderImportView(root, onRefreshAll) {
  root.innerHTML = `<div class="skeleton h-40"></div>`;
  const batchesRes = await api('/api/v1/ingestion/batches');
  let previewData = null;
  let imageDrafts = [];
  let imageFile = null;
  let imagePreviewUrl = null;

  const revokePreview = () => {
    if (imagePreviewUrl) {
      URL.revokeObjectURL(imagePreviewUrl);
      imagePreviewUrl = null;
    }
  };

  const getSelectedStats = () => {
    let count = 0;
    let total = 0;
    for (const d of imageDrafts) {
      if (d.selected !== false) {
        count++;
        const n = Number(d.amountRupees);
        if (!Number.isNaN(n) && n > 0) total += n;
      }
    }
    return { count, total };
  };

  const syncDraftFromRow = (rowEl, idx) => {
    const d = imageDrafts[idx];
    if (!d || !rowEl) return;
    d.selected = rowEl.querySelector('.img-row-select')?.checked !== false;
    d.amountRupees = rowEl.querySelector('[data-field="amount"]')?.value ?? d.amountRupees;
    d.merchant = rowEl.querySelector('[data-field="merchant"]')?.value ?? d.merchant;
    d.type = rowEl.querySelector('[data-field="type"]')?.value ?? d.type;
    d.paymentMethod = rowEl.querySelector('[data-field="paymentMethod"]')?.value ?? d.paymentMethod;
    d.categoryId = rowEl.querySelector('[data-field="categoryId"]')?.value ?? d.categoryId;
    d.localDate = rowEl.querySelector('[data-field="localDate"]')?.value ?? d.localDate;
    d.reference = rowEl.querySelector('[data-field="referenceId"]')?.value ?? d.reference;
    d.notes = rowEl.querySelector('[data-field="notes"]')?.value ?? d.notes;
  };

  const render = () => {
    const paymentMethods = ['PhonePe UPI', 'Other UPI', 'Debit Card', 'Credit Card', 'Cash', 'Bank Transfer', 'Wallet', 'Other'];
    root.innerHTML = `
      <div class="space-y-4">
        <div class="grid gap-4 lg:grid-cols-2">
          <div class="pp-card space-y-3 p-4">
            <div>
              <h3 class="text-sm font-semibold">Upload Payment Image or Statement</h3>
              <p class="mt-0.5 text-xs text-slate-400">Upload a payment screenshot/receipt (PNG, JPG, WEBP) to detect payment details, or a CSV/PDF statement.</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <input type="file" id="imp-file" accept=".png,.jpg,.jpeg,.webp,.csv,.pdf" class="pp-input flex-1 text-xs">
              <button type="button" class="pp-btn pp-btn-primary pp-btn-sm" id="btn-imp-upload">Detect &amp; Preview</button>
            </div>
            <label class="pp-label">Or Paste CSV Statement Text
              <textarea id="imp-csv-text" rows="3" class="pp-input mt-1 font-mono text-xs" placeholder="Date,Merchant,Amount,Type,Reference&#10;2026-11-10,Swiggy,380.00,Debit,UTR991203"></textarea>
            </label>
            <button type="button" class="pp-btn pp-btn-secondary pp-btn-sm" id="btn-imp-paste">Preview Pasted CSV</button>
          </div>

          <div class="pp-card space-y-3 p-4">
            <h3 class="text-sm font-semibold">Recent Statement Imports</h3>
            ${batchesRes.batches.length === 0 ? `
              <div class="flex flex-col items-center justify-center gap-2 py-6 text-center">
                <img src="/images/empty-reports.svg" alt="" width="104">
                <div class="text-xs text-slate-400">No statement imports yet.</div>
              </div>
            ` : `
              <div class="overflow-x-auto">
                <table class="w-full text-left text-xs">
                  <thead class="border-b border-slate-500/20 text-[11px] uppercase tracking-wide text-slate-400">
                    <tr><th class="py-2 pr-3">File</th><th class="py-2 pr-3">Source</th><th class="py-2 pr-3">Imported</th><th class="py-2 pr-3">Dupes</th><th class="py-2">Failed</th></tr>
                  </thead>
                  <tbody class="divide-y divide-slate-500/15">
                    ${batchesRes.batches.map((b) => `
                      <tr>
                        <td class="py-2 pr-3 font-medium">${esc(b.filename)}</td>
                        <td class="py-2 pr-3">${esc(b.source_type.toUpperCase())}</td>
                        <td class="py-2 pr-3 text-emerald-400 font-semibold">${b.imported_rows}</td>
                        <td class="py-2 pr-3">${b.duplicate_rows}</td>
                        <td class="py-2 ${b.failed_rows ? 'text-rose-400 font-semibold' : ''}">${b.failed_rows}</td>
                      </tr>
                    `).join('')}
                  </tbody>
                </table>
              </div>
            `}
          </div>
        </div>

        ${imageDrafts.length > 0 ? (() => {
          const detectedAny = imageDrafts.some((d) => d.detected);
          const stats = getSelectedStats();
          return `
          <div class="pp-card space-y-4 p-4">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 class="text-sm font-semibold">Detected Payments (${imageDrafts.length})</h3>
                <p class="text-xs text-slate-400">${detectedAny ? `Found ${imageDrafts.length} payment(s) in this screenshot. Review, uncheck any you want to skip, or edit before saving all.` : 'Image attached. Enter or confirm payment details below.'}</p>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <button type="button" class="pp-btn pp-btn-ghost pp-btn-sm" id="btn-img-add-row">+ Add Row</button>
                <span class="pp-pill ${detectedAny ? 'pp-pill-verified' : 'pp-pill-needs_review'}">
                  ${detectedAny ? `${imageDrafts.length} Auto-Detected` : 'Manual Review'}
                </span>
              </div>
            </div>
            <div class="grid gap-4 lg:grid-cols-[220px_1fr]">
              <div class="pp-surface-sub p-2 flex flex-col items-center justify-start gap-2">
                ${imagePreviewUrl ? `<img src="${imagePreviewUrl}" alt="Uploaded payment screenshot" class="max-h-72 w-auto rounded-lg object-contain">` : ''}
                <div class="text-[11px] text-slate-400 text-center">Selected: <strong id="img-sel-count">${stats.count}</strong> · Total: <strong id="img-sel-total">₹${stats.total.toFixed(2)}</strong></div>
              </div>
              <form id="form-img-tx" class="space-y-3">
                <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <label class="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" id="img-select-all" class="h-4 w-4 rounded accent-sky-400" ${imageDrafts.every((d) => d.selected !== false) ? 'checked' : ''}>
                    <span>Select all (${imageDrafts.length})</span>
                  </label>
                  <button type="button" class="pp-btn pp-btn-ghost pp-btn-sm" id="btn-img-add-cat">+ New Category</button>
                </div>
                <div id="img-new-cat-row" class="hidden flex gap-1.5">
                  <input type="text" id="img-new-cat-name" placeholder="New category name (e.g. Fuel, Gym)" maxlength="40" class="pp-input text-xs flex-1">
                  <button type="button" class="pp-btn pp-btn-secondary pp-btn-sm shrink-0" id="btn-img-new-cat-save">Add Category</button>
                </div>
                <div class="space-y-3">
                  ${imageDrafts.map((d, idx) => `
                    <div class="pp-surface-sub img-payment-row p-3 space-y-2.5" data-row-idx="${idx}">
                      <div class="flex items-center justify-between gap-2">
                        <label class="flex items-center gap-2 text-xs font-semibold cursor-pointer">
                          <input type="checkbox" class="img-row-select h-4 w-4 rounded accent-sky-400" ${d.selected !== false ? 'checked' : ''}>
                          <span>Payment #${idx + 1}</span>
                          ${d.autoCreatedCategory ? `<span class="text-[10px] text-emerald-400">(New category: ${esc(d.categoryName)})</span>` : ''}
                        </label>
                        <button type="button" class="pp-btn pp-btn-ghost pp-btn-sm btn-img-remove-row" data-remove-idx="${idx}" aria-label="Remove payment">&times;</button>
                      </div>
                      <div class="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                        <label class="pp-label">Amount (INR)
                          <input type="number" step="0.01" min="0.01" data-field="amount" value="${esc(d.amountRupees || '')}" class="pp-input mt-1 text-xs">
                        </label>
                        <label class="pp-label">Merchant / Payee
                          <input type="text" data-field="merchant" value="${esc(d.merchant || '')}" placeholder="e.g. Swiggy, Zomato" class="pp-input mt-1 text-xs">
                        </label>
                        <label class="pp-label">Type
                          <select data-field="type" class="pp-input mt-1 text-xs">
                            ${['expense', 'income', 'transfer', 'refund'].map((tp) => `<option value="${tp}" ${d.type === tp ? 'selected' : ''}>${tp}</option>`).join('')}
                          </select>
                        </label>
                        <label class="pp-label">Date ${d.dateMissing ? `<span class="text-[10px] text-amber-400">(Verify date)</span>` : ''}
                          <input type="date" data-field="localDate" value="${esc(d.localDate || getTodayInUserTz())}" class="pp-input mt-1 text-xs">
                        </label>
                        <label class="pp-label">Payment Method
                          <select data-field="paymentMethod" class="pp-input mt-1 text-xs">
                            ${paymentMethods.map((m) => `<option value="${m}" ${d.paymentMethod === m ? 'selected' : ''}>${m}</option>`).join('')}
                          </select>
                        </label>
                        <label class="pp-label">Category
                          <select data-field="categoryId" class="pp-input mt-1 text-xs">
                            ${(state.categories || []).map((c) => `<option value="${c.id}" ${d.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
                          </select>
                        </label>
                        <label class="pp-label">Reference / UTR
                          <input type="text" data-field="referenceId" value="${esc(d.reference || '')}" class="pp-input mt-1 text-xs">
                        </label>
                        <label class="pp-label">Notes
                          <input type="text" data-field="notes" value="${esc(d.notes || '')}" class="pp-input mt-1 text-xs">
                        </label>
                      </div>
                    </div>
                  `).join('')}
                </div>
                <div class="flex flex-wrap justify-end gap-2 pt-2">
                  <button type="button" class="pp-btn pp-btn-ghost pp-btn-sm" id="btn-img-cancel">Discard All</button>
                  <button type="submit" class="pp-btn pp-btn-primary pp-btn-sm" id="btn-img-save-all">Save ${stats.count} Selected Payment(s)</button>
                </div>
              </form>
            </div>
          </div>
          `;
        })() : ''}

        ${previewData ? `
          <div class="pp-card space-y-3 p-4">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h3 class="text-sm font-semibold">Preview &amp; Column Mapping (${previewData.totalRows} rows in ${esc(previewData.filename)})</h3>
              <button type="button" class="pp-btn pp-btn-primary pp-btn-sm" id="btn-imp-commit">Commit ${previewData.totalRows} Row(s)</button>
            </div>
            <div class="grid gap-2.5 sm:grid-cols-4 lg:grid-cols-7">
              ${['date', 'merchant', 'amount', 'type', 'category', 'paymentMethod', 'reference'].map((field) => `
                <label class="pp-label">${field}
                  <select class="pp-input imp-map-select mt-1" data-field="${field}">
                    <option value="">(None)</option>
                    ${previewData.headers.map((h) => `<option value="${esc(h)}" ${previewData.suggestedMapping[field] === h ? 'selected' : ''}>${esc(h)}</option>`).join('')}
                  </select>
                </label>
              `).join('')}
            </div>
            <div class="overflow-x-auto">
              <table class="w-full text-left text-xs">
                <thead class="border-b border-slate-500/20 text-[11px] uppercase tracking-wide text-slate-400">
                  <tr>${previewData.headers.map((h) => `<th class="py-2 pr-3">${esc(h)}</th>`).join('')}</tr>
                </thead>
                <tbody class="divide-y divide-slate-500/15">
                  ${previewData.previewRows.map((r) => `<tr>${previewData.headers.map((h) => `<td class="py-1.5 pr-3">${esc(r[h])}</td>`).join('')}</tr>`).join('')}
                </tbody>
              </table>
            </div>
          </div>
        ` : ''}
      </div>
    `;

    root.querySelector('#btn-imp-upload')?.addEventListener('click', async () => {
      const f = root.querySelector('#imp-file')?.files?.[0];
      if (!f) return showToast('Choose an image, CSV, or PDF file first', true);
      const fd = new FormData();
      fd.append('file', f);
      const lower = f.name.toLowerCase();
      const isImg = f.type.startsWith('image/') || /\.(png|jpe?g|webp)$/.test(lower);
      const isPdf = lower.endsWith('.pdf');
      try {
        if (isImg) {
          showToast('Scanning screenshot for all payments...');
          const res = await api('/api/v1/ingestion/import/image-preview', { method: 'POST', body: fd });
          if (Array.isArray(res.categories)) state.categories = res.categories;
          revokePreview();
          imageFile = f;
          imagePreviewUrl = URL.createObjectURL(f);
          const list = Array.isArray(res.drafts) && res.drafts.length > 0
            ? res.drafts
            : (res.draft ? [res.draft] : []);
          imageDrafts = list.map((d) => ({ ...d, selected: true }));
          previewData = null;
          const autoCats = Array.from(new Set(imageDrafts.filter((d) => d.autoCreatedCategory && d.categoryName).map((d) => d.categoryName)));
          if (res.detected && imageDrafts.length > 1) {
            showToast(`Detected ${imageDrafts.length} payments in screenshot${autoCats.length ? ` · Added: ${autoCats.join(', ')}` : ''}`);
          } else if (autoCats.length) {
            showToast(`Auto-added category: ${autoCats.join(', ')}`);
          } else if (!res.detected) {
            showToast('Could not auto-read payments from image — please fill details manually', true);
          }
          render();
        } else {
          revokePreview();
          imageDrafts = [];
          imageFile = null;
          previewData = await api(isPdf ? '/api/v1/ingestion/import/pdf-preview' : '/api/v1/ingestion/import/csv-preview', { method: 'POST', body: fd });
          previewData.sourceType = isPdf ? 'pdf' : 'csv';
          render();
        }
      } catch (e) { showToast(e.message, true); }
    });

    root.querySelector('#btn-imp-paste')?.addEventListener('click', async () => {
      const csvText = root.querySelector('#imp-csv-text').value;
      try {
        revokePreview();
        imageDrafts = [];
        imageFile = null;
        previewData = await api('/api/v1/ingestion/import/csv-preview', { method: 'POST', body: { csvText } });
        previewData.sourceType = 'csv';
        render();
      } catch (e) { showToast(e.message, true); }
    });

    root.querySelector('#btn-img-cancel')?.addEventListener('click', () => {
      revokePreview();
      imageDrafts = [];
      imageFile = null;
      render();
    });

    const updateSelectionSummary = () => {
      const s = getSelectedStats();
      const cEl = root.querySelector('#img-sel-count');
      const tEl = root.querySelector('#img-sel-total');
      const btn = root.querySelector('#btn-img-save-all');
      if (cEl) cEl.textContent = String(s.count);
      if (tEl) tEl.textContent = `₹${s.total.toFixed(2)}`;
      if (btn) btn.textContent = `Save ${s.count} Selected Payment(s)`;
    };

    root.querySelector('#img-select-all')?.addEventListener('change', (e) => {
      const checked = e.target.checked;
      imageDrafts.forEach((d) => { d.selected = checked; });
      root.querySelectorAll('.img-row-select').forEach((cb) => { cb.checked = checked; });
      updateSelectionSummary();
    });

    root.querySelectorAll('.img-payment-row').forEach((rowEl) => {
      const idx = Number(rowEl.dataset.rowIdx);
      rowEl.querySelectorAll('input, select').forEach((el) => {
        el.addEventListener('input', () => {
          syncDraftFromRow(rowEl, idx);
          updateSelectionSummary();
        });
        el.addEventListener('change', () => {
          syncDraftFromRow(rowEl, idx);
          updateSelectionSummary();
        });
      });
    });

    root.querySelectorAll('.btn-img-remove-row').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.removeIdx);
        imageDrafts.splice(idx, 1);
        render();
      });
    });

    root.querySelector('#btn-img-add-row')?.addEventListener('click', () => {
      root.querySelectorAll('.img-payment-row').forEach((rowEl) => syncDraftFromRow(rowEl, Number(rowEl.dataset.rowIdx)));
      const fallbackCat = (state.categories || []).find((c) => c.slug === 'uncategorized') || state.categories?.[0];
      imageDrafts.push({
        selected: true,
        detected: false,
        amountRupees: '',
        merchant: '',
        type: 'expense',
        paymentMethod: 'PhonePe UPI',
        categoryId: fallbackCat?.id || null,
        categoryName: fallbackCat?.name || 'Uncategorized',
        localDate: getTodayInUserTz(),
        reference: '',
        notes: ''
      });
      render();
    });

    root.querySelector('#btn-img-add-cat')?.addEventListener('click', () => {
      const row = root.querySelector('#img-new-cat-row');
      row?.classList.toggle('hidden');
      if (!row?.classList.contains('hidden')) root.querySelector('#img-new-cat-name')?.focus();
    });

    root.querySelector('#btn-img-new-cat-save')?.addEventListener('click', async () => {
      root.querySelectorAll('.img-payment-row').forEach((rowEl) => syncDraftFromRow(rowEl, Number(rowEl.dataset.rowIdx)));
      const input = root.querySelector('#img-new-cat-name');
      const name = (input?.value || '').trim();
      if (name.length < 2) return showToast('Enter at least 2 characters for category name', true);
      try {
        const res = await api('/api/v1/categories', { method: 'POST', body: { name, kind: 'expense' } });
        const catRes = await api('/api/v1/categories');
        state.categories = catRes.categories;
        showToast(res.created ? `Category "${res.category.name}" added` : `Category "${res.category.name}" already exists`);
        render();
      } catch (err) { showToast(err.message, true); }
    });

    root.querySelector('#form-img-tx')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      root.querySelectorAll('.img-payment-row').forEach((rowEl) => syncDraftFromRow(rowEl, Number(rowEl.dataset.rowIdx)));
      const toSave = imageDrafts.filter((d) => d.selected !== false);
      if (toSave.length === 0) return showToast('Select at least one payment to save', true);

      for (let i = 0; i < toSave.length; i++) {
        const d = toSave[i];
        const amt = Number(d.amountRupees);
        if (Number.isNaN(amt) || amt <= 0) {
          return showToast(`Payment "${d.merchant || `#${i + 1}`}" needs a valid amount > 0`, true);
        }
        if (!String(d.merchant || '').trim()) {
          return showToast(`Payment #${i + 1} needs a merchant/payee name`, true);
        }
      }

      const saveBtn = root.querySelector('#btn-img-save-all');
      if (saveBtn) saveBtn.disabled = true;

      let savedCount = 0;
      let failedCount = 0;
      let firstSavedId = null;

      try {
        showToast(`Saving ${toSave.length} payment(s)...`);
        for (const d of toSave) {
          try {
            const res = await api('/api/v1/transactions', {
              method: 'POST',
              body: {
                amount: String(d.amountRupees),
                merchant: String(d.merchant).trim(),
                type: d.type || 'expense',
                paymentMethod: d.paymentMethod || 'PhonePe UPI',
                categoryId: d.categoryId || null,
                localDate: d.localDate || getTodayInUserTz(),
                referenceId: d.reference || null,
                notes: d.notes || '',
                importSource: 'receipt_scan',
                reconciliationStatus: 'verified'
              }
            });
            savedCount++;
            if (!firstSavedId && res.transaction?.id) firstSavedId = res.transaction.id;
          } catch {
            failedCount++;
          }
        }
        if (firstSavedId && imageFile) {
          try {
            const rfd = new FormData();
            rfd.append('receipt', imageFile);
            await api(`/api/v1/transactions/${firstSavedId}/receipt`, { method: 'POST', body: rfd });
          } catch {
            // Non-fatal if ephemeral upload fails
          }
        }
        showToast(
          failedCount === 0
            ? `Saved ${savedCount} payment(s) to ledger`
            : `Saved ${savedCount} payment(s), ${failedCount} failed`,
          failedCount > 0 && savedCount === 0
        );
        revokePreview();
        imageDrafts = [];
        imageFile = null;
        if (onRefreshAll) onRefreshAll();
        else renderImportView(root, onRefreshAll);
      } finally {
        if (saveBtn) saveBtn.disabled = false;
      }
    });

    root.querySelector('#btn-imp-commit')?.addEventListener('click', async () => {
      const mapping = {};
      root.querySelectorAll('.imp-map-select').forEach((s) => { if (s.value) mapping[s.dataset.field] = s.value; });
      try {
        const res = await api('/api/v1/ingestion/import/commit', {
          method: 'POST',
          body: { rows: previewData.rows, mapping, sourceType: previewData.sourceType, filename: previewData.filename }
        });
        showToast(`Imported ${res.importedRows} transactions (${res.duplicateRows} duplicates skipped, ${res.failedRows} failed).`);
        previewData = null;
        if (onRefreshAll) onRefreshAll();
        renderImportView(root, onRefreshAll);
      } catch (e) { showToast(e.message, true); }
    });
  };
  render();
}

// 7. BUDGETS
export async function renderBudgetsView(root) {
  root.innerHTML = `<div class="skeleton h-40"></div>`;
  const monthKey = state.monthKey || getTodayInUserTz().slice(0, 7);
  const [data, customData] = await Promise.all([
    api(`/api/v1/budgets?monthKey=${encodeURIComponent(monthKey)}`),
    api('/api/v1/budgets/custom')
  ]);
  const customBudgets = customData.customBudgets || [];
  const spentMap = new Map((data.spentByCategory || []).map((c) => [c.categoryId, c.totalPaise]));
  const limitMap = new Map((data.categoryLimits || []).map((l) => [l.category_id, l.limit_paise]));
  const overall = Number(data.budget?.overall_limit_paise || 0);
  const daily = Number(data.budget?.daily_limit_paise || 0);
  const todaySpent = Number(data.todaySpentPaise || 0);
  const pct = overall > 0 ? Math.min(100, Math.round((data.netSpentPaise / overall) * 100)) : 0;
  const dailyPct = daily > 0 ? Math.min(100, Math.round((todaySpent / daily) * 100)) : 0;
  const todayStr = data.todayDate || getTodayInUserTz();
  const [my, mm] = String(data.monthKey || monthKey).split('-').map(Number);
  const defStart = `${data.monthKey}-01`;
  const defEnd = my && mm ? `${data.monthKey}-${String(new Date(my, mm, 0).getDate()).padStart(2, '0')}` : `${data.monthKey}-31`;
  const pStart = data.budget?.period_start || data.budgetPeriodStart || defStart;
  const pEnd = data.budget?.period_end || data.budgetPeriodEnd || defEnd;
  const isCustomPeriod = Boolean(data.budgetIsCustomPeriod || (data.budget?.period_start && data.budget?.period_end));

  root.innerHTML = `
    <div class="pp-card space-y-5 p-4 sm:p-5">
      <div class="grid gap-3 md:grid-cols-2">
        <div class="pp-surface-sub space-y-2 p-3.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 class="text-sm font-semibold">${isCustomPeriod ? 'Budget Period' : `Monthly Budget (${esc(data.monthKey)})`}</h3>
              <div class="pp-num text-[11px] text-slate-400">${esc(pStart)} &rarr; ${esc(pEnd)}</div>
            </div>
            <strong class="pp-num text-xs sm:text-sm">${overall > 0 ? `${fmtINR(data.netSpentPaise)} / ${fmtINR(overall)} (${pct}%)` : 'Not set'}</strong>
          </div>
          <div class="pp-progress-track">
            <div class="pp-bar-grow h-full rounded-full transition-all duration-300 ${pct >= 100 ? 'bg-rose-500' : pct >= 75 ? 'bg-amber-500' : 'bg-teal-600 dark:bg-teal-400'}" style="width:${pct}%"></div>
          </div>
        </div>

        <div class="pp-surface-sub space-y-2 p-3.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 class="text-sm font-semibold">Daily Budget (${esc(todayStr)})</h3>
              <div class="text-[11px] text-slate-400">Sends email immediately if exceeded</div>
            </div>
            <strong class="pp-num text-xs sm:text-sm">${daily > 0 ? `${fmtINR(todaySpent)} / ${fmtINR(daily)} (${dailyPct}%)` : 'Not set'}</strong>
          </div>
          <div class="pp-progress-track">
            <div class="pp-bar-grow h-full rounded-full transition-all duration-300 ${dailyPct >= 100 ? 'bg-rose-500' : dailyPct >= 75 ? 'bg-amber-500' : 'bg-teal-600 dark:bg-teal-400'}" style="width:${dailyPct}%"></div>
          </div>
        </div>
      </div>

      <form id="form-budget" class="space-y-4">
        <div class="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
          <label class="pp-label">Budget Limit (INR)
            <input type="number" step="1" min="0" name="overallLimit" value="${overall ? (overall / 100).toFixed(0) : ''}" placeholder="20000" required class="pp-input pp-num">
          </label>
          <label class="pp-label">Start Date (custom cycle)
            <input type="date" name="periodStart" value="${esc(pStart)}" class="pp-input">
          </label>
          <label class="pp-label">End Date (custom cycle)
            <input type="date" name="periodEnd" value="${esc(pEnd)}" class="pp-input">
          </label>
          <label class="pp-label">Daily Budget (INR)
            <input type="number" step="1" min="0" name="dailyLimit" value="${daily ? (daily / 100).toFixed(0) : ''}" placeholder="500 (optional)" class="pp-input pp-num">
          </label>
        </div>

        <div class="grid gap-3 grid-cols-1 sm:grid-cols-3 items-end">
          <label class="pp-label">Alert Thresholds (%)
            <input type="text" name="thresholds" value="${esc((data.budget?.alertThresholds || [50, 75, 90, 100]).join(','))}" class="pp-input">
          </label>
          <label class="flex items-center gap-2 pb-2 text-xs">
            <input type="checkbox" name="rolloverEnabled" class="h-4 w-4 rounded accent-teal-600" ${data.budget?.rollover_enabled ? 'checked' : ''}>
            <span>Enable unspent rollover</span>
          </label>
          <button type="button" id="btn-reset-month-dates" class="pp-btn-ghost pp-btn-sm w-full sm:w-auto sm:justify-self-end">Use Full Calendar Month</button>
        </div>

        <div>
          <h4 class="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Per-Category Limits</h4>
          <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            ${state.categories.filter((c) => c.kind === 'expense').map((c) => {
              const lim = limitMap.get(c.id) || 0;
              const sp = spentMap.get(c.id) || 0;
              return `
                <div class="pp-surface-sub space-y-2 p-3">
                  <div class="flex items-center justify-between gap-2">
                    <span class="flex items-center gap-2 text-xs font-semibold"><img src="${c.icon_path}" alt="" width="20" height="20">${esc(c.name)}</span>
                    <span class="text-[11px] text-slate-400">Spent ${fmtINR(sp)}</span>
                  </div>
                  <input type="number" step="1" min="0" class="pp-input cat-limit-input text-xs" data-cat-id="${c.id}" value="${lim ? (lim / 100).toFixed(0) : ''}" placeholder="Limit ₹ (optional)">
                </div>
              `;
            }).join('')}
          </div>
        </div>

        <button type="submit" class="pp-btn pp-btn-primary">Save Budget Settings</button>
      </form>
    </div>

    ${customBudgets.length ? `
      <div class="pp-card mt-4 space-y-3 p-4">
        <div class="text-xs font-medium text-slate-400">Saved separate date-range entries — click <strong>Use Dates</strong> to apply them directly to your main Budget above, or remove duplicates.</div>
        <div class="space-y-2">
          ${customBudgets.map((cb) => `
            <div class="pp-surface-sub px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div class="min-w-0">
                <strong>${esc(cb.name)}</strong>
                <span class="pp-num text-slate-400 ml-1.5">${esc(cb.start_date)} &rarr; ${esc(cb.end_date)} · ${fmtINR(cb.limit_paise)}</span>
              </div>
              <div class="flex items-center gap-2 shrink-0">
                <button type="button" class="pp-btn-secondary pp-btn-sm" data-apply-cbudget="${cb.id}" data-start="${esc(cb.start_date)}" data-end="${esc(cb.end_date)}" data-limit="${Math.round(cb.limit_paise / 100)}">Use Dates</button>
                <button type="button" class="pp-btn-ghost pp-btn-sm px-2 text-rose-500" data-del-cbudget="${cb.id}" aria-label="Delete">&times;</button>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    ` : ''}
  `;

  root.querySelector('#btn-reset-month-dates')?.addEventListener('click', () => {
    const sInp = root.querySelector('[name="periodStart"]');
    const eInp = root.querySelector('[name="periodEnd"]');
    if (sInp) sInp.value = defStart;
    if (eInp) eInp.value = defEnd;
  });

  root.querySelectorAll('[data-apply-cbudget]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api('/api/v1/budgets', {
          method: 'PUT',
          body: {
            monthKey: data.monthKey,
            overallLimit: btn.dataset.limit,
            dailyLimit: daily ? (daily / 100).toFixed(0) : '',
            periodStart: btn.dataset.start,
            periodEnd: btn.dataset.end,
            alertThresholds: data.budget?.alertThresholds || [50, 75, 90, 100],
            rolloverEnabled: Boolean(data.budget?.rollover_enabled)
          }
        });
        await api(`/api/v1/budgets/custom/${btn.dataset.applyCbudget}`, { method: 'DELETE' });
        showToast('Applied dates to main Budget!');
        renderBudgetsView(root);
      } catch (err) { showToast(err.message, true); }
    });
  });

  root.querySelectorAll('[data-del-cbudget]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const ok = await showConfirm({
        title: 'Remove saved entry?',
        message: 'This extra budget entry will be removed. Your transactions are untouched.',
        confirmText: 'Remove',
        danger: true
      });
      if (!ok) return;
      await api(`/api/v1/budgets/custom/${btn.dataset.delCbudget}`, { method: 'DELETE' });
      showToast('Removed');
      renderBudgetsView(root);
    });
  });

  root.querySelector('#form-budget').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const categoryLimits = [];
    root.querySelectorAll('.cat-limit-input').forEach((inp) => {
      if (Number(inp.value) > 0) categoryLimits.push({ categoryId: inp.dataset.catId, limit: inp.value });
    });
    const alertThresholds = String(fd.get('thresholds') || '50,75,90,100').split(',').map((x) => Number(x.trim())).filter(Boolean);
    try {
      await api('/api/v1/budgets', {
        method: 'PUT',
        body: {
          monthKey: data.monthKey,
          overallLimit: fd.get('overallLimit'),
          dailyLimit: fd.get('dailyLimit'),
          periodStart: fd.get('periodStart'),
          periodEnd: fd.get('periodEnd'),
          alertThresholds,
          resetDay: Number(fd.get('resetDay') || 1),
          rolloverEnabled: Boolean(fd.get('rolloverEnabled')),
          categoryLimits
        }
      });
      showToast('Budget updated');
      renderBudgetsView(root);
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

// 9. SAVINGS GOALS
export async function renderGoalsView(root) {
  root.innerHTML = `<div class="skeleton h-40"></div>`;
  const { goals } = await api('/api/v1/goals');
  root.innerHTML = `
    <div class="space-y-4">
      <div class="pp-card space-y-3 p-4">
        <h3 class="text-sm font-semibold">Create Savings Goal</h3>
        <form id="form-goal" class="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <label class="pp-label">Goal Name <input type="text" name="name" required placeholder="Emergency Fund" class="pp-input mt-1"></label>
          <label class="pp-label">Target (INR) <input type="number" step="1" min="1" name="target" required placeholder="150000" class="pp-input mt-1"></label>
          <label class="pp-label">Saved (INR) <input type="number" step="1" min="0" name="current" value="0" class="pp-input mt-1"></label>
          <label class="pp-label">Target Date <input type="date" name="targetDate" class="pp-input mt-1"></label>
          <label class="pp-label">Monthly (INR) <input type="number" step="1" min="0" name="monthlyContribution" placeholder="10000" class="pp-input mt-1"></label>
          <div class="self-end"><button type="submit" class="pp-btn pp-btn-primary w-full">Add Goal</button></div>
        </form>
      </div>

      <div class="grid gap-4 md:grid-cols-2">
        ${goals.length === 0 ? `
          <div class="pp-card flex flex-col items-center justify-center gap-2 p-6 text-center md:col-span-2">
            <img src="/images/empty-budgets.svg" alt="" width="108">
            <div class="text-xs text-slate-400">No savings goals yet.</div>
          </div>
        ` : goals.map((g) => {
          const pct = Math.min(100, Math.round((g.current_paise / g.target_paise) * 100));
          return `
            <div class="pp-card space-y-3 p-4">
              <div class="flex items-center justify-between gap-2">
                <strong class="text-sm">${esc(g.name)}</strong>
                <span class="pp-pill pp-pill-verified">${pct}% · ${esc(g.status)}</span>
              </div>
              <div class="text-xs text-slate-400">${fmtINR(g.current_paise)} of ${fmtINR(g.target_paise)} ${g.target_date ? '· Target ' + esc(g.target_date) : ''}</div>
              <div class="h-2 w-full overflow-hidden rounded-full bg-slate-500/20">
                <div class="h-full rounded-full bg-emerald-400 transition-all duration-300" style="width:${pct}%"></div>
              </div>
              <div class="flex flex-wrap gap-2">
                <button type="button" class="pp-btn pp-btn-secondary pp-btn-sm" data-goal-add="${g.id}">+ ₹1,000</button>
                <button type="button" class="pp-btn pp-btn-ghost pp-btn-sm" data-goal-custom="${g.id}">Add Custom</button>
                <button type="button" class="pp-btn pp-btn-danger pp-btn-sm" data-goal-del="${g.id}">Delete</button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    </div>
  `;

  root.querySelector('#form-goal').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await api('/api/v1/goals', { method: 'POST', body: Object.fromEntries(fd.entries()) });
    showToast('Goal created');
    renderGoalsView(root);
  });

  root.querySelectorAll('[data-goal-add]').forEach((b) => {
    b.addEventListener('click', async () => {
      await api(`/api/v1/goals/${b.dataset.goalAdd}`, { method: 'PATCH', body: { deltaAmount: 1000, action: 'add' } });
      showToast('Added ₹1,000 to goal');
      renderGoalsView(root);
    });
  });

  root.querySelectorAll('[data-goal-custom]').forEach((b) => {
    b.addEventListener('click', async () => {
      const val = await showPrompt({
        title: 'Add contribution',
        message: 'Enter the INR amount to add to this savings goal.',
        type: 'number',
        step: '1',
        min: '1',
        placeholder: 'e.g. 2500',
        confirmText: 'Add Amount'
      });
      if (!val || Number.isNaN(Number(val)) || Number(val) <= 0) return;
      await api(`/api/v1/goals/${b.dataset.goalCustom}`, { method: 'PATCH', body: { deltaAmount: Number(val), action: 'add' } });
      showToast('Contribution added');
      renderGoalsView(root);
    });
  });

  root.querySelectorAll('[data-goal-del]').forEach((b) => {
    b.addEventListener('click', async () => {
      const ok = await showConfirm({
        title: 'Delete savings goal?',
        message: 'This goal and its progress will be removed.',
        confirmText: 'Delete',
        danger: true
      });
      if (!ok) return;
      await api(`/api/v1/goals/${b.dataset.goalDel}`, { method: 'DELETE' });
      showToast('Goal deleted');
      renderGoalsView(root);
    });
  });
}

// 12. REPORTS & EXPORTS
export async function renderReportsView(root) {
  const monthKey = state.monthKey || getTodayInUserTz().slice(0, 7);
  const start = `${monthKey}-01`;
  const end = getTodayInUserTz();
  root.innerHTML = `
    <div class="pp-card max-w-3xl space-y-4 p-4">
      <div>
        <h3 class="text-sm font-semibold">Statements &amp; Data Exports</h3>
        <p class="mt-0.5 text-xs text-slate-400">Download a modern executive PDF financial statement (with KPIs, budget tracking, category bars, and ledger table), CSV spreadsheet, or full JSON export for any date range.</p>
      </div>
      <div class="grid gap-3 sm:grid-cols-2">
        <label class="pp-label">Start Date <input type="date" id="rep-start" value="${start}" class="pp-input mt-1"></label>
        <label class="pp-label">End Date <input type="date" id="rep-end" value="${end}" class="pp-input mt-1"></label>
      </div>
      <div class="flex flex-col sm:flex-row sm:flex-wrap gap-2">
        <a class="pp-btn pp-btn-primary pp-btn-sm" id="btn-dl-csv" href="/api/v1/reports/export/csv?startDate=${start}&endDate=${end}">Download CSV</a>
        <a class="pp-btn pp-btn-secondary pp-btn-sm" id="btn-dl-pdf" href="/api/v1/reports/export/pdf?startDate=${start}&endDate=${end}">Download PDF</a>
        <a class="pp-btn pp-btn-ghost pp-btn-sm" href="/api/v1/reports/export/json">Export JSON</a>
      </div>
    </div>
  `;
  const syncLinks = () => {
    const s = root.querySelector('#rep-start').value;
    const e = root.querySelector('#rep-end').value;
    root.querySelector('#btn-dl-csv').href = `/api/v1/reports/export/csv?startDate=${s}&endDate=${e}`;
    root.querySelector('#btn-dl-pdf').href = `/api/v1/reports/export/pdf?startDate=${s}&endDate=${e}`;
  };
  root.querySelector('#rep-start').addEventListener('change', syncLinks);
  root.querySelector('#rep-end').addEventListener('change', syncLinks);
}

// 13. BREVO 11 PM EMAIL SETTINGS
export async function renderEmailSettingsView(root) {
  root.innerHTML = `<div class="skeleton h-40"></div>`;
  const [emailCfg, preview] = await Promise.all([
    api('/api/v1/email/settings'),
    api('/api/v1/email/preview')
  ]);

  root.innerHTML = `
    <div class="space-y-4">
      ${!emailCfg.brevoConfigured ? `
        <div class="pp-alert-warning">
          <strong class="text-amber-700 dark:text-amber-300">Brevo Credentials Needed:</strong> Set <code>BREVO_API_KEY</code> and verified <code>BREVO_SENDER_EMAIL</code> in server <code>.env</code> to dispatch live emails. Preview &amp; schedule configuration remain active.
        </div>
      ` : ''}

      <div class="grid gap-4 lg:grid-cols-2">
        <div class="pp-card space-y-3 p-4">
          <h3 class="text-sm font-semibold">Summary &amp; Budget Alert Settings</h3>
          <p class="text-xs text-slate-400">Receive your weekly summary every Sunday at 11:00 PM, plus an automatic <strong>Monthly / Period Summary</strong> on your Budget End Date. Daily alerts send immediately (max 1 budget alert per day).</p>
          ${emailCfg.periodSummarySchedule ? `
            <div class="pp-surface-sub px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <div class="font-medium">${emailCfg.periodSummarySchedule.isCustomPeriod ? 'Custom Period Summary' : 'Calendar Month Summary'}</div>
                <div class="pp-num text-[11px] text-slate-400">Sends on <strong>${esc(emailCfg.periodSummarySchedule.endDate)}</strong> at ${esc(emailCfg.periodSummarySchedule.sendTime)} (covering ${esc(emailCfg.periodSummarySchedule.startDate)} &rarr; ${esc(emailCfg.periodSummarySchedule.endDate)})</div>
              </div>
              <button type="button" class="pp-btn-ghost pp-btn-sm" id="btn-go-budget-dates">Edit Dates</button>
            </div>
          ` : ''}
          <form id="form-email-cfg" class="space-y-3">
            <label class="pp-label">Recipient Email
              <input type="email" name="email_recipient" value="${esc(emailCfg.settings.email_recipient)}" required class="pp-input mt-1">
            </label>
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="pp-pill ${emailCfg.settings.email_verified ? 'pp-pill-verified' : 'pp-pill-needs_review'}">
                ${emailCfg.settings.email_verified ? 'Email Confirmed' : 'Confirmation Required'}
              </span>
              <button type="button" class="pp-btn pp-btn-secondary pp-btn-sm" id="btn-verify-email">Confirm Email Address</button>
            </div>
            <div id="verify-code-box" class="hidden flex gap-2">
              <input type="text" id="verify-code-input" placeholder="6-digit code" class="pp-input flex-1 text-xs">
              <button type="button" class="pp-btn pp-btn-primary pp-btn-sm" id="btn-confirm-code">Verify</button>
            </div>
            <div class="grid gap-3 sm:grid-cols-2">
              <label class="pp-label">Sunday Delivery Time
                <input type="time" name="daily_email_time" value="${esc(emailCfg.settings.daily_email_time || '23:00')}" class="pp-input mt-1">
              </label>
              <label class="pp-label">Timezone
                <select name="timezone" class="pp-input mt-1">
                  ${['Asia/Kolkata', 'UTC', 'America/New_York', 'Europe/London', 'Asia/Singapore'].map((tz) => `<option value="${tz}" ${emailCfg.settings.timezone === tz ? 'selected' : ''}>${tz}</option>`).join('')}
                </select>
              </label>
            </div>
            <label class="flex items-center gap-2 text-xs">
              <input type="checkbox" name="daily_email_enabled" ${emailCfg.settings.daily_email_enabled ? 'checked' : ''}>
              <span>Enable automatic Sunday night expenses email (11:00 PM)</span>
            </label>
            <div class="flex flex-wrap gap-2">
              <button type="submit" class="pp-btn pp-btn-primary pp-btn-sm">Save Schedule</button>
              <button type="button" class="pp-btn pp-btn-secondary pp-btn-sm" id="btn-send-test">Send Test</button>
              <button type="button" class="pp-btn pp-btn-ghost pp-btn-sm" id="btn-send-today">Send Weekly Now</button>
              <button type="button" class="pp-btn pp-btn-ghost pp-btn-sm" id="btn-send-period">Send Period Summary</button>
            </div>
          </form>
        </div>

        <div class="pp-card space-y-3 p-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 class="text-sm font-semibold">Email Preview</h3>
            <div class="flex gap-1.5">
              <button type="button" class="pp-btn pp-btn-primary pp-btn-sm" id="btn-prev-digest">Sunday Digest</button>
              <button type="button" class="pp-btn pp-btn-secondary pp-btn-sm" id="btn-prev-alert">Daily Alert (Instant)</button>
            </div>
          </div>
          <iframe id="email-preview-frame" title="PaisaPilot Email Preview" srcdoc="${esc(preview.html)}" class="h-[360px] sm:h-[420px] w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white"></iframe>
        </div>
      </div>

      <div class="pp-card p-0 overflow-hidden">
        <div class="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
          <h3 class="text-sm font-semibold">Delivery Logs</h3>
        </div>
        <!-- Mobile card list -->
        <div class="pp-mobile-only divide-y divide-slate-200 dark:divide-slate-800 px-4">
          ${emailCfg.logs.length === 0 ? `<div class="py-4 text-xs text-slate-400">No email dispatches recorded yet.</div>` : emailCfg.logs.map((l) => `
            <div class="py-3 space-y-1 text-xs">
              <div class="flex items-center justify-between gap-2">
                <strong class="font-medium truncate">${esc(l.report_type.replace(/_/g, ' '))}</strong>
                <span class="pp-pill ${pillClass(l.status)} shrink-0">${esc(l.status)}</span>
              </div>
              <div class="pp-num text-[11px] text-slate-400">${esc(l.created_at.slice(0, 19).replace('T', ' '))} · ${esc(l.recipient_email)}</div>
              ${l.failure_reason ? `<div class="text-[11px] text-rose-600 dark:text-rose-400 break-words">${esc(l.failure_reason)}</div>` : ''}
            </div>
          `).join('')}
        </div>
        <!-- Desktop table -->
        <div class="pp-desktop-only overflow-x-auto">
          <table class="w-full text-left text-xs">
            <thead class="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 text-[11px] font-medium uppercase tracking-wide text-slate-400">
              <tr><th class="py-2.5 pl-4 pr-3">Time</th><th class="py-2.5 pr-3">Type</th><th class="py-2.5 pr-3">Recipient</th><th class="py-2.5 pr-3">Status</th><th class="py-2.5 pr-3">Retries</th><th class="py-2.5 pr-4">Details</th></tr>
            </thead>
            <tbody class="divide-y divide-slate-200/80 dark:divide-slate-800/80">
              ${emailCfg.logs.length === 0 ? `<tr><td colspan="6" class="py-4 pl-4 text-slate-400">No email dispatches recorded yet.</td></tr>` : emailCfg.logs.map((l) => `
                <tr>
                  <td class="py-2.5 pl-4 pr-3 pp-num text-slate-400 whitespace-nowrap">${esc(l.created_at.slice(0, 19).replace('T', ' '))}</td>
                  <td class="py-2.5 pr-3 whitespace-nowrap">${esc(l.report_type)}</td>
                  <td class="py-2.5 pr-3">${esc(l.recipient_email)}</td>
                  <td class="py-2.5 pr-3"><span class="pp-pill ${pillClass(l.status)}">${esc(l.status)}</span></td>
                  <td class="py-2.5 pr-3 pp-num">${l.retry_count}</td>
                  <td class="py-2.5 pr-4 text-slate-400">${esc(l.failure_reason || l.provider_message_id || 'OK')}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  const previewFrame = root.querySelector('#email-preview-frame');
  const btnPrevDigest = root.querySelector('#btn-prev-digest');
  const btnPrevAlert = root.querySelector('#btn-prev-alert');
  btnPrevDigest?.addEventListener('click', () => {
    if (previewFrame) previewFrame.srcdoc = preview.html;
    btnPrevDigest.className = 'pp-btn pp-btn-primary pp-btn-sm';
    if (btnPrevAlert) btnPrevAlert.className = 'pp-btn pp-btn-secondary pp-btn-sm';
  });
  btnPrevAlert?.addEventListener('click', () => {
    if (previewFrame && preview.budgetAlertHtml) previewFrame.srcdoc = preview.budgetAlertHtml;
    btnPrevAlert.className = 'pp-btn pp-btn-primary pp-btn-sm';
    if (btnPrevDigest) btnPrevDigest.className = 'pp-btn pp-btn-secondary pp-btn-sm';
  });

  root.querySelector('#btn-verify-email').addEventListener('click', async () => {
    const email = root.querySelector('[name="email_recipient"]').value;
    const res = await api('/api/v1/email/verify/request', { method: 'POST', body: { email_recipient: email } });
    const box = root.querySelector('#verify-code-box');
    const inp = root.querySelector('#verify-code-input');
    box.classList.remove('hidden');
    if (res.verificationCodePreview && inp) inp.value = res.verificationCodePreview;
    showToast(`Confirmation code issued: ${res.verificationCodePreview}`);
  });

  root.querySelector('#btn-confirm-code').addEventListener('click', async () => {
    const code = root.querySelector('#verify-code-input').value;
    try {
      await api('/api/v1/email/verify/confirm', { method: 'POST', body: { code } });
      showToast('Recipient email confirmed!');
      renderEmailSettingsView(root);
    } catch (e) { showToast(e.message, true); }
  });

  root.querySelector('#form-email-cfg').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/v1/email/settings', {
        method: 'PUT',
        body: {
          email_recipient: fd.get('email_recipient'),
          daily_email_time: fd.get('daily_email_time'),
          timezone: fd.get('timezone'),
          daily_email_enabled: Boolean(fd.get('daily_email_enabled'))
        }
      });
      showToast('Email schedule saved');
      renderEmailSettingsView(root);
    } catch (err) { showToast(err.message, true); }
  });

  const dispatch = async (url) => {
    try {
      const r = await api(url, { method: 'POST' });
      showToast(`Email sent via Brevo (${r.messageId || 'accepted'})`);
      renderEmailSettingsView(root);
    } catch (err) {
      showToast(err.data?.error || err.message, true);
      renderEmailSettingsView(root);
    }
  };
  root.querySelector('#btn-send-test').addEventListener('click', () => dispatch('/api/v1/email/send-test'));
  root.querySelector('#btn-send-today').addEventListener('click', () => dispatch('/api/v1/email/send-today'));
  root.querySelector('#btn-send-period')?.addEventListener('click', () => dispatch('/api/v1/email/send-period'));
  root.querySelector('#btn-go-budget-dates')?.addEventListener('click', () => {
    document.querySelector('[data-route="budgets"]')?.click();
  });
}

// 14. SETTINGS, PRIVACY & RULES
export async function renderSettingsView(root, onRefreshAll) {
  root.innerHTML = `<div class="skeleton h-40"></div>`;
  const [cfg, rulesRes, auditRes, catRes] = await Promise.all([
    api('/api/v1/settings'),
    api('/api/v1/rules'),
    api('/api/v1/audit-logs'),
    api('/api/v1/categories')
  ]);
  state.categories = catRes.categories || state.categories;

  root.innerHTML = `
    <div class="space-y-4">
      <div class="grid gap-4 lg:grid-cols-2">
        <div class="pp-card space-y-3 p-4">
          <h3 class="text-sm font-semibold">Profile, Display &amp; Motion Preferences</h3>
          <form id="form-settings" class="space-y-3">
            <label class="pp-label">Name <input type="text" name="name" value="${esc(cfg.profile.name)}" required class="pp-input mt-1"></label>
            <div class="grid gap-3 sm:grid-cols-2">
              <label class="pp-label">Timezone
                <select name="timezone" class="pp-input mt-1">
                  ${['Asia/Kolkata', 'UTC', 'America/New_York', 'Europe/London', 'Asia/Singapore'].map((tz) => `<option value="${tz}" ${cfg.settings.timezone === tz ? 'selected' : ''}>${tz}</option>`).join('')}
                </select>
              </label>
              <label class="pp-label">Currency
                <select name="currency" class="pp-input mt-1">
                  <option value="INR" ${cfg.settings.currency === 'INR' ? 'selected' : ''}>INR (₹)</option>
                  <option value="USD" ${cfg.settings.currency === 'USD' ? 'selected' : ''}>USD ($)</option>
                </select>
              </label>
              <label class="pp-label">Theme
                <select name="theme" class="pp-input mt-1">
                  <option value="dark" ${cfg.settings.theme === 'dark' ? 'selected' : ''}>Dark Navy</option>
                  <option value="light" ${cfg.settings.theme === 'light' ? 'selected' : ''}>Light</option>
                </select>
              </label>
              <label class="pp-label">Retention Days (0 = Forever)
                <input type="number" min="0" max="3650" name="data_retention_days" value="${cfg.settings.data_retention_days || 0}" class="pp-input mt-1">
              </label>
            </div>
            <label class="flex items-center gap-2 text-xs"><input type="checkbox" name="enable_3d" ${cfg.settings.enable_3d ? 'checked' : ''}><span>Enable 3D Money Orb &amp; 3D Category Scenes</span></label>
            <label class="flex items-center gap-2 text-xs"><input type="checkbox" name="reduced_motion" ${cfg.settings.reduced_motion ? 'checked' : ''}><span>Reduced Motion Mode (2D Accessible Fallback)</span></label>
            <button type="submit" class="pp-btn pp-btn-primary pp-btn-sm">Save Preferences</button>
          </form>
        </div>

        <div class="pp-card space-y-3 p-4">
          <h3 class="text-sm font-semibold">Merchant-to-Category Rules (${rulesRes.rules.length})</h3>
          <form id="form-new-rule" class="flex flex-wrap gap-2">
            <input type="text" name="merchantPattern" placeholder="Merchant pattern (e.g. Zepto)" required class="pp-input flex-1 text-xs">
            <select name="categoryId" class="pp-input w-40 text-xs">${state.categories.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select>
            <button type="submit" class="pp-btn pp-btn-secondary pp-btn-sm">Add Rule</button>
          </form>
          <div class="max-h-56 divide-y divide-slate-500/15 overflow-y-auto">
            ${rulesRes.rules.map((r) => `
              <div class="flex items-center justify-between py-2 text-xs">
                <span>"${esc(r.merchant_pattern)}" &rarr; <strong>${esc(r.category_name)}</strong></span>
                <button type="button" class="pp-btn pp-btn-ghost pp-btn-sm" data-del-rule="${r.id}">&times;</button>
              </div>
            `).join('') || '<div class="py-2 text-xs text-slate-400">No custom rules yet.</div>'}
          </div>
        </div>
      </div>

      <div class="pp-card space-y-3 p-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-semibold">Custom Categories (Your Preferences)</h3>
            <p class="text-xs text-slate-400">Add your own categories or remove unused ones. Uploaded receipts and statements also auto-add new categories.</p>
          </div>
          <span class="text-xs text-slate-400">${state.categories.length} total</span>
        </div>
        <form id="form-new-category" class="flex flex-wrap items-center gap-2">
          <input type="text" name="name" placeholder="Category name (e.g. Fuel, Gym, Coffee)" required maxlength="40" class="pp-input flex-1 text-xs">
          <select name="kind" class="pp-input w-32 text-xs">
            <option value="expense">Expense</option>
            <option value="income">Income</option>
            <option value="savings">Savings</option>
            <option value="transfer">Transfer</option>
          </select>
          <input type="color" name="color" value="#10B981" title="Category color" class="h-8 w-10 cursor-pointer rounded border border-slate-500/30 bg-transparent p-0.5">
          <button type="submit" class="pp-btn pp-btn-primary pp-btn-sm">Add Category</button>
        </form>
        <div class="flex flex-wrap gap-2 pt-1">
          ${state.categories.map((c) => `
            <span class="inline-flex items-center gap-1.5 rounded-full border border-slate-500/20 bg-slate-500/5 px-2.5 py-1 text-xs">
              <span class="h-2.5 w-2.5 rounded-full" style="background:${esc(c.color || '#38BDF8')}"></span>
              <span class="font-medium">${esc(c.name)}</span>
              <span class="text-[10px] text-slate-400">${esc(c.kind)}</span>
              ${c.slug !== 'uncategorized' ? `<button type="button" class="ml-0.5 text-slate-400 hover:text-rose-400" data-del-cat="${c.id}" title="Delete category">&times;</button>` : ''}
            </span>
          `).join('')}
        </div>
      </div>

      <div class="grid gap-4 lg:grid-cols-2">
        <div class="pp-card space-y-3 p-4">
          <h3 class="text-sm font-semibold">Data Controls &amp; Account Deletion</h3>
          <div class="flex flex-wrap gap-2">
            <button type="button" class="pp-btn pp-btn-secondary pp-btn-sm" id="btn-seed-demo">Load Demo Data</button>
            <button type="button" class="pp-btn pp-btn-ghost pp-btn-sm" id="btn-clear-demo">Remove Demo Data</button>
          </div>
          <div class="border-t border-slate-500/15 pt-3">
            <div class="flex flex-wrap gap-2">
              <input type="password" id="del-acct-pwd" placeholder="Confirm password to delete account" class="pp-input flex-1 text-xs">
              <button type="button" class="pp-btn pp-btn-danger pp-btn-sm" id="btn-del-acct">Delete Account</button>
            </div>
          </div>
        </div>

        <div class="pp-card space-y-3 p-4">
          <h3 class="text-sm font-semibold">Security Audit Log</h3>
          <div class="max-h-52 divide-y divide-slate-500/15 overflow-y-auto">
            ${auditRes.logs.map((l) => `
              <div class="py-1.5 text-xs">
                <strong>${esc(l.action)}</strong> <span class="text-slate-400">(${esc(l.resource_type)}) · ${esc(l.created_at.slice(0, 19).replace('T', ' '))}</span>
              </div>
            `).join('')}
          </div>
        </div>
      </div>
    </div>
  `;

  root.querySelector('#form-settings').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await api('/api/v1/settings', {
      method: 'PUT',
      body: {
        name: fd.get('name'),
        timezone: fd.get('timezone'),
        currency: fd.get('currency'),
        theme: fd.get('theme'),
        data_retention_days: Number(fd.get('data_retention_days') || 0),
        enable_3d: Boolean(fd.get('enable_3d')),
        reduced_motion: Boolean(fd.get('reduced_motion'))
      }
    });
    showToast('Settings saved');
    if (onRefreshAll) onRefreshAll();
  });

  root.querySelector('#form-new-rule').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await api('/api/v1/rules', { method: 'POST', body: Object.fromEntries(fd.entries()) });
    showToast('Rule added');
    renderSettingsView(root, onRefreshAll);
  });

  root.querySelectorAll('[data-del-rule]').forEach((b) => {
    b.addEventListener('click', async () => {
      await api(`/api/v1/rules/${b.dataset.delRule}`, { method: 'DELETE' });
      renderSettingsView(root, onRefreshAll);
    });
  });

  root.querySelector('#form-new-category')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const res = await api('/api/v1/categories', { method: 'POST', body: Object.fromEntries(fd.entries()) });
      showToast(res.created ? `Category "${res.category.name}" added` : `Category "${res.category.name}" already exists`);
      if (onRefreshAll) await onRefreshAll();
      renderSettingsView(root, onRefreshAll);
    } catch (err) { showToast(err.message, true); }
  });

  root.querySelectorAll('[data-del-cat]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await api(`/api/v1/categories/${b.dataset.delCat}`, { method: 'DELETE' });
        showToast('Category deleted');
        if (onRefreshAll) await onRefreshAll();
        renderSettingsView(root, onRefreshAll);
      } catch (err) { showToast(err.message, true); }
    });
  });

  root.querySelector('#btn-seed-demo').addEventListener('click', async () => {
    const r = await api('/api/v1/transactions/demo-seed', { method: 'POST' });
    showToast(`Loaded ${r.created} demo transactions`);
    if (onRefreshAll) onRefreshAll();
  });

  root.querySelector('#btn-clear-demo').addEventListener('click', async () => {
    const r = await api('/api/v1/transactions/demo-seed', { method: 'DELETE' });
    showToast(`Removed ${r.deleted} demo transactions`);
    if (onRefreshAll) onRefreshAll();
  });

  root.querySelector('#btn-del-acct').addEventListener('click', async () => {
    const password = root.querySelector('#del-acct-pwd').value;
    if (!password) return showToast('Enter your password to confirm deletion', true);
    const ok = await showConfirm({
      title: 'Delete account permanently?',
      message: 'All transactions, budgets, goals, and settings will be deleted. This cannot be undone.',
      confirmText: 'Delete Account',
      danger: true
    });
    if (!ok) return;
    try {
      await api('/api/v1/auth/account', { method: 'DELETE', body: { password } });
      window.location.href = '/auth';
    } catch (e) { showToast(e.message, true); }
  });
}

// 15. UPCOMING TRANSACTIONS & RECURRING BILLS
function diffDaysFromToday(dueDateStr, todayStr) {
  const [y1, m1, d1] = String(todayStr).split('-').map(Number);
  const [y2, m2, d2] = String(dueDateStr).split('-').map(Number);
  return Math.round((Date.UTC(y2, (m2 || 1) - 1, d2 || 1) - Date.UTC(y1, (m1 || 1) - 1, d1 || 1)) / 86400000);
}

function dueBadge(days) {
  if (days < 0) return { label: `Overdue ${Math.abs(days)}d`, cls: 'pp-pill-possible_duplicate' };
  if (days === 0) return { label: 'Due today', cls: 'pp-pill-needs_review' };
  if (days === 1) return { label: 'Due tomorrow', cls: 'pp-pill-needs_review' };
  if (days <= 7) return { label: `In ${days} days`, cls: 'pp-pill-captured' };
  return { label: `In ${days} days`, cls: 'pp-pill-neutral' };
}

export async function renderUpcomingView(root) {
  root.innerHTML = `<div class="space-y-4"><div class="grid grid-cols-3 gap-3">${'<div class="skeleton h-20"></div>'.repeat(3)}</div><div class="skeleton h-56"></div></div>`;
  const data = await api('/api/v1/recurring');
  const allRules = data.recurring || [];
  const activeRules = allRules.filter((r) => Number(r.is_active) !== 0);
  const completedRules = allRules.filter((r) => Number(r.is_active) === 0);
  const today = getTodayInUserTz();

  let overdueCount = 0;
  let due7Paise = 0;
  let monthlyTotalPaise = 0;
  for (const r of activeRules) {
    const days = diffDaysFromToday(r.next_due_date, today);
    const amt = Number(r.amount_paise) || 0;
    if (r.type === 'expense') {
      if (days < 0) overdueCount++;
      if (days <= 7) due7Paise += amt;
      if (r.cadence === 'monthly') monthlyTotalPaise += amt;
      else if (r.cadence === 'weekly') monthlyTotalPaise += amt * 4;
      else if (r.cadence === 'daily') monthlyTotalPaise += amt * 30;
      else if (r.cadence === 'yearly') monthlyTotalPaise += Math.round(amt / 12);
    }
  }

  root.innerHTML = `
    <div class="space-y-4">
      <div class="pp-stagger grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div class="pp-card p-4">
          <div class="text-[11px] font-medium text-slate-400">Due within 7 days</div>
          <div class="pp-num mt-1 text-xl font-semibold tracking-tight">${fmtINR(due7Paise)}</div>
        </div>
        <div class="pp-card p-4">
          <div class="text-[11px] font-medium text-slate-400">Overdue bills</div>
          <div class="pp-num mt-1 text-xl font-semibold tracking-tight ${overdueCount > 0 ? 'text-rose-600 dark:text-rose-400' : ''}">${overdueCount}</div>
        </div>
        <div class="pp-card p-4">
          <div class="text-[11px] font-medium text-slate-400">Est. monthly recurring</div>
          <div class="pp-num mt-1 text-xl font-semibold tracking-tight">${fmtINR(monthlyTotalPaise)}</div>
        </div>
      </div>

      <div class="pp-card space-y-3 p-4 sm:p-5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-semibold">Add Upcoming Bill or Subscription</h3>
            <p class="text-[11px] text-slate-400">Email reminders send automatically 1 day before and on the due date.</p>
          </div>
        </div>
        <form id="form-recurring" class="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
          <label class="pp-label">Title
            <input type="text" name="title" required placeholder="PG Rent, Netflix, SIP..." class="pp-input">
          </label>
          <label class="pp-label">Amount (INR)
            <input type="number" step="0.01" min="1" name="amount" required placeholder="7000" class="pp-input pp-num">
          </label>
          <label class="pp-label">Next Due Date
            <input type="date" name="nextDueDate" required value="${today}" class="pp-input">
          </label>
          <label class="pp-label">Frequency
            <select name="cadence" class="pp-input">
              <option value="once">Once (One-time)</option>
              <option value="monthly" selected>Monthly</option>
              <option value="weekly">Weekly</option>
              <option value="yearly">Yearly</option>
              <option value="daily">Daily</option>
            </select>
          </label>
          <label class="pp-label">Type
            <select name="type" class="pp-input">
              <option value="expense" selected>Expense / Bill</option>
              <option value="income">Expected Income</option>
            </select>
          </label>
          <label class="pp-label">Category
            <select name="categoryId" class="pp-input">
              ${(state.categories || []).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}
            </select>
          </label>
          <label class="pp-label">Payment Method
            <select name="paymentMethod" class="pp-input">
              ${['PhonePe UPI', 'Other UPI', 'Bank Transfer', 'Credit Card', 'Debit Card', 'Cash', 'Wallet', 'Other'].map((m) => `<option value="${m}">${m}</option>`).join('')}
            </select>
          </label>
          <div class="flex items-end">
            <button type="submit" class="pp-btn-primary w-full">Add Upcoming</button>
          </div>
        </form>
      </div>

      <div class="pp-card p-0 overflow-hidden">
        <div class="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h3 class="text-sm font-semibold">Upcoming Bills &amp; Payments (${activeRules.length})</h3>
        </div>
        ${activeRules.length === 0 ? `
          <div class="py-10 px-4 text-center space-y-1">
            <div class="text-sm font-medium">No pending upcoming bills</div>
            <div class="text-xs text-slate-400">Add a one-time payment or recurring bill above to track due dates and get email reminders.</div>
          </div>
        ` : `
          <div class="divide-y divide-slate-200 dark:divide-slate-800">
            ${activeRules.map((r) => {
              const days = diffDaysFromToday(r.next_due_date, today);
              const badge = dueBadge(days);
              const isInc = r.type === 'income';
              const isOnce = r.cadence === 'once';
              return `
                <div class="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-500/5 transition-colors">
                  <div class="min-w-0 space-y-1">
                    <div class="flex flex-wrap items-center gap-2">
                      <span class="text-sm font-semibold">${esc(r.title)}</span>
                      <span class="pp-pill ${badge.cls}">${badge.label}</span>
                      <span class="pp-pill pp-pill-neutral capitalize">${isOnce ? 'Once' : esc(r.cadence)}</span>
                      ${r.last_matched_date ? `<span class="pp-pill pp-pill-verified">Last paid ${esc(r.last_matched_date)}</span>` : ''}
                    </div>
                    <div class="text-[11px] text-slate-400 flex flex-wrap gap-x-2 gap-y-0.5">
                      <span class="pp-num">Due ${esc(r.next_due_date)}</span>
                      <span>·</span>
                      <span>${esc(r.category_name || 'Uncategorized')}</span>
                      <span>·</span>
                      <span>${esc(r.payment_method)}</span>
                    </div>
                  </div>
                  <div class="flex items-center justify-between sm:justify-end gap-2.5 shrink-0">
                    <strong class="pp-num text-sm font-semibold ${isInc ? 'text-emerald-700 dark:text-emerald-400' : ''}">${isInc ? '+' : ''}${fmtINR(r.amount_paise)}</strong>
                    <button type="button" class="pp-btn-secondary pp-btn-sm" data-rec-pay="${r.id}">${isInc ? 'Mark Received' : 'Mark Paid'}</button>
                    <button type="button" class="pp-btn-ghost pp-btn-sm px-2.5 text-rose-500" data-rec-del="${r.id}" aria-label="Delete">&times;</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>

      ${completedRules.length ? `
        <div class="pp-card p-0 overflow-hidden">
          <div class="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 class="text-sm font-semibold">Paid / Completed (${completedRules.length})</h3>
          </div>
          <div class="divide-y divide-slate-200 dark:divide-slate-800">
            ${completedRules.map((r) => {
              const isInc = r.type === 'income';
              return `
                <div class="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 opacity-80">
                  <div class="min-w-0 space-y-1">
                    <div class="flex flex-wrap items-center gap-2">
                      <span class="text-sm font-medium line-through text-slate-500 dark:text-slate-400">${esc(r.title)}</span>
                      <span class="pp-pill pp-pill-verified">&#10003; ${isInc ? 'Received' : 'Paid'}</span>
                      <span class="pp-pill pp-pill-neutral capitalize">${r.cadence === 'once' ? 'Once' : esc(r.cadence)}</span>
                    </div>
                    <div class="text-[11px] text-slate-400 flex flex-wrap gap-x-2">
                      <span class="pp-num">${isInc ? 'Received' : 'Paid'} ${esc(r.last_matched_date || r.next_due_date)}</span>
                      <span>·</span>
                      <span>${esc(r.category_name || 'Uncategorized')}</span>
                    </div>
                  </div>
                  <div class="flex items-center justify-between sm:justify-end gap-2.5 shrink-0">
                    <strong class="pp-num text-sm font-medium text-slate-500">${isInc ? '+' : ''}${fmtINR(r.amount_paise)}</strong>
                    <button type="button" class="pp-btn-ghost pp-btn-sm px-2.5 text-rose-500" data-rec-del="${r.id}" aria-label="Delete">&times;</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      ` : ''}
    </div>
  `;

  root.querySelector('#form-recurring')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/v1/recurring', {
        method: 'POST',
        body: {
          title: fd.get('title'),
          merchant: fd.get('title'),
          amount: fd.get('amount'),
          nextDueDate: fd.get('nextDueDate'),
          cadence: fd.get('cadence'),
          type: fd.get('type'),
          categoryId: fd.get('categoryId'),
          paymentMethod: fd.get('paymentMethod')
        }
      });
      showToast('Upcoming transaction scheduled');
      renderUpcomingView(root);
    } catch (err) { showToast(err.message, true); }
  });

  root.querySelectorAll('[data-rec-pay]').forEach((b) => {
    b.addEventListener('click', async () => {
      b.disabled = true;
      b.textContent = 'Saving...';
      try {
        const res = await api(`/api/v1/recurring/${b.dataset.recPay}/record`, { method: 'POST' });
        showToast(res.completed ? 'Marked paid & added to Transactions!' : `Paid! Next due ${res.nextDueDate}`);
        renderUpcomingView(root);
      } catch (err) {
        b.disabled = false;
        b.textContent = 'Mark Paid';
        showToast(err.message, true);
      }
    });
  });

  root.querySelectorAll('[data-rec-del]').forEach((b) => {
    b.addEventListener('click', async () => {
      const ok = await showConfirm({
        title: 'Remove upcoming transaction?',
        message: 'This scheduled bill will be removed. Already recorded payments stay in Transactions.',
        confirmText: 'Remove',
        danger: true
      });
      if (!ok) return;
      await api(`/api/v1/recurring/${b.dataset.recDel}`, { method: 'DELETE' });
      showToast('Removed');
      renderUpcomingView(root);
    });
  });
}

// 16. SPENDING CALENDAR HEATMAP
export async function renderCalendarView(root) {
  let activeMonth = state.monthKey || getTodayInUserTz().slice(0, 7);
  let selectedDate = getTodayInUserTz().startsWith(activeMonth) ? getTodayInUserTz() : `${activeMonth}-01`;

  const loadMonth = async () => {
    root.innerHTML = `<div class="skeleton h-80"></div>`;
    const [yr, mo] = activeMonth.split('-').map(Number);
    const daysInMonth = new Date(yr, mo, 0).getDate();
    const startDate = `${activeMonth}-01`;
    const endDate = `${activeMonth}-${String(daysInMonth).padStart(2, '0')}`;
    const [txRes, recRes] = await Promise.all([
      api(`/api/v1/transactions?startDate=${startDate}&endDate=${endDate}&limit=200`),
      api('/api/v1/recurring')
    ]);

    const txByDay = new Map();
    const spendByDay = new Map();
    for (const t of txRes.items || []) {
      if (!txByDay.has(t.local_date)) txByDay.set(t.local_date, []);
      txByDay.get(t.local_date).push(t);
      if (t.type === 'expense') spendByDay.set(t.local_date, (spendByDay.get(t.local_date) || 0) + Number(t.amount_paise || 0));
    }
    const billsByDay = new Map();
    for (const r of recRes.recurring || []) {
      if (!r.is_active || !String(r.next_due_date || '').startsWith(activeMonth)) continue;
      if (!billsByDay.has(r.next_due_date)) billsByDay.set(r.next_due_date, []);
      billsByDay.get(r.next_due_date).push(r);
    }

    const maxSpend = Math.max(...Array.from(spendByDay.values()), 1);
    const heatClass = (paise) => {
      if (!paise) return 'pp-heat-0';
      const ratio = paise / maxSpend;
      if (ratio >= 0.75) return 'pp-heat-4';
      if (ratio >= 0.45) return 'pp-heat-3';
      if (ratio >= 0.2) return 'pp-heat-2';
      return 'pp-heat-1';
    };

    const firstWeekday = (new Date(Date.UTC(yr, mo - 1, 1)).getUTCDay() + 6) % 7; // Mon=0
    const monthLabel = new Date(Date.UTC(yr, mo - 1, 1)).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const monthTotal = Array.from(spendByDay.values()).reduce((a, b) => a + b, 0);

    const draw = () => {
      const dayTxs = txByDay.get(selectedDate) || [];
      const dayBills = billsByDay.get(selectedDate) || [];
      const daySpend = spendByDay.get(selectedDate) || 0;

      root.innerHTML = `
        <div class="grid gap-4 lg:grid-cols-[1.5fr_1fr]">
          <div class="pp-card p-4 sm:p-5 space-y-4">
            <div class="flex items-center justify-between gap-2">
              <div>
                <h3 class="text-sm sm:text-base font-semibold tracking-tight">${esc(monthLabel)}</h3>
                <div class="pp-num text-[11px] text-slate-400">Month expenses: ${fmtINR(monthTotal)}</div>
              </div>
              <div class="flex items-center gap-1.5">
                <button type="button" class="pp-btn-ghost pp-btn-sm px-2.5" id="cal-prev" aria-label="Previous month">&larr;</button>
                <button type="button" class="pp-btn-ghost pp-btn-sm px-2.5" id="cal-next" aria-label="Next month">&rarr;</button>
              </div>
            </div>

            <div class="grid grid-cols-7 gap-1 sm:gap-1.5 text-center text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              ${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<div>${d}</div>`).join('')}
            </div>

            <div class="grid grid-cols-7 gap-1 sm:gap-1.5">
              ${'<div class="min-h-[60px] sm:min-h-[76px]"></div>'.repeat(firstWeekday)}
              ${Array.from({ length: daysInMonth }, (_, idx) => {
                const day = idx + 1;
                const ymd = `${activeMonth}-${String(day).padStart(2, '0')}`;
                const sp = spendByDay.get(ymd) || 0;
                const hasBill = (billsByDay.get(ymd) || []).length > 0;
                const isSel = ymd === selectedDate;
                return `
                  <button type="button" class="pp-cal-cell ${heatClass(sp)} ${isSel ? 'is-selected' : ''}" data-cal-day="${ymd}">
                    <div class="flex items-center justify-between w-full">
                      <span class="pp-num text-[11px] font-semibold">${day}</span>
                      ${hasBill ? `<span class="h-1.5 w-1.5 rounded-full bg-amber-400" title="Upcoming bill due"></span>` : ''}
                    </div>
                    ${sp > 0 ? `<div class="pp-num text-[9px] sm:text-[10px] font-medium truncate w-full opacity-90">₹${Math.round(sp / 100)}</div>` : ''}
                  </button>
                `;
              }).join('')}
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-400">
              <div class="flex items-center gap-1.5">
                <span>Less</span>
                <span class="h-3 w-3 rounded border pp-heat-0 inline-block"></span>
                <span class="h-3 w-3 rounded border pp-heat-1 inline-block"></span>
                <span class="h-3 w-3 rounded border pp-heat-2 inline-block"></span>
                <span class="h-3 w-3 rounded border pp-heat-3 inline-block"></span>
                <span class="h-3 w-3 rounded border pp-heat-4 inline-block"></span>
                <span>More</span>
              </div>
              <div class="flex items-center gap-1.5"><span class="h-2 w-2 rounded-full bg-amber-400 inline-block"></span><span>Upcoming bill due</span></div>
            </div>
          </div>

          <div class="pp-card p-4 sm:p-5 space-y-4 h-fit">
            <div class="border-b border-slate-200 dark:border-slate-800 pb-3 flex items-center justify-between gap-2">
              <div>
                <div class="text-xs text-slate-400">Selected day</div>
                <h4 class="pp-num text-base font-semibold">${esc(selectedDate)}</h4>
              </div>
              <div class="pp-num text-sm font-semibold">${fmtINR(daySpend)}</div>
            </div>

            ${dayBills.length ? `
              <div class="space-y-2">
                <div class="text-[11px] font-semibold uppercase tracking-wide text-amber-600 dark:text-amber-400">Bills due</div>
                ${dayBills.map((b) => `
                  <div class="pp-surface-sub px-3 py-2 flex items-center justify-between text-xs">
                    <span class="font-medium">${esc(b.title)}</span>
                    <strong class="pp-num">${fmtINR(b.amount_paise)}</strong>
                  </div>
                `).join('')}
              </div>
            ` : ''}

            <div class="space-y-2">
              <div class="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Transactions (${dayTxs.length})</div>
              ${dayTxs.length === 0 ? `<div class="text-xs text-slate-400 py-2">No transactions recorded on this day.</div>` : `
                <div class="divide-y divide-slate-200/80 dark:divide-slate-800/80">
                  ${dayTxs.map((t) => {
                    const isCredit = t.type === 'income' || t.type === 'refund';
                    return `
                      <div class="py-2.5 flex items-center justify-between gap-2 text-xs">
                        <div class="min-w-0">
                          <div class="font-medium truncate">${esc(t.merchant)}</div>
                          <div class="text-[11px] text-slate-400">${esc(t.category_name || 'Uncategorized')} · ${esc(t.payment_method)}</div>
                        </div>
                        <strong class="pp-num shrink-0 ${isCredit ? 'text-emerald-700 dark:text-emerald-400' : ''}">${isCredit ? '+' : ''}${fmtINR(t.amount_paise)}</strong>
                      </div>
                    `;
                  }).join('')}
                </div>
              `}
            </div>
          </div>
        </div>
      `;

      root.querySelector('#cal-prev')?.addEventListener('click', () => {
        const py = mo === 1 ? yr - 1 : yr;
        const pm = mo === 1 ? 12 : mo - 1;
        activeMonth = `${py}-${String(pm).padStart(2, '0')}`;
        selectedDate = `${activeMonth}-01`;
        loadMonth();
      });
      root.querySelector('#cal-next')?.addEventListener('click', () => {
        const ny = mo === 12 ? yr + 1 : yr;
        const nm = mo === 12 ? 1 : mo + 1;
        activeMonth = `${ny}-${String(nm).padStart(2, '0')}`;
        selectedDate = `${activeMonth}-01`;
        loadMonth();
      });
      root.querySelectorAll('[data-cal-day]').forEach((btn) => {
        btn.addEventListener('click', () => {
          selectedDate = btn.dataset.calDay;
          draw();
        });
      });
    };
    draw();
  };

  await loadMonth();
}
