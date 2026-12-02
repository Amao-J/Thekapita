/**
 * Live bill payments (airtime, data, electricity, cable, internet) through the backend's Flutterwave integration.
 *
 * Providers and plans come from the API (never hard-coded), the price is always re-checked on the server, and
 * the wallet is debited there. The Idempotency-Key lives on the form so a retry after a dropped connection can
 * never charge twice. All DOM is built with createElement: provider/plan names are data, not markup.
 */
import { authorizedRequest } from '../state/session.js';
import { ApiError, newIdempotencyKey } from '../api/client.js';
import { ENDPOINTS } from '@thekapita/shared/endpoints';

const PAY_TIMEOUT_MS = 60000; // the server validates, charges and calls the provider in one request
const NO_VALIDATION = new Set(['AIRTIME', 'MOBILEDATA']);

const KINDS = {
  airtime: { title: 'Airtime & Mobile Data', subtitle: 'Top up any Nigerian network from your wallet', submit: 'Recharge Now' },
  utilities: { title: 'Electricity & Utilities', subtitle: 'Buy prepaid tokens or pay postpaid bills', submit: 'Pay Utility Bill' },
  cable: { title: 'Cable TV & Entertainment', subtitle: 'Renew your decoder instantly', submit: 'Renew Subscription' },
  internet: { title: 'Internet Subscription', subtitle: 'Keep your broadband active', submit: 'Pay Internet Bill' },
};
export const LIVE_KINDS = new Set(Object.keys(KINDS));

const CATEGORY_MATCH = {
  airtime: (c) => c.code === 'AIRTIME',
  data: (c) => c.code === 'MOBILEDATA',
  utilities: (c) => c.code === 'UTILITYBILLS',
  cable: (c) => c.code === 'CABLEBILLS',
  internet: (c) => /internet|^INT/i.test(`${c.code} ${c.name}`),
};

const SUGGESTION_KINDS = {
  AIRTIME: { kind: 'airtime', service: 'airtime' },
  MOBILEDATA: { kind: 'airtime', service: 'data' },
  UTILITYBILLS: { kind: 'utilities', service: '' },
  CABLEBILLS: { kind: 'cable', service: '' },
};

