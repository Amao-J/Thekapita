/** Wallet -> bank withdrawal flow, rendered into the wallet modal. DOM is built with h(): no innerHTML with data. */
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { newIdempotencyKey } from '../api/client.js';
import { authorizedRequest } from '../state/session.js';
import { withPin } from '../state/security.js';
import { h, money } from '../ui/dom.js';

// Withdrawal limits are fetched from the server and remain authoritative there.
const FEE_RATE_LABEL = '1.5%';
const POLL_MS = 4000;
const POLL_TRIES = 6;

const toast = (message, type = 'info') => window.showToast?.(message, type);

export async function renderWithdrawFlow(root, { onChange = () => {}, onClose = () => window.closeWalletModal?.() } = {}) {
  let banks = [];
  let limits = null;
  let draft = { bank_code: '', account_number: '', amount: '' };
  let quote = null;
  let idempotencyKey = null;

  const show = (...nodes) => root.replaceChildren(...nodes);

  function loading(text) {
    show(h('p', { class: 'wallet-form-help', role: 'status' }, text));
  }

  async function start(errorText) {
    if (!banks.length || !limits) {
      loading('Loading banks…');
      try {
        if (!banks.length) banks = await authorizedRequest(ENDPOINTS.withdrawals.banks);
        if (!limits) limits = await authorizedRequest(ENDPOINTS.withdrawals.limits);
      } catch (err) {
        show(h('p', { role: 'alert' }, err.message || 'Withdrawals are unavailable right now.'));
        return;
      }
    }
    quote = null;
    idempotencyKey = null;
    renderForm(errorText);
  }

  function renderForm(errorText) {
    const bank = h('select', { id: 'wdBank', class: 'form-control', required: true },
      h('option', { value: '' }, 'Choose your bank'),
      banks.map((b) => h('option', { value: b.code, selected: b.code === draft.bank_code }, b.name)));
    const account = h('input', {
      id: 'wdAccount', class: 'form-control', type: 'text', inputmode: 'numeric', maxlength: '10',
      pattern: '\\d{10}', placeholder: '10-digit account number', autocomplete: 'off', required: true, value: draft.account_number,
    });
    const amount = h('input', {
      id: 'wdAmount', class: 'form-control', type: 'number',
      min: String(limits.min_per_withdrawal), max: String(limits.max_per_withdrawal), step: '0.01',
      inputmode: 'decimal', placeholder: '0.00', required: true, value: draft.amount,
    });
    const submit = h('button', { type: 'submit', class: 'btn-primary w-full', id: 'wdReviewBtn', disabled: true }, 'Review withdrawal');
    // The account holder's name appears under the number as soon as it is complete, before any amount is typed.
    const holder = h('div', { id: 'wdAccountName', role: 'status', 'aria-live': 'polite', style: 'min-height:20px;margin-top:6px;font-size:14px;font-weight:600;' });
    let lookup = 0;
    const showHolder = (text, color) => {
      holder.textContent = text;
      holder.style.color = color;
    };
    async function resolveAccount() {
      const number = account.value.trim();
      const ticket = ++lookup;
      submit.disabled = true;
      if (!/^\d{10}$/.test(number)) {
        showHolder('', '');
        return;
      }
      if (!bank.value) {
        showHolder('Choose your bank to verify this account.', '#64748b');
        return;
      }
      showHolder('Checking account…', '#64748b');
      try {
        const found = await authorizedRequest(ENDPOINTS.withdrawals.resolve, {
          method: 'POST', body: { bank_code: bank.value, account_number: number },
        });
        if (ticket !== lookup) return;       // a newer lookup superseded this one
        showHolder(found.account_name, '#047857');
        submit.disabled = false;
      } catch (err) {
        if (ticket !== lookup) return;
        showHolder(err.message || 'Could not verify this account.', '#dc2626');
      }
    }
    account.addEventListener('input', resolveAccount);
    bank.addEventListener('change', resolveAccount);

    const form = h('form', {
      class: 'wallet-modal-form',
      onsubmit: async (event) => {
        event.preventDefault();
        draft = { bank_code: bank.value, account_number: account.value.trim(), amount: amount.value };
        submit.disabled = true;
        submit.textContent = 'Checking account…';
        try {
          quote = await authorizedRequest(ENDPOINTS.withdrawals.quote, { method: 'POST', body: {
            bank_code: draft.bank_code, account_number: draft.account_number, amount: Number(draft.amount),
          } });
          idempotencyKey = newIdempotencyKey();
          renderReview();
        } catch (err) {
          submit.disabled = false;
          submit.textContent = 'Review withdrawal';
          toast(err.message || 'Could not check that account.', 'error');
        }
      },
    },
    h('div', { class: 'form-group' }, h('label', { for: 'wdBank' }, 'Bank'), bank),
    h('div', { class: 'form-group' }, h('label', { for: 'wdAccount' }, 'Account number'), account, holder),
    h('div', { class: 'form-group' },
      h('label', { for: 'wdAmount' }, 'Amount to receive (₦)'), amount,
      h('small', { class: 'form-hint' },
        `Tier ${limits.kyc_tier}: ${money(limits.min_per_withdrawal)}–${money(limits.max_per_withdrawal)} per withdrawal; ` +
        `${money(limits.daily_limit)} daily limit (${money(limits.remaining_today)} remaining today). ` +
        `A ${FEE_RATE_LABEL} fee plus the bank transfer fee is added.`)),
    submit);
    show(...(errorText ? [h('p', { role: 'alert', class: 'wallet-form-help' }, errorText)] : []), form);
    if (draft.account_number) resolveAccount();    // returning from the review step: show the name again
  }

  function row(label, value, strong = false) {
    const tag = strong ? 'strong' : 'span';
    return h('div', { class: 'wallet-review-row', style: 'display:flex;justify-content:space-between;gap:12px;padding:6px 0;' },
      h(tag, {}, label), h(tag, {}, value));
  }

  function renderReview() {
    const confirm = h('button', { type: 'button', class: 'btn-primary w-full', id: 'wdConfirmBtn' }, `Withdraw ${money(quote.amount)}`);
    const back = h('button', { type: 'button', class: 'btn-secondary w-full', style: 'margin-top:8px;', onclick: () => renderForm() }, 'Back');
    confirm.addEventListener('click', async () => {
      confirm.disabled = back.disabled = true;
      confirm.textContent = 'Sending…';
      try {
        const result = await withPin((pinHeaders) => authorizedRequest(ENDPOINTS.withdrawals.create, {
          method: 'POST',
          // Same key on every retry of this confirmation, so a double-tap can never withdraw twice.
          headers: { 'Idempotency-Key': idempotencyKey, ...pinHeaders },
          body: { bank_code: draft.bank_code, account_number: draft.account_number, amount: Number(draft.amount), expected_total: quote.total },
        }));
        onChange();
        renderResult(result);
      } catch (err) {
        confirm.disabled = back.disabled = false;
        confirm.textContent = `Withdraw ${money(quote.amount)}`;
        if (err.status === 409) {
          // The fee moved since the quote: ask again so the user sees the new total before confirming.
          toast(err.message, 'info');
          renderForm();
          return;
        }
        toast(err.message || 'Could not start the withdrawal.', 'error');
        onChange();
      }
    });
    show(
      h('div', { class: 'pending-ledger-notice' }, h('div', {},
        h('strong', {}, quote.account_name), h('p', {}, `${quote.bank_name} · ${quote.account_number}`))),
      row('You receive', money(quote.amount)),
      row(`Service fee (${FEE_RATE_LABEL})`, money(quote.platform_fee)),
      row('Bank transfer fee', money(quote.flw_fee)),
      row('Total from your wallet', money(quote.total), true),
      h('div', { style: 'margin-top:16px;' }, confirm, back));
  }

  function renderResult(w) {
    const done = w.status === 'successful';
    const failed = w.status === 'failed';
    const heading = done ? 'Withdrawal sent' : failed ? 'Withdrawal failed' : 'Withdrawal processing';
    const text = done
      ? `${money(w.amount)} is on its way to ${w.account_name}.`
      : failed
        ? 'The transfer did not go through and your wallet has been refunded in full.'
        : `Your ${money(w.amount)} transfer to ${w.account_name} is being processed. This usually takes a few minutes; your wallet shows the final result.`;
    show(
      h('div', { class: 'text-center', role: 'status' }, h('h4', {}, heading), h('p', {}, text),
        h('p', { class: 'wallet-form-help' }, `Reference ${w.reference}`)),
      h('button', { type: 'button', class: 'btn-secondary w-full', onclick: () => onClose() }, 'Done'));
    if (!done && !failed) pollUntilSettled(w.reference);
  }

  function pollUntilSettled(reference, tries = POLL_TRIES) {
    if (tries <= 0) return;
    setTimeout(async () => {
      if (!root.isConnected) return;   // modal was closed
      try {
        const w = await authorizedRequest(ENDPOINTS.withdrawals.withdrawal(reference));
        if (w.status !== 'pending') {
          onChange();
          renderResult(w);
          return;
        }
      } catch {
        /* keep trying; the server's reconcile job settles it either way */
      }
      pollUntilSettled(reference, tries - 1);
    }, POLL_MS);
  }

  await start();
}
