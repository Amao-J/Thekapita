/**
 * "Verify your BVN or NIN" reminders. The server decides who must verify (`user.kyc`, see bills/kyc.py); this only
 * shows it: a banner while there is time, and a redirect to the verification page once the deadline has passed.
 * Self-styled, so it works on every page whatever stylesheet it loads.
 */
const ID = 'kapitaKycBanner';
const DISMISS_KEY = 'kapita.kyc.dismissed.v1';
const PAGE = 'kyc.html';

/** Only ever a relative page of this site ("wallet.html?x=1"); anything else becomes the home page. */
export function safeNext(value, fallback = 'index.html') {
  if (typeof value !== 'string' || !/^[a-z0-9_-]+\.html(\?[\w=&%.-]*)?$/i.test(value)) return fallback;
  return value;
}

/** 'none' | 'banner' | 'redirect' for this user on this page. */
export function kycAction(user, path = '', dismissed = false) {
  const kyc = user?.kyc;
  if (!kyc?.required || kyc.verified) return 'none';
  if (/(^|\/)(kyc|auth)\.html$/.test(path)) return 'none';
  if (kyc.blocked) return 'redirect';
  return dismissed ? 'none' : 'banner';
}

function readDismissed() {
  try { return sessionStorage.getItem(DISMISS_KEY) === '1'; } catch { return false; }
}

export function goToKyc() {
  const here = window.location.pathname.split('/').pop() || 'index.html';
  window.location.replace(`${PAGE}?next=${encodeURIComponent(safeNext(here + window.location.search))}`);
}

function banner(kyc) {
  if (document.getElementById(ID)) return;
  const style = document.createElement('style');
  style.textContent = `
    #${ID}{position:fixed;left:12px;right:12px;bottom:12px;z-index:2147482000;background:#0b6b3a;color:#fff;border-radius:14px;
      padding:12px 14px;display:flex;gap:12px;align-items:center;box-shadow:0 10px 30px rgba(0,0,0,.3);font:14px/1.35 system-ui,sans-serif;max-width:520px;margin:0 auto}
    #${ID} span{flex:1}
    #${ID} a{background:#fff;color:#0b6b3a;font-weight:700;border-radius:9px;padding:8px 12px;text-decoration:none;white-space:nowrap}
    #${ID} button{background:none;border:0;color:#fff;opacity:.75;font-size:20px;cursor:pointer;line-height:1}`;
  const left = kyc.days_left;
  const when = left === null || left === undefined ? '' : left <= 0 ? ' Last day.' : ` ${left} day${left === 1 ? '' : 's'} left.`;
  const box = document.createElement('div');
  box.id = ID;
  box.setAttribute('role', 'region');
  box.setAttribute('aria-label', 'Identity verification');
  const text = document.createElement('span');
  text.textContent = `Verify your BVN or NIN to keep topping up, withdrawing and paying bills.${when}`;
  const link = document.createElement('a');
  link.href = `${PAGE}?next=${encodeURIComponent(safeNext((window.location.pathname.split('/').pop() || 'index.html') + window.location.search))}`;
  link.textContent = 'Verify now';
  const close = document.createElement('button');
  close.type = 'button';
  close.setAttribute('aria-label', 'Hide for now');
  close.textContent = '\u00d7';
  close.addEventListener('click', () => {
    try { sessionStorage.setItem(DISMISS_KEY, '1'); } catch { /* fine: it simply comes back next page */ }
    box.remove();
  });
  box.append(text, link, close);
  document.head.append(style);
  document.body.append(box);
}

export function applyKycGate(user) {
  if (typeof document === 'undefined') return;
  const action = kycAction(user, window.location.pathname, readDismissed());
  if (action === 'none') document.getElementById(ID)?.remove();
  else if (action === 'redirect') goToKyc();
  else if (document.body) banner(user.kyc);
  else document.addEventListener('DOMContentLoaded', () => banner(user.kyc), { once: true });
}
