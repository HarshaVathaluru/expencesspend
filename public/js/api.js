export const state = {
  user: null,
  settings: {
    timezone: 'Asia/Kolkata',
    currency: 'INR',
    locale: 'en-IN',
    theme: 'dark',
    enable_3d: true,
    reduced_motion: false
  },
  categories: [],
  aiStatus: { geminiConfigured: false, mode: 'rules-only' },
  route: 'dashboard',
  datePreset: 'this_month',
  monthKey: null,
  customRange: { startDate: '', endDate: '' }
};

export function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function fmtINR(paise) {
  const val = Number(paise || 0) / 100;
  try {
    return new Intl.NumberFormat(state.settings?.locale || 'en-IN', {
      style: 'currency',
      currency: state.settings?.currency || 'INR',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(val);
  } catch {
    return `₹${val.toFixed(2)}`;
  }
}

export function animateCountUp(el, targetPaise, isCount = false) {
  if (!el) return;
  if (state.settings.reduced_motion || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)) {
    el.textContent = isCount ? String(targetPaise) : fmtINR(targetPaise);
    return;
  }
  const startVal = Number(el.dataset.lastVal || 0);
  const endVal = Number(targetPaise || 0);
  el.dataset.lastVal = String(endVal);
  const startTs = performance.now();
  const dur = 360;
  const step = (now) => {
    const p = Math.min(1, (now - startTs) / dur);
    const eased = 1 - Math.pow(1 - p, 3);
    const cur = Math.round(startVal + (endVal - startVal) * eased);
    el.textContent = isCount ? String(cur) : fmtINR(cur);
    if (p < 1) requestAnimationFrame(step);
    else el.textContent = isCount ? String(endVal) : fmtINR(endVal);
  };
  requestAnimationFrame(step);
}

let toastTimer = null;
export function showToast(msg, isError = false) {
  const el = document.getElementById('global-toast');
  if (!el) return;
  el.textContent = msg;
  el.style.borderColor = isError ? 'var(--pp-danger)' : 'var(--pp-accent)';
  el.classList.remove('hidden');
  el.classList.remove('pp-toast-in');
  void el.offsetWidth;
  el.classList.add('pp-toast-in');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3600);
}

function mountCenteredModal({ title, message, confirmText = 'Confirm', cancelText = 'Cancel', danger = false, inputConfig = null }) {
  return new Promise((resolve) => {
    const existing = document.getElementById('pp-center-modal');
    if (existing) existing.remove();

    // Use native <dialog> + showModal() so it ALWAYS stacks above #tx-modal in the browser top layer
    const dlg = document.createElement('dialog');
    dlg.id = 'pp-center-modal';
    dlg.className = 'pp-center-dialog';
    dlg.setAttribute('aria-modal', 'true');
    dlg.innerHTML = `
      <div class="pp-center-card">
        <div class="space-y-1.5">
          <h3 class="text-sm sm:text-base font-semibold tracking-tight">${esc(title)}</h3>
          <p class="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">${esc(message)}</p>
        </div>
        ${inputConfig ? `
          <input id="pp-center-input" type="${esc(inputConfig.type || 'text')}" ${inputConfig.step ? `step="${esc(inputConfig.step)}"` : ''} ${inputConfig.min ? `min="${esc(inputConfig.min)}"` : ''} placeholder="${esc(inputConfig.placeholder || '')}" value="${esc(inputConfig.defaultValue || '')}" class="pp-input mt-1">
        ` : ''}
        <div class="flex items-center justify-end gap-2 pt-2">
          <button type="button" id="pp-center-cancel" class="pp-btn-ghost pp-btn-sm">${esc(cancelText)}</button>
          <button type="button" id="pp-center-ok" class="${danger ? 'pp-btn-danger' : 'pp-btn-primary'} pp-btn-sm">${esc(confirmText)}</button>
        </div>
      </div>
    `;
    document.body.appendChild(dlg);
    dlg.showModal();

    const inputEl = dlg.querySelector('#pp-center-input');
    const okBtn = dlg.querySelector('#pp-center-ok');
    const cancelBtn = dlg.querySelector('#pp-center-cancel');
    if (inputEl) {
      setTimeout(() => { inputEl.focus(); inputEl.select(); }, 20);
    } else {
      setTimeout(() => okBtn?.focus(), 20);
    }

    let settled = false;
    const close = (result) => {
      if (settled) return;
      settled = true;
      dlg.classList.add('is-leaving');
      setTimeout(() => {
        try { dlg.close(); } catch {}
        dlg.remove();
        resolve(result);
      }, 120);
    };

    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      close(inputConfig ? null : false);
    });
    dlg.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && inputEl && document.activeElement === inputEl) {
        e.preventDefault();
        close(inputEl.value);
      }
    });
    cancelBtn?.addEventListener('click', () => close(inputConfig ? null : false));
    okBtn?.addEventListener('click', () => close(inputConfig ? (inputEl?.value ?? '') : true));
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) close(inputConfig ? null : false);
    });
  });
}

export function showConfirm({ title = 'Please confirm', message = 'Are you sure?', confirmText = 'Confirm', cancelText = 'Cancel', danger = false }) {
  return mountCenteredModal({ title, message, confirmText, cancelText, danger });
}

export function showPrompt({ title = 'Enter value', message = '', placeholder = '', type = 'text', step = '', min = '', defaultValue = '', confirmText = 'Continue', cancelText = 'Cancel' }) {
  return mountCenteredModal({
    title,
    message,
    confirmText,
    cancelText,
    inputConfig: { type, step, min, placeholder, defaultValue }
  });
}

export async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  let body = options.body;
  if (body && !(body instanceof FormData) && typeof body === 'object') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const res = await fetch(path, {
    credentials: 'include',
    ...options,
    headers,
    body
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export function getTodayInUserTz() {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: state.settings.timezone || 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}