const naira = (n) => `₦${Number(n).toLocaleString('en-NG', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

export function findMostFrequentBillPayment(rows = []) {
  const counts = new Map();
  for (const payment of rows || []) {
    if (payment.status !== 'successful') continue;
    const category = String(payment.category || '').trim().toUpperCase();
    const destination = SUGGESTION_KINDS[category]
      || (/internet|^INT/i.test(category) ? { kind: 'internet', service: '' } : null);
    const biller = String(payment.biller_name || '').trim();
    const item = String(payment.item_name || '').trim();
    const account = String(payment.customer_id || '').trim();
    if (!destination || !biller || !account) continue;

    const key = JSON.stringify([category, biller.toLowerCase(), item.toLowerCase(), account]);
    const existing = counts.get(key);
    if (existing) existing.count += 1;
    else counts.set(key, { payment, count: 1, ...destination });
  }

  let mostFrequent = null;
  for (const candidate of counts.values()) {
    if (!mostFrequent || candidate.count > mostFrequent.count) mostFrequent = candidate;
  }
  return mostFrequent;
}

function renderFrequentBillSuggestion(rows) {
  const banner = document.getElementById('frequentBillSuggestion');
  const text = document.getElementById('frequentBillSuggestionText');
  const button = document.getElementById('repeatFrequentBill');
  if (!banner || !text || !button) return;

  const suggestion = findMostFrequentBillPayment(rows);
  if (!suggestion) {
    banner.style.display = 'none';
    return;
  }

  const { payment, count, kind, service } = suggestion;
  const label = [payment.biller_name, payment.item_name].filter(Boolean).join(' · ');
  const account = String(payment.customer_id);
  text.textContent = `Most frequent in recent bills: ${label}, account ending ${account.slice(-4)} (${count} successful payment${count === 1 ? '' : 's'}).`;
  button.dataset.kind = kind;
  button.dataset.account = account;
  button.dataset.provider = payment.biller_name;
  button.dataset.service = service;
  button.dataset.itemName = payment.item_name || '';
  banner.style.display = 'flex';
}

/** Tiny hyperscript: h('div', {class:'x', onclick: fn}, 'text', childNode, ...). */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const field = (labelText, input, id) => h('div', { class: 'form-group' }, h('label', { for: id }, labelText), input);

let categoriesPromise = null;
function loadCategories() {
  categoriesPromise ??= authorizedRequest(ENDPOINTS.bills.categories).catch((err) => {
    categoriesPromise = null; // let the next open try again
    throw err;
  });
  return categoriesPromise;
}

function setOptions(select, options, placeholder) {
  select.replaceChildren(
    ...(placeholder ? [h('option', { value: '' }, placeholder)] : []),
    ...options.map((o) => h('option', { value: o.value }, o.label)),
  );
}

/**
 * Opens the modal for one of LIVE_KINDS.
 * @param {string} kind
 * @param {{account?: string, provider?: string, service?: string, item?: string}} defaults
 * @param {{modal: HTMLElement, title: HTMLElement, subtitle: HTMLElement, content: HTMLElement}} els
 * @param {{onPaid?: (payment: object) => void, onSelect?: (selection: object) => void, onBack?: () => void}} hooks
 *   With `onSelect` the form only chooses a bill (used by split bills): nothing is charged, and the choice is
 *   handed over instead. `onBack` adds a back link.
 */
export function openLiveBillModal(kind, defaults, els, hooks) {
  const cfg = KINDS[kind];
  els.title.textContent = cfg.title;
  els.subtitle.textContent = cfg.subtitle;

  const ctx = { kind, key: newIdempotencyKey(), items: [], item: null, validated: false };

  const serviceSel = kind === 'airtime'
    ? h('select', { class: 'form-control', id: 'liveService' },
        h('option', { value: 'airtime' }, 'Airtime Recharge'), h('option', { value: 'data' }, 'Data Bundle'))
    : null;
  if (serviceSel && defaults.service) serviceSel.value = defaults.service;
  const providerSel = h('select', { class: 'form-control', id: 'liveProvider', required: true });
  const planSel = h('select', { class: 'form-control', id: 'livePlan', required: true });
  const customerLabel = h('label', { for: 'liveCustomer' }, 'Customer ID');
  const customerInput = h('input', {
    class: 'form-control', id: 'liveCustomer', type: 'text', required: true, autocomplete: 'off',
    value: defaults.account || '', inputmode: kind === 'airtime' ? 'tel' : 'text',
  });
  const verifyLine = h('div', { id: 'liveVerify', 'aria-live': 'polite', style: 'font-size:13px;min-height:18px;margin-top:6px' });
  const amountInput = h('input', {
    class: 'form-control', id: 'liveAmount', type: 'number', min: '1', step: '0.01', inputmode: 'decimal',
    style: 'font-size:20px;font-weight:700;', placeholder: '0.00',
  });
  const amountGroup = h('div', { class: 'form-group' }, h('label', { for: 'liveAmount' }, 'Amount (₦)'), amountInput);
  const fixedPrice = h('div', { style: 'font-size:20px;font-weight:700;margin:4px 0 12px;display:none' });
  const summary = h('div', { 'aria-live': 'polite', style: 'font-size:13px;color:#64748b;margin:8px 0' });
  const errorBox = h('div', { role: 'alert', style: 'color:#dc2626;font-size:13px;margin:8px 0;display:none' });
  const selecting = typeof hooks.onSelect === 'function';
  const submitBtn = h('button', { type: 'submit', class: 'btn-primary w-full', id: 'btnSubmitBill', disabled: true }, selecting ? 'Continue' : cfg.submit);

  const form = h('form', { novalidate: false },
    serviceSel && field('Service Type', serviceSel, 'liveService'),
    field('Provider', providerSel, 'liveProvider'),
    h('div', { class: 'form-group', id: 'livePlanGroup' }, h('label', { for: 'livePlan' }, 'Plan / Package'), planSel),
    h('div', { class: 'form-group' }, customerLabel, customerInput, verifyLine),
    amountGroup, fixedPrice, summary, errorBox, submitBtn,
    hooks.onBack && h('button', { type: 'button', class: 'btn-secondary w-full', style: 'margin-top:8px;', onclick: hooks.onBack }, 'Back'),
  );
  els.content.replaceChildren(form);
  els.modal.classList.add('active');

  const currentCategory = () => (kind === 'airtime' ? CATEGORY_MATCH[serviceSel.value === 'data' ? 'data' : 'airtime'] : CATEGORY_MATCH[kind]);
  const categoryCode = () => ctx.categories?.find(currentCategory())?.code;
  const showError = (msg) => { errorBox.textContent = msg || ''; errorBox.style.display = msg ? 'block' : 'none'; };

  function refreshSummary() {
    const item = ctx.item;
    if (!item) { summary.textContent = ''; submitBtn.disabled = true; return; }
    const fixed = item.amount > 0;
    amountGroup.style.display = fixed ? 'none' : '';
    amountInput.required = !fixed;
    fixedPrice.style.display = fixed ? 'block' : 'none';
    fixedPrice.textContent = fixed ? naira(item.amount) : '';
    const amount = fixed ? item.amount : parseFloat(amountInput.value) || 0;
    summary.textContent = amount > 0
      ? (selecting
        ? `Bill total ${naira(amount + item.fee)}${item.fee > 0 ? ` (includes a ${naira(item.fee)} fee)` : ''}, shared between everyone you add next.`
        : `You will pay ${naira(amount + item.fee)}${item.fee > 0 ? ` (includes a ${naira(item.fee)} fee)` : ''} from your wallet.`)
      : '';
    submitBtn.disabled = !(amount > 0 && customerInput.value.trim());
  }

  function selectItem(code) {
    ctx.item = ctx.items.find((i) => i.item_code === code) || null;
    customerLabel.textContent = ctx.item?.label_name || 'Customer ID';
    verifyLine.textContent = '';
    ctx.validated = false;
    refreshSummary();
    if (ctx.item && customerInput.value.trim()) verifyCustomer();
  }

  async function loadItems() {
    ctx.items = []; ctx.item = null; refreshSummary();
    if (!providerSel.value) return;
    setOptions(planSel, [], 'Loading…');
    try {
      ctx.items = await authorizedRequest(ENDPOINTS.bills.items(providerSel.value));
    } catch (err) {
      setOptions(planSel, [], 'Unavailable');
      return showError(err instanceof ApiError ? err.message : 'Could not load plans. Check your connection.');
    }
    showError('');
    const single = ctx.items.length === 1;
    setOptions(planSel, ctx.items.map((i) => ({ value: i.item_code, label: i.amount > 0 ? `${i.name} — ${naira(i.amount)}` : i.name })), single ? null : 'Select…');
    document.getElementById('livePlanGroup').style.display = single ? 'none' : '';
    const wantedItem = String(defaults.item || '').trim().toLowerCase();
    const matchingItem = wantedItem && ctx.items.find((item) => item.name.trim().toLowerCase() === wantedItem);
    if (matchingItem) {
      planSel.value = matchingItem.item_code;
      selectItem(matchingItem.item_code);
    } else if (single) {
      selectItem(ctx.items[0].item_code);
    }
  }

  async function loadProviders() {
    setOptions(providerSel, [], 'Loading…');
    ctx.items = []; ctx.item = null; refreshSummary();
    try {
      ctx.categories ??= await loadCategories();
      const code = categoryCode();
      if (!code) {
        setOptions(providerSel, [], 'Not available');
        return showError('This service is not available right now.');
      }
      const billers = await authorizedRequest(ENDPOINTS.bills.billers(code));
      setOptions(providerSel, billers.map((b) => ({ value: b.biller_code, label: b.name })), 'Select provider…');
      const wanted = (defaults.provider || '').toLowerCase().split(' ')[0];
      const match = wanted && billers.find((b) => b.name.toLowerCase().includes(wanted));
      if (match) providerSel.value = match.biller_code;
      showError('');
      await loadItems();
    } catch (err) {
      setOptions(providerSel, [], 'Unavailable');
      showError(err instanceof ApiError ? err.message : 'Could not load providers. Check your connection.');
    }
  }

  async function verifyCustomer() {
    const code = categoryCode();
    const id = customerInput.value.trim();
    if (!ctx.item || !id || NO_VALIDATION.has(code)) return;
    verifyLine.style.color = '#64748b';
    verifyLine.textContent = 'Checking…';
    try {
      const res = await authorizedRequest(ENDPOINTS.bills.validate, {
        method: 'POST', body: { biller_code: providerSel.value, item_code: ctx.item.item_code, customer_id: id },
      });
      ctx.validated = true;
      verifyLine.style.color = '#059669';
      verifyLine.textContent = `✓ ${res.name || 'Verified'}${res.address ? ` — ${res.address}` : ''}`;
    } catch (err) {
      verifyLine.style.color = '#dc2626';
      verifyLine.textContent = err instanceof ApiError ? err.message : 'Could not verify right now.';
    }
  }

  serviceSel?.addEventListener('change', loadProviders);
  providerSel.addEventListener('change', loadItems);
  planSel.addEventListener('change', () => selectItem(planSel.value));
  customerInput.addEventListener('input', () => { verifyLine.textContent = ''; refreshSummary(); });
  customerInput.addEventListener('blur', verifyCustomer);
  amountInput.addEventListener('input', refreshSummary);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!ctx.item) return;
    const fixed = ctx.item.amount > 0;
    const amount = fixed ? ctx.item.amount : parseFloat(amountInput.value);
    if (selecting) {
      hooks.onSelect({
        category: categoryCode() || '', biller_code: providerSel.value, item_code: ctx.item.item_code,
        customer_id: customerInput.value.trim(), amount, fee: ctx.item.fee || 0,
        provider_name: providerSel.selectedOptions[0]?.textContent || '', item_name: ctx.item.name || '',
        customer_name: verifyLine.textContent.replace(/^✓\s*/, ''),
      });
      return;
    }
    showError('');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Processing…';
    try {
      const payment = await authorizedRequest(ENDPOINTS.bills.pay, {
        method: 'POST', timeout: PAY_TIMEOUT_MS, headers: { 'Idempotency-Key': ctx.key },
        body: {
          biller_code: providerSel.value, item_code: ctx.item.item_code, customer_id: customerInput.value.trim(),
          amount, category: categoryCode() || '',
        },
      });
      els.modal.classList.remove('active');
      hooks.onPaid(payment);
    } catch (err) {
      if (err instanceof ApiError) {
        ctx.key = newIdempotencyKey(); // the server answered: a corrected form is a new payment
        showError(err.message);
      } else {
        // Timeout / dropped connection: the payment may have gone through. Keep the same key so a retry is safe.
        showError('We could not confirm whether this payment went through. Check your history before paying again — retrying now is safe and will not charge you twice.');
      }
      submitBtn.disabled = false;
      submitBtn.textContent = cfg.submit;
      refreshSummary();
    }
  });

  loadProviders();
  (customerInput.value ? customerInput : providerSel).focus();
}

// ---- history ------------------------------------------------------------------------

const ICONS = { AIRTIME: 'call', MOBILEDATA: 'wifi', UTILITYBILLS: 'bolt', CABLEBILLS: 'tv' };

function historyRow(p) {
  const pending = p.status === 'pending';
  const failed = p.status === 'failed';
  const copy = p.token && h('button', {
    type: 'button', class: 'copy-btn',
    onclick: (e) => {
      const btn = e.currentTarget;
      navigator.clipboard?.writeText(p.token).then(() => {
        btn.textContent = 'Copied!';
        setTimeout(() => { btn.textContent = 'Copy Token'; }, 2000);
      });
    },
  }, 'Copy Token');
  return h('div', { class: 'history-item', 'data-ref': p.reference },
    h('div', { class: 'history-left' },
      h('div', { class: `bill-icon-wrapper ${pending || failed ? 'bg-amber' : 'bg-blue'}` },
        h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true' }, pending ? 'pending' : failed ? 'undo' : (ICONS[p.category] || 'receipt'))),
      h('div', {},
        h('h3', {}, p.title),
        h('span', { class: 'history-meta' },
          `${new Date(p.created_at).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' })} • ${p.customer_id} • Ref: ${p.reference}`),
        p.token && h('div', { class: 'token-code-box' }, 'Token: ', h('strong', {}, p.token)))),
    h('div', { class: 'history-right' },
      h('strong', { class: 'price' }, naira(p.total)),
      pending
        ? h('span', { class: 'pending-badge' }, h('span', { class: 'spinner-small' }), ' Processing')
        : failed
          ? h('span', { style: 'color:#d97706;font-weight:600;font-size:12px' }, 'Refunded')
          : h('span', { class: 'status-success' }, 'Successful'),
      copy));
}

