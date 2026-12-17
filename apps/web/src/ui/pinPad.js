/**
 * PIN entry + PIN setup dialogs. Self-styled (like legalGate.js) so they work on every page.
 *  - askForConfirmation(confirm)  -> token | null   (4-digit pad; `confirm(pin)` trades the PIN for a token)
 *  - openPinSetup({reason})       -> true | false   (create a PIN; needs the account password)
 *  - openPinChange() / openPinReset()               (profile > Security)
 */
import { h } from './dom.js';
import { setPin, changePin, resetPin } from '../state/security.js';
import { ApiError } from '../api/client.js';

const ID = 'kapitaPinGate';
const LEN = 4;

function injectStyle() {
  if (document.getElementById(`${ID}Style`)) return;
  const s = document.createElement('style');
  s.id = `${ID}Style`;
  s.textContent = `
    #${ID}{position:fixed;inset:0;z-index:2147483100;background:rgba(10,14,20,.72);display:flex;align-items:center;justify-content:center;padding:16px;font-family:inherit}
    #${ID} .pg-card{background:#fff;color:#14181f;border-radius:16px;max-width:360px;width:100%;padding:24px;box-shadow:0 20px 60px rgba(0,0,0,.35);text-align:center}
    #${ID} h2{margin:0 0 6px;font-size:19px}
    #${ID} p{margin:0 0 14px;font-size:13.5px;line-height:1.45;color:#555}
    #${ID} .pg-dots{display:flex;gap:12px;justify-content:center;margin:14px 0}
    #${ID} .pg-dot{width:14px;height:14px;border-radius:50%;border:2px solid #0b6b3a}
    #${ID} .pg-dot.on{background:#0b6b3a}
    #${ID} .pg-keys{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:10px 0}
    #${ID} .pg-key{font:inherit;font-size:20px;font-weight:600;padding:14px 0;border-radius:12px;border:1px solid #d9dde3;background:#f6f7f9;color:inherit;cursor:pointer}
    #${ID} .pg-key:active{background:#e6e9ee}
    #${ID} .pg-err{color:#b3261e;font-size:13px;min-height:18px;margin:4px 0}
    #${ID} input.pg-in{width:100%;box-sizing:border-box;font:inherit;padding:11px 12px;border-radius:10px;border:1px solid #c9ced6;margin:0 0 10px;background:#fff;color:#14181f}
    #${ID} .pg-go{font:inherit;width:100%;border:0;border-radius:10px;padding:12px;background:#0b6b3a;color:#fff;font-weight:700;cursor:pointer}
    #${ID} .pg-go:disabled{opacity:.5;cursor:not-allowed}
    #${ID} .pg-link{background:none;border:0;color:#666;font:inherit;font-size:13px;margin-top:8px;cursor:pointer;text-decoration:underline}
    @media (prefers-color-scheme: dark){#${ID} .pg-card{background:#1b2027;color:#eef0f3}#${ID} p{color:#b8bec7}#${ID} .pg-key{background:#262c35;border-color:#38404c}#${ID} input.pg-in{background:#12161b;color:#eef0f3;border-color:#38404c}#${ID} .pg-dot{border-color:#5fd28f}#${ID} .pg-dot.on{background:#5fd28f}}
  `;
  document.head.append(s);
}

function shell(content) {
  document.getElementById(ID)?.remove();
  injectStyle();
  const root = h('div', { id: ID, role: 'dialog', 'aria-modal': 'true' }, h('div', { class: 'pg-card' }, content));
  document.body.append(root);
  return root;
}

let activeKeys = null; // only one pad listens to the keyboard at a time
function dropKeys() { if (activeKeys) document.removeEventListener('keydown', activeKeys); activeKeys = null; }
const close = () => { dropKeys(); document.getElementById(ID)?.remove(); };

