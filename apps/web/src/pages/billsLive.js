/**
 * Live bill payments (airtime, data, electricity, cable, internet) through the backend's Flutterwave integration.
 *
 * Providers and plans come from the API (never hard-coded), the price is always re-checked on the server, and
 * the wallet is debited there. The Idempotency-Key lives on the form so a retry after a dropped connection can
 * never charge twice. All DOM is built with createElement: provider/plan names are data, not markup.
 */
import { authorizedRequest } from '../state/session.js';
import { withPin } from '../state/security.js';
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
let billOpenHandler = null;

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

const PAYMENT_KINDS = {
  AIRTIME: { kind: 'airtime', service: 'airtime' },
  MOBILEDATA: { kind: 'airtime', service: 'data' },
  UTILITYBILLS: { kind: 'utilities', service: '' },
  CABLEBILLS: { kind: 'cable', service: '' },
};

export function findFrequentBillPayments(rows = [], limit = 5) {
  const grouped = new Map();
  for (const payment of rows || []) {
    if (payment.status !== 'successful') continue;
    const category = String(payment.category || '').trim().toUpperCase();
    const destination = PAYMENT_KINDS[category]
      || (/internet|^INT/i.test(category) ? { kind: 'internet', service: '' } : null);
    const biller = String(payment.biller_name || '').trim();
    const account = String(payment.customer_id || '').trim();
    if (!destination || !biller || !account) continue;

    const key = JSON.stringify([
      category, payment.biller_code || biller.toLowerCase(),
      payment.item_code || payment.item_name || '', account,
    ]);
    const existing = grouped.get(key);
    if (existing) existing.count += 1;
    else grouped.set(key, { payment, count: 1, ...destination });
  }
  return [...grouped.values()].sort((a, b) => b.count - a.count).slice(0, limit);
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
  button.dataset.itemCode = payment.item_code || '';
  button.dataset.billerCode = payment.biller_code || '';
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

export function billKindForCategory(category) {
  const code = String(category || '').trim().toUpperCase();
  return PAYMENT_KINDS[code] || (/internet|^INT/i.test(code) ? { kind: 'internet', service: '' } : null);
}

export function fetchSavedBillBeneficiaries() {
  return authorizedRequest(ENDPOINTS.bills.beneficiaries);
}

function renderFrequentBillBeneficiaries(rows, onOpenBill) {
  const rail = document.getElementById('frequentBillRail');
  if (!rail) return;
  const accounts = findFrequentBillPayments(rows);
  rail.replaceChildren(...(accounts.length
    ? accounts.map(({ payment, count, kind, service }) => h('button', {
      type: 'button',
      class: 'quick-bill-chip',
      onclick: () => onOpenBill?.(
        kind, payment.customer_id, payment.biller_name, service, payment.item_name || '',
        payment.item_code || '', payment.biller_code || '',
      ),
    },
    h('span', { class: 'chip-avatar' }, String(payment.biller_name).slice(0, 4).toUpperCase()),
    h('span', { class: 'chip-details' },
      h('strong', {}, payment.customer_id),
      h('span', {}, `${payment.biller_name}${payment.item_name ? ` · ${payment.item_name}` : ''} · ${count} payment${count === 1 ? '' : 's'}`))))
    : [h('p', { class: 'bill-beneficiary-message' }, 'Frequent accounts will appear after successful bill payments.')]));
}

export async function renderSavedBillBeneficiaries(onOpenBill) {
  const rail = document.getElementById('savedBillRail');
  if (!rail) return;
  try {
    const beneficiaries = await fetchSavedBillBeneficiaries();
    rail.replaceChildren(...(beneficiaries.length
      ? beneficiaries.map((beneficiary) => {
        const destination = billKindForCategory(beneficiary.category);
        const item = h('div', { class: 'quick-bill-saved-item' },
          h('button', {
            type: 'button',
            class: 'quick-bill-chip',
            onclick: () => destination && onOpenBill?.(
              destination.kind, beneficiary.customer_id, beneficiary.biller_name, destination.service,
              beneficiary.item_name, beneficiary.item_code, beneficiary.biller_code,
            ),
          },
          h('span', { class: 'chip-avatar bg-blue' }, String(beneficiary.biller_name || 'Bill').slice(0, 4).toUpperCase()),
          h('span', { class: 'chip-details' },
            h('strong', {}, beneficiary.name),
            h('span', {}, `${beneficiary.customer_id} · ${beneficiary.biller_name}${beneficiary.item_name ? ` · ${beneficiary.item_name}` : ''}`))),
          h('button', {
            type: 'button',
            class: 'quick-bill-remove',
            'aria-label': `Remove ${beneficiary.name}`,
            onclick: async () => {
              try {
                await authorizedRequest(ENDPOINTS.bills.beneficiary(beneficiary.id), { method: 'DELETE' });
                await renderSavedBillBeneficiaries(onOpenBill);
              } catch (err) {
                const message = err instanceof ApiError ? err.message : 'Could not remove this saved bill account.';
                if (window.showToast) window.showToast(message, 'error');
                else window.alert(message);
              }
            },
          }, 'Remove'));
        if (!destination) item.firstChild.disabled = true;
        return item;
      })
      : [h('p', { class: 'bill-beneficiary-message' }, 'No saved bill accounts yet. Save an account while paying a bill.')]));
  } catch (err) {
    rail.replaceChildren(h('p', { class: 'bill-beneficiary-message' },
      err instanceof ApiError ? err.message : 'Could not load saved bill accounts.'));
  }
}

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
 * @param {{account?: string, provider?: string, service?: string, item?: string, itemCode?: string, billerCode?: string}} defaults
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
  const selecting = typeof hooks.onSelect === 'function';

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
  const saveBeneficiary = h('input', { id: 'saveBillBeneficiary', type: 'checkbox' });
  const beneficiaryName = h('input', {
    class: 'form-control', id: 'billBeneficiaryName', type: 'text', maxlength: '80',
    placeholder: 'e.g. Home meter', autocomplete: 'off', disabled: true,
  });
  const beneficiaryNameGroup = field('Name this bill account', beneficiaryName, 'billBeneficiaryName');
  const saveBeneficiaryLabel = h('label', { for: 'saveBillBeneficiary', style: 'display:flex;align-items:center;gap:8px;margin:8px 0;' },
    saveBeneficiary, 'Save this account for next time');
  saveBeneficiaryLabel.style.display = selecting ? 'none' : '';
  beneficiaryNameGroup.style.display = 'none';
  const fixedPrice = h('div', { style: 'font-size:20px;font-weight:700;margin:4px 0 12px;display:none' });
  const summary = h('div', { 'aria-live': 'polite', style: 'font-size:13px;color:#64748b;margin:8px 0' });
  const errorBox = h('div', { role: 'alert', style: 'color:#dc2626;font-size:13px;margin:8px 0;display:none' });
  const submitBtn = h('button', { type: 'submit', class: 'btn-primary w-full', id: 'btnSubmitBill', disabled: true }, selecting ? 'Continue' : cfg.submit);

  const whenSel = h('select', { class: 'form-control', id: 'liveWhen' },
    ...[['now', 'Pay now'], ['once', 'Once, on a later date'], ['daily', 'Every day'], ['weekly', 'Every week'], ['monthly', 'Every month']]
      .map(([value, label]) => h('option', { value }, label)));
  if (defaults.schedule) whenSel.value = defaults.schedule;
  const whenInput = h('input', { class: 'form-control', id: 'liveWhenAt', type: 'datetime-local' });
  const whenAtGroup = field('First payment date and time (Nigerian time)', whenInput, 'liveWhenAt');
  const whenGroup = field('When', whenSel, 'liveWhen');
  if (selecting) whenGroup.style.display = 'none';
  const buttonText = () => (selecting ? 'Continue' : whenSel.value === 'now' ? cfg.submit : 'Schedule Payment');
  const syncWhen = () => {
    const later = !selecting && whenSel.value !== 'now';
    whenAtGroup.style.display = later ? '' : 'none';
    whenInput.required = later;
    whenInput.min = new Date(Date.now() + 3600000).toISOString().slice(0, 16); // now, in UTC+1
    submitBtn.textContent = buttonText();
    refreshSummary();
  };

  const form = h('form', { novalidate: false },
    serviceSel && field('Service Type', serviceSel, 'liveService'),
    field('Provider', providerSel, 'liveProvider'),
    h('div', { class: 'form-group', id: 'livePlanGroup' }, h('label', { for: 'livePlan' }, 'Plan / Package'), planSel),
    h('div', { class: 'form-group' }, customerLabel, customerInput, verifyLine),
    amountGroup, fixedPrice, whenGroup, whenAtGroup, saveBeneficiaryLabel, beneficiaryNameGroup, summary, errorBox, submitBtn,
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
        : whenSel.value === 'now'
          ? `You will pay ${naira(amount + item.fee)}${item.fee > 0 ? ` (includes a ${naira(item.fee)} fee)` : ''} from your wallet.`
          : `Nothing is charged today. About ${naira(amount + item.fee)} will be taken from your wallet on each due date.`)
      : '';
    submitBtn.disabled = !(amount > 0 && customerInput.value.trim());
  }

  function selectItem(code) {
    ctx.item = ctx.items.find((i) => i.item_code === code) || null;
    customerLabel.textContent = ctx.item?.label_name || 'Customer ID';
    verifyLine.textContent = '';
    ctx.validated = false;
    showError('');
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
    const autoSelectSingle = single && !defaults.itemCode;
    setOptions(planSel, ctx.items.map((i) => ({ value: i.item_code, label: i.amount > 0 ? `${i.name} — ${naira(i.amount)}` : i.name })), autoSelectSingle ? null : 'Select…');
    document.getElementById('livePlanGroup').style.display = autoSelectSingle ? 'none' : '';
    const matchingItem = (defaults.itemCode && ctx.items.find((item) => item.item_code === defaults.itemCode))
      || (!defaults.itemCode && defaults.item && ctx.items.find((item) => item.name.trim().toLowerCase() === String(defaults.item).trim().toLowerCase()));
    if (matchingItem) {
      planSel.value = matchingItem.item_code;
      selectItem(matchingItem.item_code);
    } else if (single && !defaults.itemCode) {
      selectItem(ctx.items[0].item_code);
    } else if (defaults.itemCode) {
      showError('The saved plan is no longer available. Select a current plan before paying.');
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
      const match = (defaults.billerCode && billers.find((b) => b.biller_code === defaults.billerCode))
        || (wanted && billers.find((b) => b.name.toLowerCase().includes(wanted)));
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
      ctx.customerName = res.name || '';
      verifyLine.style.color = '#059669';
      verifyLine.textContent = `✓ ${res.name || 'Verified'}${res.address ? ` — ${res.address}` : ''}`;
    } catch (err) {
      verifyLine.style.color = '#dc2626';
      verifyLine.textContent = err instanceof ApiError ? err.message : 'Could not verify right now.';
    }
  }

  serviceSel?.addEventListener('change', loadProviders);
  whenSel.addEventListener('change', syncWhen);
  syncWhen();
  providerSel.addEventListener('change', loadItems);
  planSel.addEventListener('change', () => selectItem(planSel.value));
  customerInput.addEventListener('input', () => { verifyLine.textContent = ''; refreshSummary(); });
  customerInput.addEventListener('blur', verifyCustomer);
  amountInput.addEventListener('input', refreshSummary);
  saveBeneficiary.addEventListener('change', () => {
    beneficiaryName.disabled = !saveBeneficiary.checked;
    beneficiaryName.required = saveBeneficiary.checked;
    beneficiaryNameGroup.style.display = saveBeneficiary.checked ? '' : 'none';
    if (saveBeneficiary.checked && !beneficiaryName.value) {
      const provider = providerSel.value ? providerSel.selectedOptions[0]?.textContent : '';
      beneficiaryName.value = [provider, customerInput.value.trim()].filter(Boolean).join(' ').slice(0, 80);
    }
  });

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
      const later = whenSel.value !== 'now';
      const details = {
        biller_code: providerSel.value, item_code: ctx.item.item_code, customer_id: customerInput.value.trim(),
        amount, category: categoryCode() || '',
      };
      const payment = await withPin((pinHeaders) => authorizedRequest(later ? ENDPOINTS.bills.schedules : ENDPOINTS.bills.pay, {
        method: 'POST', timeout: PAY_TIMEOUT_MS, headers: { 'Idempotency-Key': ctx.key, ...pinHeaders },
        body: later ? { ...details, frequency: whenSel.value, first_run_at: `${whenInput.value}:00+01:00` } : details,
      }));
      if (saveBeneficiary.checked) {
        try {
          await authorizedRequest(ENDPOINTS.bills.beneficiaries, {
            method: 'POST',
            body: {
              name: beneficiaryName.value.trim(),
              category: categoryCode() || '',
              biller_code: providerSel.value,
              biller_name: providerSel.selectedOptions[0]?.textContent || '',
              item_code: ctx.item.item_code,
              item_name: ctx.item.name || '',
              customer_id: customerInput.value.trim(),
              customer_name: ctx.customerName || '',
            },
          });
          hooks.onBeneficiarySaved?.();
        } catch (saveError) {
          const message = saveError instanceof ApiError ? saveError.message : 'Could not save this bill account.';
          if (window.showToast) window.showToast(`${later ? 'Payment scheduled' : 'Payment succeeded'}, but ${message}`, 'error');
          else window.alert(`${later ? 'Payment scheduled' : 'Payment succeeded'}, but ${message}`);
        }
      }
      els.modal.classList.remove('active');
      if (later) hooks.onScheduled?.(payment);
      else hooks.onPaid(payment);
    } catch (err) {
      if (err instanceof ApiError) {
        ctx.key = newIdempotencyKey(); // the server answered: a corrected form is a new payment
        showError(err.message);
      } else {
        // Timeout / dropped connection: the payment may have gone through. Keep the same key so a retry is safe.
        showError('We could not confirm whether this payment went through. Check your history before paying again — retrying now is safe and will not charge you twice.');
      }
      submitBtn.disabled = false;
      submitBtn.textContent = buttonText();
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
        p.token && h('div', { class: 'token-code-box' }, 'Token: ', h('strong', {}, p.token)),
        p.token_pending && h('div', { class: 'token-code-box' }, 'Token on the way. Open this page again to check.'))),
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
export async function renderBillHistory(container, { settlePending = true, onOpenBill } = {}) {
  if (onOpenBill) billOpenHandler = onOpenBill;
  const openBill = onOpenBill || billOpenHandler;
  let rows;
  try {
    rows = await authorizedRequest(`${ENDPOINTS.bills.history}?limit=30`);
  } catch (err) {
    renderFrequentBillSuggestion([]);
    renderFrequentBillBeneficiaries([], null);
    void renderSavedBillBeneficiaries(openBill);
    container.replaceChildren(h('p', { style: 'padding:16px;color:#64748b' },
      err instanceof ApiError ? err.message : 'Could not load your payment history.'));
    return false;
  }
  renderFrequentBillSuggestion(rows);
  renderFrequentBillBeneficiaries(rows, openBill);
  void renderSavedBillBeneficiaries(openBill);
  container.replaceChildren(...(rows.length
    ? rows.map(historyRow)
    : [h('p', { style: 'padding:16px;color:#64748b' }, 'No bill payments yet. Your receipts and tokens will appear here.')]));
  if (settlePending) {
    rows.filter((r) => r.status === 'pending').forEach((r) => watchPayment(r.reference, container));
    // Capped so a backlog of old purchases doesn't turn one page view into dozens of pollers.
    rows.filter((r) => r.token_pending).slice(0, 3).forEach((r) => watchPayment(r.reference, container));
  }
  return true;
}

/** Asks the server (which asks Flutterwave) about a pending payment a few times, then refreshes the list. */
export function watchPayment(reference, container, onSettled) {
  let tries = 0;
  const tick = async () => {
    tries += 1;
    try {
      const p = await authorizedRequest(ENDPOINTS.bills.payment(reference));
      if (p.status !== 'pending' && !p.token_pending) {
        onSettled?.(p);
        if (container) renderBillHistory(container, { settlePending: false });
        return;
      }
    } catch { /* transient: keep trying */ }
    if (tries < 12) setTimeout(tick, 5000);
  };
  setTimeout(tick, 3000);
}
