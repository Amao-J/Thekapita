/** The Auto-Pay tab: the signed-in user's scheduled bill payments. DOM is built with textContent only. */
import { authorizedRequest, isAuthenticated } from '../state/session.js';
import { withPin, isCancelled } from '../state/security.js';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { ApiError } from '../api/client.js';

const naira = (n) => `₦${Number(n).toLocaleString('en-NG', { maximumFractionDigits: 2 })}`;
const when = (iso) => new Date(iso).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' });

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export async function renderScheduledBills() {
  const list = document.getElementById('scheduledBillList');
  if (!list || !isAuthenticated()) return;
  const note = (text) => list.replaceChildren(el('p', 'hint-text', text));
  let rows;
  try {
    rows = await authorizedRequest(ENDPOINTS.bills.schedules);
  } catch (err) {
    return note(err instanceof ApiError ? err.message : 'Could not load your scheduled payments.');
  }
  if (!rows.length) return note('No scheduled bills yet.');
  list.replaceChildren(...rows.map(card));
}

function action(label, run) {
  const button = el('button', 'btn-secondary', label);
  button.type = 'button';
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await run();
    } catch (err) {
      if (!isCancelled(err)) window.alert(err instanceof ApiError ? err.message : 'Something went wrong. Try again.');
    }
    await renderScheduledBills();
  });
  return button;
}

function card(s) {
  const item = el('div', 'autopay-item-card');
  const left = el('div', 'autopay-left');
  const next = s.status === 'active' ? `Next: ${when(s.next_run_at)}` : s.status_label;
  const details = el('div');
  details.append(
    el('h3', '', `${s.item_name || s.biller_name} · ${naira(s.amount + s.fee)}`),
    el('p', '', `${s.customer_id} · ${s.frequency_label} · ${next}`),
  );
  if (s.last_error) details.append(el('p', '', `Last attempt: ${s.last_error}`));
  left.append(details);
  const buttons = el('div');
  if (s.status === 'active') {
    buttons.append(action('Pause', () => authorizedRequest(ENDPOINTS.bills.schedulePause(s.id), { method: 'POST' })));
  } else if (s.status === 'paused') {
    buttons.append(action('Resume', () => withPin((headers) =>
      authorizedRequest(ENDPOINTS.bills.scheduleResume(s.id), { method: 'POST', headers }))));
  }
  buttons.append(action('Delete', async () => {
    if (window.confirm('Delete this scheduled payment?')) {
      await authorizedRequest(ENDPOINTS.bills.schedule(s.id), { method: 'DELETE' });
    }
  }));
  item.append(left, buttons);
  return item;
}