/** Replaces the container's (demo) content with the signed-in user's real payments. */
export async function renderBillHistory(container, { settlePending = true } = {}) {
  let rows;
  try {
    rows = await authorizedRequest(`${ENDPOINTS.bills.history}?limit=30`);
  } catch (err) {
    renderFrequentBillSuggestion([]);
    container.replaceChildren(h('p', { style: 'padding:16px;color:#64748b' },
      err instanceof ApiError ? err.message : 'Could not load your payment history.'));
    return false;
  }
  renderFrequentBillSuggestion(rows);
  container.replaceChildren(...(rows.length
    ? rows.map(historyRow)
    : [h('p', { style: 'padding:16px;color:#64748b' }, 'No bill payments yet. Your receipts and tokens will appear here.')]));
  if (settlePending) rows.filter((r) => r.status === 'pending').forEach((r) => watchPayment(r.reference, container));
  return true;
}

/** Asks the server (which asks Flutterwave) about a pending payment a few times, then refreshes the list. */
export function watchPayment(reference, container, onSettled) {
  let tries = 0;
  const tick = async () => {
    tries += 1;
    try {
      const p = await authorizedRequest(ENDPOINTS.bills.payment(reference));
      if (p.status !== 'pending') {
        onSettled?.(p);
        if (container) renderBillHistory(container, { settlePending: false });
        return;
      }
    } catch { /* transient: keep trying */ }
    if (tries < 12) setTimeout(tick, 5000);
  };
  setTimeout(tick, 3000);
}
