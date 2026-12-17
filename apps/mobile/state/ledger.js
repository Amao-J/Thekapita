/**
 * SINGLE OWNER of the wallet balance on mobile: same public API as apps/web/src/state/ledger.js (refreshBalance,
 * getBalanceDisplay, startFunding, sendMoney, subscribe), so a screen reads exactly like a web page.
 *
 * The rules that keep the number honest (each one was a real bug before):
 *  - It always comes from `GET /wallet/balance`; no screen may display a made-up or remembered amount.
 *  - It belongs to ONE signed-in account. Signing out, or a different account signing in, wipes it and drops any
 *    response still in flight, so one person can never see another's balance on a shared phone.
 *  - Only the newest request may update it (`seq`), so a slow older reply can never overwrite a fresher one, and an
 *    older reply can never undo a refresh made right after a payment.
 *  - A failed refresh keeps the last known amount but is flagged (`status: 'error'`, `stale`) rather than silent.
 *  - Money-moving actions call `refreshBalance()` afterwards but never let a failed refresh turn a successful payment
 *    into a reported failure.
 *  - Screens read it with `useWalletBalance()`, which also refreshes when the app returns to the foreground.
 */
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { authorizedRequest, getSession, subscribe as subscribeSession } from './session.js';
import { newIdempotencyKey } from '../api/client.js';
import { withPin } from './security.js';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { formatCurrency } from '@thekapita/shared/currency';

const EMPTY = Object.freeze({
  balance: null, // decimal string from the API ("9500.00"), or null until the first successful read
  currency: 'NGN',
  dailyLimit: null,
  monthlyLimit: null,
  transferFee: null,
  freeTransfersPerDay: null,
  status: 'idle', // idle | loading | ready | error
  error: '',
  updatedAt: 0, // ms timestamp of the last successful read
});

let state = EMPTY;
let owner = null; // kapita_id of the account the cached numbers belong to
let epoch = 0; // bumped whenever the account changes or signs out; stale responses are dropped
let latest = 0; // sequence number of the newest refresh request
const listeners = new Set();