/** A reusable 4-digit pad. `onComplete(pin, api)` is called when 4 digits are in; api.error(msg) shakes it clear. */
function pad({ title, text, onComplete, onCancel, extra }) {
  let value = '';
  const dots = Array.from({ length: LEN }, () => h('span', { class: 'pg-dot' }));
  const err = h('p', { class: 'pg-err', role: 'alert' });
  let busy = false;
  const paint = () => dots.forEach((d, i) => d.classList.toggle('on', i < value.length));
  const api = {
    error(msg) { err.textContent = msg; value = ''; paint(); busy = false; },
  };
  async function press(k) {
    if (busy) return;
    err.textContent = '';
    if (k === 'del') value = value.slice(0, -1);
    else if (value.length < LEN) value += k;
    paint();
    if (value.length === LEN) { busy = true; await onComplete(value, api); }
  }
  const keys = [1, 2, 3, 4, 5, 6, 7, 8, 9, null, 0, 'del'].map((k) =>
    k === null ? h('span') : h('button', { type: 'button', class: 'pg-key', 'aria-label': k === 'del' ? 'Delete' : String(k), onclick: () => press(k) }, k === 'del' ? '⌫' : String(k)));
  const keyHandler = (e) => {
    if (e.target instanceof HTMLInputElement) return; // typing in the password box
    if (/^\d$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') press('del');
    else if (e.key === 'Escape') onCancel();
  };
  dropKeys();
  activeKeys = keyHandler;
  document.addEventListener('keydown', keyHandler);
  const cancel = h('button', { type: 'button', class: 'pg-link', onclick: onCancel }, 'Cancel');
  return h('div', {}, h('h2', {}, title), text ? h('p', {}, text) : null, h('div', { class: 'pg-dots' }, dots), err,
    h('div', { class: 'pg-keys' }, keys), extra || null, cancel);
}

/** Ask for the PIN and exchange it for a confirmation token via `confirm(pin)`. Resolves null if cancelled. */
export function askForConfirmation(confirm) {
  if (typeof document === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const finish = (v) => { close(); resolve(v); };
    const render = () => shell(pad({
      title: 'Confirm payment',
      text: 'Enter your 4-digit payment PIN.',
      onCancel: () => finish(null),
      onComplete: async (pin, api) => {
        try {
          finish(await confirm(pin));
        } catch (err) {
          if (err instanceof ApiError && err.code === 'pin_locked') {
            shell(h('div', {}, h('h2', {}, 'PIN locked'), h('p', {}, err.message), h('button', { type: 'button', class: 'pg-go', onclick: () => finish(null) }, 'OK')));
          } else {
            api.error(err instanceof ApiError ? err.message : 'Could not verify your PIN.');
          }
        }
      },
      extra: h('button', { type: 'button', class: 'pg-link', onclick: () => { openPinReset().then(() => render()); } }, 'Forgot PIN?'),
    }));
    render();
  });
}

function twoStepPin({ title, firstText, onDone, onCancel, extraFields }) {
  // Step 1: choose, step 2: repeat. `onDone(pin)` returns an error string or null on success.
  let chosen = null;
  const mount = () => shell(pad({
    title: chosen ? 'Confirm your PIN' : title,
    text: chosen ? 'Enter the same 4 digits again.' : firstText,
    onCancel,
    extra: chosen ? null : extraFields?.node,
    onComplete: async (pin) => {
      if (!chosen) { chosen = pin; mount(); return; }
      if (pin !== chosen) { chosen = null; mount(); document.querySelector(`#${ID} .pg-err`).textContent = 'The PINs did not match. Start again.'; return; }
      const problem = await onDone(pin);
      if (problem) { chosen = null; mount(); document.querySelector(`#${ID} .pg-err`).textContent = problem; }
    },
  }));
  mount();
}

function passwordField(label) {
  const input = h('input', { class: 'pg-in', type: 'password', autocomplete: 'current-password', placeholder: label, 'aria-label': label });
  return { node: input, get value() { return input.value; } };
}

/** First-time setup. Needs the account password. Resolves true once saved. */
export function openPinSetup({ reason } = {}) {
  return new Promise((resolve) => {
    const pw = passwordField('Account password');
    twoStepPin({
      title: 'Create payment PIN',
      firstText: reason || 'Choose a 4-digit PIN. Avoid 1234 or repeated digits.',
      extraFields: pw,
      onCancel: () => { close(); resolve(false); },
      onDone: async (pin) => {
        if (!pw.value) return 'Enter your account password first, then your PIN.';
        try { await setPin(pin, pw.value); close(); resolve(true); return null; } catch (err) { return err.message; }
      },
    });
  });
}

export function openPinChange() {
  return new Promise((resolve) => {
    const cur = passwordField('Current PIN');
    cur.node.type = 'password';
    cur.node.inputMode = 'numeric';
    cur.node.maxLength = LEN;
    cur.node.autocomplete = 'off';
    twoStepPin({
      title: 'New payment PIN',
      firstText: 'Type your current PIN in the box, then choose the new one.',
      extraFields: cur,
      onCancel: () => { close(); resolve(false); },
      onDone: async (pin) => {
        try { await changePin(cur.value, pin); close(); resolve(true); return null; } catch (err) { return err.message; }
      },
    });
  });
}

/** Forgot PIN: prove who you are with the account password, then choose a new PIN (this also removes biometrics). */
export function openPinReset() {
  return new Promise((resolve) => {
    const pw = passwordField('Account password');
    twoStepPin({
      title: 'Reset payment PIN',
      firstText: 'Enter your account password, then choose a new PIN.',
      extraFields: pw,
      onCancel: () => { close(); resolve(false); },
      onDone: async (pin) => {
        if (!pw.value) return 'Enter your account password first.';
        try { await resetPin(pw.value, pin); close(); resolve(true); return null; } catch (err) { return err.message; }
      },
    });
  });
}
