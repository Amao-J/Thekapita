/**
 * Blocking "Terms of Service & Privacy Policy" prompt. Shown on whatever page the user is on (see session.js)
 * until they accept the CURRENT versions. It can't be dismissed except by signing out. Self-styled so it works
 * on every page regardless of which stylesheet that page loads.
 */
import { h } from './dom.js';
import { acceptLegal, logout } from '../state/session.js';
import { ApiError } from '../api/client.js';

const ID = 'kapitaLegalGate';

function safeUrl(value) {
  try {
    const url = new URL(value, window.location.origin);
    return /^https?:$/.test(url.protocol) ? url.href : '#';
  } catch {
    return '#';
  }
}

function injectStyle() {
  if (document.getElementById(`${ID}Style`)) return;
  const style = document.createElement('style');
  style.id = `${ID}Style`;
  style.textContent = `
    #${ID}{position:fixed;inset:0;z-index:2147483000;background:rgba(10,14,20,.72);display:flex;align-items:center;justify-content:center;padding:16px;font-family:inherit}
    #${ID} .lg-card{background:#fff;color:#14181f;border-radius:16px;max-width:440px;width:100%;padding:24px;box-shadow:0 20px 60px rgba(0,0,0,.35)}
    #${ID} h2{margin:0 0 8px;font-size:20px}
    #${ID} p{margin:0 0 14px;line-height:1.5;font-size:14px;color:#444}
    #${ID} label{display:flex;gap:10px;align-items:flex-start;font-size:14px;line-height:1.4;margin:16px 0;cursor:pointer}
    #${ID} input[type=checkbox]{margin-top:2px;width:18px;height:18px;flex:none}
    #${ID} a{color:#0b6b3a;font-weight:600}
    #${ID} button{font:inherit;border-radius:10px;padding:12px 16px;border:0;cursor:pointer;width:100%}
    #${ID} .lg-go{background:#0b6b3a;color:#fff;font-weight:700}
    #${ID} .lg-go:disabled{opacity:.45;cursor:not-allowed}
    #${ID} .lg-out{background:none;color:#666;margin-top:6px;font-size:13px}
    #${ID} .lg-err{color:#b3261e;font-size:13px;min-height:18px;margin:0 0 8px}
    @media (prefers-color-scheme: dark){#${ID} .lg-card{background:#1b2027;color:#eef0f3}#${ID} p{color:#b8bec7}#${ID} .lg-out{color:#aab}#${ID} a{color:#5fd28f}}
  `;
  document.head.append(style);
}

let pending = null;

/** Shows the prompt (once) and resolves when the user has accepted. Never resolves if they sign out instead. */
export function showLegalGate(legal) {
  if (typeof document === 'undefined') return Promise.resolve();
  if (pending && document.getElementById(ID)) return pending;
  injectStyle();
  let done;
  pending = new Promise((resolve) => { done = resolve; });

  const check = h('input', { type: 'checkbox', id: `${ID}Check` });
  const err = h('p', { class: 'lg-err', role: 'alert' });
  const go = h('button', { type: 'button', class: 'lg-go', disabled: true }, 'Agree and continue');
  check.addEventListener('change', () => { go.disabled = !check.checked; });

  go.addEventListener('click', async () => {
    go.disabled = true;
    err.textContent = '';
    try {
      await acceptLegal(legal);
      overlay.remove();
      pending = null;
      done();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        // The documents changed while this was open: tell the user and show the new versions.
        err.textContent = 'We updated these documents. Please review them and agree again.';
      } else {
        err.textContent = e instanceof ApiError ? e.message : 'Could not save your agreement. Check your connection and try again.';
      }
      go.disabled = !check.checked;
    }
  });

  const signOut = h('button', { type: 'button', class: 'lg-out' }, 'Sign out instead');
  signOut.addEventListener('click', () => { logout(); window.location.href = 'auth.html'; });

  const overlay = h('div', { id: ID, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': `${ID}Title` },
    h('div', { class: 'lg-card' },
      h('h2', { id: `${ID}Title` }, 'Terms of Service & Privacy Policy'),
      h('p', {}, 'To keep using theKapita, please review and agree to our Terms of Service and Privacy Policy.'),
      h('label', { for: `${ID}Check` }, check,
        h('span', {}, 'I have read and agree to the ',
          h('a', { href: safeUrl(legal.terms_url), target: '_blank', rel: 'noopener noreferrer' }, 'Terms of Service'),
          ' and ',
          h('a', { href: safeUrl(legal.privacy_url), target: '_blank', rel: 'noopener noreferrer' }, 'Privacy Policy'))),
      err, go, signOut));
  overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.preventDefault(); });
  document.body.append(overlay);
  check.focus();
  return pending;
}
