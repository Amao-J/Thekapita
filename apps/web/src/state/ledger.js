/**
 * SINGLE OWNER of the wallet balance and wallet actions. Replaces
 * js/constants.js's KAPITA_MOCK.WALLET_BALANCE_DISPLAY (which was itself a
 * patch for two pages hardcoding two different numbers) with the real
 * thing: one fetch, cached here, read by every page through
 * getBalanceDisplay() / subscribe().
 *
 * wallet.js and profile.js both import from here now — neither hardcodes a
 * balance, and neither can drift from the other, because there's only one
 * copy of the number in memory.
 */
import { authorizedRequest } from './session.js';
import { withPin } from './security.js';
import { newIdempotencyKey } from '../api/client.js';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { formatCurrency } from '@thekapita/shared/currency';

let balanceState = {
  balance: null, currency: 'NGN', dailyLimit: null, monthlyLimit: null,
  transferFee: null, freeTransfersPerDay: null,
};
const listeners = new Set();

function notify() {
  listeners.forEach((fn) => fn(balanceState));
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getBalance() {
  return balanceState;
}

export function getBalanceDisplay() {
  return balanceState.balance == null ? '—' : formatCurrency(balanceState.balance, balanceState.currency);
}

/** Newest first: [{id, kind: 'credit'|'debit', amount, counterparty, status, created_at}] */
export async function loadTransactions(limit = 30) {
  return authorizedRequest(`${ENDPOINTS.wallet.transactions}?limit=${limit}`);
}

export async function loadWalletAnalytics() {
  return authorizedRequest(ENDPOINTS.wallet.analytics);
}

export async function refreshBalance() {
  const data = await authorizedRequest(ENDPOINTS.wallet.balance);
  balanceState = {
    balance: data.balance,
    currency: data.currency,
    dailyLimit: data.daily_limit,
    monthlyLimit: data.monthly_limit,
    transferFee: data.transfer_fee,
    freeTransfersPerDay: data.free_transfers_per_day,
  };
  notify();
  return balanceState;
}

/** @param {number} amount @param {'card'|'bank_transfer'|'ussd'} channel */
export async function fundWallet(amount, channel) {
  const result = await authorizedRequest(ENDPOINTS.wallet.fund, {
    method: 'POST',
    body: { amount, channel },
    headers: { 'Idempotency-Key': newIdempotencyKey() },
  });
  await refreshBalance();
  return result;
}

/** Called when Flutterwave sends the customer back to the wallet page. Server re-verifies before crediting. */
export async function verifyFunding(txRef, transactionId) {
  const result = await authorizedRequest(
    `${ENDPOINTS.payments.verifyFunding}?tx_ref=${encodeURIComponent(txRef)}&transaction_id=${encodeURIComponent(transactionId || '')}`,
  );
  await refreshBalance();
  return result.status; // 'confirmed' | 'failed' | 'pending' | 'unknown'
}

/**
 * Who does this ID / @handle / email belong to? Show the answer to the sender and get a "yes" before sending.
 * @returns {Promise<{full_name: string, kapita_id: string, handle: string|null}>}
 */
export async function lookupRecipient(query) {
  return authorizedRequest(`${ENDPOINTS.wallet.recipient}?q=${encodeURIComponent(query)}`);
}

/**
 * Pass the canonical `kapita_id` that lookupRecipient returned, so the person who was confirmed is who gets paid.
 * Reuse one `idempotencyKey` for every retry of the same transfer so a dropped connection can never debit twice.
 */
export async function sendMoney(recipientKapitaId, amount, _note, idempotencyKey = newIdempotencyKey()) {
  return withPin((pinHeaders) => authorizedRequest(ENDPOINTS.wallet.send, {
    method: 'POST',
    body: { recipient_kapita_id: recipientKapitaId, amount },
    headers: { 'Idempotency-Key': idempotencyKey, ...pinHeaders },
  }));
}
