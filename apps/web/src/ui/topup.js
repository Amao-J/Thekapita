/** Wallet top-up pieces shared by the wallet page and the profile page. */
import { fundWallet, verifyFunding } from '../state/ledger.js';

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
  if (funding?.bank_transfer?.account_number) {
    showBankTransfer(funding);
    return { redirected: true, bankTransfer: true, funding };
  }
  const checkoutUrl = safeCheckoutUrl(funding?.payment_link);
  if (checkoutUrl) {
    window.location.assign(checkoutUrl);
    return { redirected: true, funding };
  }
  return { redirected: false, funding };
}

const naira = (v) => `₦${Number(v).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Safe Haven top-ups are paid by bank transfer to a one-off account number. Shows the details, and keeps asking the
 * server whether the money has arrived (the server checks with the bank; nothing is credited from this page).
 */
export function showBankTransfer(funding) {
  const bt = funding.bank_transfer;
  const box = document.createElement('div');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:16px';
  const card = document.createElement('div');
  card.style.cssText = 'background:#fff;color:#111;border-radius:16px;max-width:380px;width:100%;padding:22px;font:15px/1.45 system-ui,sans-serif';
  const row = (label, value) => {
    const p = document.createElement('p');
    p.style.cssText = 'margin:8px 0;display:flex;justify-content:space-between;gap:12px';
    const a = document.createElement('span');
    a.textContent = label;
    a.style.opacity = '.65';
    const b = document.createElement('strong');
    b.textContent = value;
    p.append(a, b);
    return p;
  };
  const title = document.createElement('h3');
  title.textContent = 'Transfer to fund your wallet';
  title.style.margin = '0 0 6px';
  const note = document.createElement('p');
  note.textContent = `Send exactly ${naira(bt.amount)} from any bank app. This account number is for this top-up only.`;
  note.style.cssText = 'margin:0 0 10px;opacity:.8';
  const status = document.createElement('p');
  status.textContent = 'Waiting for your transfer…';
  status.style.cssText = 'margin:12px 0 0;font-weight:600';
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.textContent = 'Copy account number';
  copy.style.cssText = 'margin-top:12px;width:100%;padding:12px;border-radius:10px;border:0;background:#111;color:#fff;font-weight:600;cursor:pointer';
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(bt.account_number); copy.textContent = 'Copied'; } catch { copy.textContent = bt.account_number; }
  };
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = 'Close';
  close.style.cssText = 'margin-top:8px;width:100%;padding:10px;border:0;background:none;cursor:pointer;opacity:.7';
  card.append(title, note, row('Bank', bt.bank_name || 'Safe Haven MFB'), row('Account number', bt.account_number),
    row('Account name', bt.account_name || 'theKapita'), row('Amount', naira(bt.amount)), status, copy, close);
  box.append(card);
  document.body.append(box);

  const deadline = bt.expires_at ? new Date(bt.expires_at).getTime() : Date.now() + 3600_000;
  let timer = null;
  const stop = () => { clearInterval(timer); box.remove(); };
  close.onclick = stop;
  const check = async () => {
    try {
      const state = await verifyFunding(funding.reference, null);
      if (state === 'confirmed') {
        status.textContent = 'Payment received. Your wallet has been credited.';
        clearInterval(timer);
        setTimeout(() => { stop(); window.location.reload(); }, 1800);
      } else if (Date.now() > deadline + 120_000) {
        status.textContent = 'This account number has expired. If you already paid, your wallet will update shortly.';
        clearInterval(timer);
      }
    } catch { /* keep waiting; the next check will try again */ }
  };
  timer = setInterval(check, 6000);
}