function notify() {
  listeners.forEach((fn) => fn(state));
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getBalance() {
  return state;
}

export function getBalanceDisplay() {
  return state.balance == null ? '—' : formatCurrency(state.balance, state.currency);
}

/** Forget everything (sign-out, account switch). In-flight responses from before this are ignored. */
export function resetLedger() {
  epoch += 1;
  owner = null;
  state = EMPTY;
  notify();
}

/** Reads the balance. Resolves with the new state; rejects (and flags `status: 'error'`) if the call fails. */
export async function refreshBalance() {
  const myEpoch = epoch;
  const mySeq = (latest += 1);
  if (state.status !== 'ready') {
    state = { ...state, status: 'loading', error: '' };
    notify();
  }
  try {
    const data = await authorizedRequest(ENDPOINTS.wallet.balance);
    if (myEpoch !== epoch || mySeq !== latest) return state; // signed out / another account / a newer request exists
    state = {
      balance: data.balance,
      currency: data.currency || 'NGN',
      dailyLimit: data.daily_limit,
      monthlyLimit: data.monthly_limit,
      transferFee: data.transfer_fee,
      freeTransfersPerDay: data.free_transfers_per_day,
      status: 'ready',
      error: '',
      updatedAt: Date.now(),
    };
    notify();
    return state;
  } catch (err) {
    if (myEpoch === epoch && mySeq === latest) {
      state = { ...state, status: 'error', error: err?.message || 'Could not load your balance.' };
      notify();
    }
    throw err;
  }
}

/** For after a payment: refresh, but never let a failed refresh look like a failed payment. */
export function refreshBalanceQuietly() {
  return refreshBalance().catch(() => state);
}

/** Whole kobo, so money comparisons never suffer from floating point (0.1 + 0.2). */
export const toKobo = (value) => Math.round(Number(value) * 100);

/** Is there enough in the wallet for `amount` (naira)? `null` when the balance has not been read yet. */
export function canAfford(amount) {
  if (state.balance == null) return null;
  return toKobo(state.balance) >= toKobo(amount);
}

// ---- who is signed in: keep the cache tied to exactly one account --------------------------------
subscribeSession((session) => {
  if (!session.accessToken) {
    if (owner !== null || state !== EMPTY) resetLedger();
    return;
  }
  const id = session.user?.kapita_id || null;
  if (!id || id === owner) return;
  if (owner !== null) resetLedger(); // a different account signed in without a sign-out in between
  owner = id;
  refreshBalance().catch(() => {});
});

const STALE_MS = 10_000;

/**
 * The balance for a screen. Refreshes on mount if the cached value is older than `maxAgeMs` (0 = always) and every
 * time the app returns to the foreground, so a top-up confirmed while the app was in the background shows up.
 */
export function useWalletBalance({ maxAgeMs = STALE_MS } = {}) {
  const [snapshot, setSnapshot] = useState(state);
  useEffect(() => {
    const off = subscribe(setSnapshot);
    setSnapshot(state);
    const signedIn = () => Boolean(getSession().accessToken);
    if (signedIn() && Date.now() - state.updatedAt >= maxAgeMs) refreshBalance().catch(() => {});
    const app = AppState.addEventListener('change', (next) => {
      if (next === 'active' && signedIn()) refreshBalance().catch(() => {});
    });
    return () => {
      off();
      app.remove();
    };
  }, [maxAgeMs]);
  return {
    ...snapshot,
    amount: snapshot.balance == null ? null : Number(snapshot.balance),
    display: snapshot.balance == null ? '—' : formatCurrency(snapshot.balance, snapshot.currency),
    loading: snapshot.status === 'loading' && snapshot.balance == null,
    stale: snapshot.status === 'error',
    refresh: refreshBalance,
  };
}

// ---- wallet data -----------------------------------------------------------------------------------

export function loadTransactions(limit = 30, offset = 0) {
  return authorizedRequest(`${ENDPOINTS.wallet.transactions}?limit=${limit}&offset=${offset}`);
}

export function loadWalletAnalytics() {
  return authorizedRequest(ENDPOINTS.wallet.analytics);
}

/**
 * Starts a top-up. Nothing is credited yet: the server returns a hosted checkout link (`payment_link`) and the wallet
 * is credited only after the payment provider confirms it (see verifyFunding).
 * @returns {Promise<{status: string, reference: string, payment_link?: string, message: string}>}
 */
export function startFunding(amount, channel, idempotencyKey = newIdempotencyKey()) {
  return authorizedRequest(ENDPOINTS.wallet.fund, {
    method: 'POST',
    body: { amount, channel },
    headers: { 'Idempotency-Key': idempotencyKey },
  });
}

/** Back-compat name used by older screens. */
export const fundWallet = startFunding;

/** Asks the server to confirm a top-up with the payment provider; refreshes the balance once it is credited. */
export async function verifyFunding(reference, transactionId = '') {
  const qs = `tx_ref=${encodeURIComponent(reference)}${transactionId ? `&transaction_id=${encodeURIComponent(transactionId)}` : ''}`;
  const result = await authorizedRequest(`${ENDPOINTS.payments.verifyFunding}?${qs}`);
  if (result.status === 'confirmed') await refreshBalanceQuietly();
  return result;
}

export function loadTopups(limit = 10) {
  return authorizedRequest(`${ENDPOINTS.payments.topups}?limit=${limit}`);
}

// ---- money out ---------------------------------------------------------------------------------------

/**
 * Who does this ID / @handle / email belong to? Show the answer to the sender and get a "yes" before sending.
 * @returns {Promise<{full_name: string, kapita_id: string, handle: string|null}>}
 */
export function lookupRecipient(query) {
  return authorizedRequest(`${ENDPOINTS.wallet.recipient}?q=${encodeURIComponent(query)}`);
}

/**
 * Pass the canonical `kapita_id` that lookupRecipient returned, so the person who was confirmed is who gets paid.
 * Reuse one `idempotencyKey` for every retry of the same transfer so a dropped connection can never debit twice.
 */
export async function sendMoney(recipientKapitaId, amount, _note, idempotencyKey = newIdempotencyKey()) {
  const result = await withPin((pinHeaders) => authorizedRequest(ENDPOINTS.wallet.send, {
    method: 'POST',
    body: { recipient_kapita_id: recipientKapitaId, amount },
    headers: { 'Idempotency-Key': idempotencyKey, ...pinHeaders },
  }));
  await refreshBalanceQuietly();
  return result;
}
