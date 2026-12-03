/**
 * In-app alert for split-bill invitations and reminders, shown on the current page and once per browser session.
 */
import { authorizedRequest, isAuthenticated } from '../state/session.js';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { h } from './dom.js';

const KINDS = new Set(['split_invited', 'split_reminder']);
const SEEN_KEY = 'kapita.splitAlert.seen.v1';
const POLL_MS = 60_000;
const ID = 'kapitaSplitAlert';
let started = false;

function seen() {
  try { return new Set(JSON.parse(sessionStorage.getItem(SEEN_KEY) || '[]')); } catch { return new Set(); }
}

function remember(id) {
  try { sessionStorage.setItem(SEEN_KEY, JSON.stringify([...seen().add(id)])); } catch { /* Private mode. */ }
}

function safeHref(path) {
  const clean = String(path || '').replace(/^\//, '');
  return /^[a-z0-9-]+\.html(\?[\w=&.-]*)?$/i.test(clean) ? clean : 'bills.html';
}

function injectStyle() {
  if (document.getElementById(`${ID}Style`)) return;
  const style = document.createElement('style');
  style.id = `${ID}Style`;
  style.textContent = `
    #${ID}{position:fixed;right:16px;bottom:16px;z-index:2147481000;max-width:360px;width:calc(100% - 32px);background:#fff;color:#14181f;border-radius:14px;padding:16px;box-shadow:0 12px 40px rgba(0,0,0,.28);border-left:5px solid #0b6b3a;font-family:inherit}
    #${ID} strong{display:block;font-size:15px;margin-bottom:4px}
    #${ID} p{margin:0 0 12px;font-size:14px;line-height:1.45;color:#444}
    #${ID} .sa-actions{display:flex;gap:8px}
    #${ID} a,#${ID} button{font:inherit;flex:1;text-align:center;text-decoration:none;border:0;border-radius:9px;padding:10px;cursor:pointer;font-weight:700;font-size:14px}
    #${ID} a{background:#0b6b3a;color:#fff}
    #${ID} button{background:#eef1f4;color:#14181f}
    @media (prefers-color-scheme: dark){#${ID}{background:#1b2027;color:#eef0f3}#${ID} p{color:#b8bec7}#${ID} button{background:#2a313b;color:#eef0f3}}
  `;
  document.head.append(style);
}

async function markRead(id) {
  try {
    await authorizedRequest(ENDPOINTS.notifications.read, { method: 'POST', body: { ids: [id] } });
  } catch (error) {
    console.warn('Could not mark split notification as read.', error);
  }
}

function show(item) {
  remember(item.id);
  injectStyle();
  document.getElementById(ID)?.remove();
  const dismiss = () => card.remove();
  const pay = h('a', { href: safeHref(item.data?.path) }, item.data?.cta || 'Pay your share');
  pay.addEventListener('click', async (event) => {
    event.preventDefault();
    await markRead(item.id);
    window.location.href = pay.href;
  });
  const card = h('div', { id: ID, role: 'alert' },
    h('strong', {}, item.title), h('p', {}, item.body),
    h('div', { class: 'sa-actions' }, pay, h('button', { type: 'button', onclick: dismiss }, 'Later')));
  document.body.append(card);
}

async function check() {
  if (!isAuthenticated() || document.hidden) return;
  try {
    const { items } = await authorizedRequest(`${ENDPOINTS.notifications.inbox}?limit=20`);
    const done = seen();
    const next = items.find((notification) => !notification.read && KINDS.has(notification.kind) && !done.has(notification.id));
    if (next) show(next);
  } catch (error) {
    console.warn('Could not check for split-bill alerts.', error);
  }
}

export function startSplitAlerts() {
  if (started || typeof document === 'undefined') return;
  started = true;
  check();
  setInterval(check, POLL_MS);
}
