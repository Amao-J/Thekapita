/** Wallet top-up pieces shared by the wallet page and the profile page. */
import { fundWallet } from '../state/ledger.js';

// Mirror WALLET_TOPUP_MIN / WALLET_TOPUP_MAX on the server, which stays the authority.
export const TOPUP_MIN = 100;
export const TOPUP_MAX = 1000000;

export function topupLimitsHint() {
  return `Between ₦${TOPUP_MIN.toLocaleString('en-NG')} and ₦${TOPUP_MAX.toLocaleString('en-NG')}`;
}

/** Returns an error message, or null when the amount is acceptable. */
export function validateTopupAmount(amount) {
  if (!Number.isFinite(amount) || amount <= 0) return 'Enter a valid amount greater than zero.';
  if (Math.round(amount * 100) !== amount * 100 && Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) {
    return 'Use at most two decimal places.';
  }
  if (amount < TOPUP_MIN || amount > TOPUP_MAX) return `Top-ups must be ${topupLimitsHint().toLowerCase()}.`;
  return null;
}

/** Only ever send the browser to our payment providers' own https checkout. */
export function safeCheckoutUrl(link) {
  try {
    const url = new URL(link);
    return url.protocol === 'https:' && /(^|\.)(flutterwave|monnify)\.com$/.test(url.hostname) ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Starts a top-up. Resolves to { redirected: true } after handing over to checkout, or
 * { redirected: false, funding } when the provider is not configured (request recorded only).
 * The wallet is credited by the server after it verifies the payment, never from this redirect.
 */
export async function startTopup(amount, channel) {
  const funding = await fundWallet(amount, channel);
  const checkoutUrl = safeCheckoutUrl(funding?.payment_link);
  if (checkoutUrl) {
    window.location.assign(checkoutUrl);
    return { redirected: true, funding };
  }
  return { redirected: false, funding };
}
