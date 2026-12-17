/**
 * Split bills: friends pool money for one bill.
 *
 * Everything money-related happens on the server (shares are computed there, each person only ever pays their own
 * share from their own wallet, and everything is refunded if the bill is cancelled, expires or fails). This module
 * only collects choices and shows state. All DOM is built with h(); names and references are data, not markup.
 */
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { ApiError, newIdempotencyKey } from '../api/client.js';
import { authorizedRequest } from '../state/session.js';
import { withPin } from '../state/security.js';
import { h, money } from '../ui/dom.js';
import { openLiveBillModal } from './billsLive.js';

const KINDS = [
  ['airtime', 'Airtime & Data', 'call'],
  ['utilities', 'Electricity & Utilities', 'bolt'],
  ['cable', 'Cable TV', 'tv'],
  ['internet', 'Internet', 'wifi'],
];
const EXPIRY_CHOICES = [[24, '24 hours'], [48, '2 days'], [72, '3 days'], [168, '7 days']];
const STATUS_STYLE = {
  open: ['#b45309', '#fef3c7'], paying: ['#1d4ed8', '#dbeafe'], paid: ['#047857', '#d1fae5'], refunded: ['#475569', '#e2e8f0'],
};
const POLL_MS = 4000;
const POLL_TRIES = 6;

const message = (err, fallback) => (err instanceof ApiError ? err.message : fallback);

function chip(status, label) {
  const [color, bg] = STATUS_STYLE[status] || STATUS_STYLE.refunded;
  return h('span', { style: `font-size:12px;font-weight:700;padding:3px 10px;border-radius:999px;color:${color};background:${bg};white-space:nowrap;` }, label);
}

function timeLeft(iso) {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return 'closing';
  const hours = Math.floor(ms / 3600000);
  return hours >= 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h left` : hours >= 1 ? `${hours}h ${Math.floor((ms % 3600000) / 60000)}m left` : `${Math.max(1, Math.floor(ms / 60000))}m left`;
}

/** A button that needs a second tap, for actions that move money. */
function confirmButton(label, confirmLabel, onConfirm, cls = 'btn-secondary') {
  const btn = h('button', { type: 'button', class: `${cls} w-full`, style: 'margin-top:8px;' }, label);
  let armed = false;
  btn.addEventListener('click', () => {
    if (!armed) {
      armed = true;
      btn.textContent = confirmLabel;
      setTimeout(() => { armed = false; btn.textContent = label; }, 4000);
      return;
    }
    onConfirm(btn);
  });
  return btn;
}

/**
 * @param {{modal: HTMLElement, title: HTMLElement, subtitle: HTMLElement, content: HTMLElement}} els
 * @param {{onChange?: () => void, reference?: string}} hooks called whenever money may have moved or a split is requested
 */
export function openSplitHub(els, hooks = {}) {
  const onChange = hooks.onChange || (() => {});
  const show = (title, subtitle, ...nodes) => {
    els.title.textContent = title;
    els.subtitle.textContent = subtitle;
    els.content.replaceChildren(...nodes.flat().filter(Boolean));
    els.modal.classList.add('active');
  };
  const errorBox = () => h('div', { role: 'alert', style: 'color:#dc2626;font-size:13px;margin:8px 0;display:none' });
  const setError = (box, text) => { box.textContent = text || ''; box.style.display = text ? 'block' : 'none'; };

  // ---- list ------------------------------------------------------------------------
  async function viewList() {
    show('Split Bills', 'Pool money with friends to pay a bill', h('p', { role: 'status' }, 'Loading…'));
    let splits;
    try {
      splits = await authorizedRequest(ENDPOINTS.splits.mine);
    } catch (err) {
      show('Split Bills', 'Pool money with friends to pay a bill', h('p', { role: 'alert' }, message(err, 'Could not load your splits.')),
        h('button', { type: 'button', class: 'btn-secondary w-full', onclick: viewList }, 'Try again'));
      return;
    }
    const rows = splits.map((s) => h('button', {
      type: 'button', class: 'split-row', onclick: () => viewDetail(s.reference),
      style: 'display:block;width:100%;text-align:left;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:12px;margin-top:8px;cursor:pointer;',
    },
    h('div', { style: 'display:flex;justify-content:space-between;gap:8px;align-items:center;' },
      h('strong', {}, s.title || `${s.biller_name} ${s.item_name}`.trim() || 'Shared bill'), chip(s.status, s.status_label)),
    h('div', { style: 'font-size:13px;color:#64748b;margin-top:4px;' },
      `${money(s.total)} · ${s.shares.filter((x) => x.status === 'funded').length} of ${s.shares.length} paid · ${s.is_organizer ? 'You organized this' : `from ${s.organizer_name}`}`),
    s.my_status && s.my_status !== 'funded' && s.status === 'open'
      ? h('div', { style: 'font-size:13px;font-weight:700;color:#b45309;margin-top:4px;' }, `Your share ${money(s.my_share)} is waiting`) : null));
    show('Split Bills', 'Pool money with friends to pay a bill',
      h('button', { type: 'button', class: 'btn-primary w-full', onclick: viewKinds }, 'Start a new split'),
      rows.length ? rows : h('p', { style: 'color:#64748b;margin-top:12px;' }, 'No splits yet. Start one, or wait for a friend to invite you.'));
  }

  // ---- step 1: which bill ------------------------------------------------------------
  function viewKinds() {
    show('Split a bill', 'What are you paying for?',
      h('div', { style: 'display:grid;gap:8px;' }, KINDS.map(([kind, label, icon]) => h('button', {
        type: 'button', class: 'btn-secondary w-full', style: 'display:flex;gap:10px;align-items:center;justify-content:flex-start;',
        onclick: () => openLiveBillModal(kind, {}, els, { onSelect: viewPeople, onBack: viewKinds }),
      }, h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true' }, icon), label))),
      h('button', { type: 'button', class: 'btn-secondary w-full', style: 'margin-top:8px;', onclick: viewList }, 'Back'));
  }

  // ---- step 2: who ---------------------------------------------------------------------
  function viewPeople(bill) {
    const total = Number(bill.amount) + Number(bill.fee);
    const key = { value: newIdempotencyKey() };
    const titleInput = h('input', { class: 'form-control', id: 'splitTitle', type: 'text', maxlength: '120', value: `${bill.provider_name} ${bill.item_name}`.trim() });
    let mode = 'equal';
    const people = h('div', { id: 'splitPeople' });
    const preview = h('div', { 'aria-live': 'polite', style: 'font-size:14px;font-weight:700;color:#008a57;margin:10px 0;' });
    const err = errorBox();
    const submit = h('button', { type: 'submit', class: 'btn-primary w-full', disabled: true }, 'Create split');
    const expiry = h('select', { class: 'form-control', id: 'splitExpiry' }, EXPIRY_CHOICES.map(([hrs, label]) => h('option', { value: hrs, selected: hrs === 48 }, label)));

    const rowsOf = () => [...people.querySelectorAll('[data-person]')];
    const readPeople = () => rowsOf().map((row) => ({
      identifier: row.querySelector('input[data-id]').value.trim(), amount: row.querySelector('input[data-amt]').value,
    })).filter((p) => p.identifier);

    function refresh() {
      const list = readPeople();
      rowsOf().forEach((row) => { row.querySelector('input[data-amt]').style.display = mode === 'custom' ? '' : 'none'; });
      if (mode === 'equal') {
        preview.textContent = list.length ? `About ${money(total / (list.length + 1))} each, ${list.length + 1} people` : '';
      } else {
        const others = list.reduce((sum, p) => sum + (parseFloat(p.amount) || 0), 0);
        const mine = total - others;
        preview.textContent = list.length ? (mine < 0 ? 'The shares add up to more than the bill.' : `Your share: ${money(mine)}`) : '';
      }
      submit.disabled = !list.length || (mode === 'custom' && total - list.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0) < 0);
    }
    function addRow() {
      const row = h('div', { 'data-person': '', style: 'display:flex;gap:6px;margin-bottom:6px;' },
        h('input', { class: 'form-control', 'data-id': '', type: 'text', placeholder: '@handle, KPT-ID or email', autocomplete: 'off', 'aria-label': 'Friend', oninput: refresh }),
        h('input', { class: 'form-control', 'data-amt': '', type: 'number', min: '1', step: '0.01', placeholder: '₦', style: 'max-width:110px;display:none;', 'aria-label': 'Their share', oninput: refresh }),
        h('button', { type: 'button', class: 'btn-secondary', 'aria-label': 'Remove', onclick: () => { row.remove(); refresh(); } }, '✕'));
      people.append(row);
    }
    addRow();

    const form = h('form', {
      onsubmit: async (event) => {
        event.preventDefault();
        setError(err, '');
        submit.disabled = true;
        submit.textContent = 'Creating…';
        try {
          const split = await authorizedRequest(ENDPOINTS.splits.create, {
            method: 'POST', headers: { 'Idempotency-Key': key.value },
            body: {
              title: titleInput.value.trim(), category: bill.category, biller_code: bill.biller_code, item_code: bill.item_code,
              customer_id: bill.customer_id, amount: bill.amount, mode, expires_in_hours: Number(expiry.value),
              participants: readPeople().map((p) => ({ identifier: p.identifier, ...(mode === 'custom' ? { amount: parseFloat(p.amount) || 0 } : {}) })),
            },
          });
          viewDetail(split.reference, split);
        } catch (e) {
          if (e instanceof ApiError) key.value = newIdempotencyKey();   // the server answered: a corrected form is a new split
          setError(err, message(e, 'Could not reach the server. Check your connection and try again; it will not create a duplicate.'));
          submit.textContent = 'Create split';
          refresh();
        }
      },
    },
    h('div', { style: 'background:#f8fafc;border:1px solid #cbd5e1;border-radius:12px;padding:12px;margin-bottom:12px;font-size:13px;' },
      h('strong', {}, `${bill.provider_name} · ${bill.item_name}`), h('div', {}, bill.customer_name || bill.customer_id),
      h('div', { style: 'font-size:18px;font-weight:700;margin-top:4px;' }, money(total))),
    h('div', { class: 'form-group' }, h('label', { for: 'splitTitle' }, 'Title'), titleInput),
    h('div', { class: 'form-group' }, h('label', {}, 'How to split'),
      h('div', { style: 'display:flex;gap:8px;' },
        ...[['equal', 'Equally'], ['custom', 'Custom amounts']].map(([value, label]) => h('label', { style: 'display:flex;gap:6px;align-items:center;font-weight:600;' },
          h('input', { type: 'radio', name: 'splitMode', value, checked: value === 'equal', onchange: () => { mode = value; refresh(); } }), label)))),
    h('div', { class: 'form-group' }, h('label', {}, 'Who is paying with you?'), people,
      h('button', { type: 'button', class: 'btn-secondary', onclick: () => { addRow(); } }, '+ Add person')),
    preview,
    h('div', { class: 'form-group' }, h('label', { for: 'splitExpiry' }, 'Everyone must pay within'), expiry),
    h('p', { style: 'font-size:12px;color:#64748b;' }, 'Nobody is charged until they tap Pay my share. Money is held until everyone has paid, then the bill is paid. If it expires or is cancelled, everyone is refunded.'),
    err, submit,
    h('button', { type: 'button', class: 'btn-secondary w-full', style: 'margin-top:8px;', onclick: viewKinds }, 'Back'));
    show('Who is splitting?', 'Invite people by @handle, KPT-ID or email', form);
    refresh();
  }

  // ---- detail ----------------------------------------------------------------------------
  async function viewDetail(reference, known = null, pollsLeft = POLL_TRIES) {
    let s = known;
    if (!s) {
      show('Split bill', '', h('p', { role: 'status' }, 'Loading…'));
      try {
        s = await authorizedRequest(ENDPOINTS.splits.split(reference));
      } catch (err) {
        show('Split bill', '', h('p', { role: 'alert' }, message(err, 'Could not load this split.')),
          h('button', { type: 'button', class: 'btn-secondary w-full', onclick: viewList }, 'Back'));
        return;
      }
    }
    const err = errorBox();
    const act = async (btn, path, okChange = true) => {
      setError(err, '');
      btn.disabled = true;
      try {
        const updated = await withPin((pinHeaders) => authorizedRequest(path(s.reference), { method: 'POST', headers: pinHeaders }));
        if (okChange) onChange();
        viewDetail(s.reference, updated);
      } catch (e) {
        btn.disabled = false;
        setError(err, message(e, 'Could not reach the server. Check your connection and try again.'));
      }
    };

    const mineOpen = s.status === 'open' && s.my_share != null;
    const actions = [];
    if (mineOpen && s.my_status !== 'funded') {
      actions.push(confirmButton(`Pay my share ${money(s.my_share)}`, `Tap again to pay ${money(s.my_share)} from your wallet`, (b) => act(b, ENDPOINTS.splits.contribute), 'btn-primary'));
      if (!s.is_organizer && s.my_status === 'invited') actions.push(confirmButton('Decline', 'Tap again to decline', (b) => act(b, ENDPOINTS.splits.decline, false)));
    }
    const mine = s.shares.find((x) => x.is_me);
    if (mineOpen && s.my_status === 'funded' && mine && !mine.covered) {
      actions.push(confirmButton('Take my money back', 'Tap again to take your share back', (b) => act(b, ENDPOINTS.splits.takeBack)));
    }
    if (s.is_organizer && s.status === 'open') {
      const unpaid = s.shares.filter((x) => x.status !== 'funded').reduce((sum, x) => sum + x.amount, 0);
      if (unpaid > 0) actions.push(confirmButton(`Cover the unpaid shares (${money(unpaid)})`, `Tap again to pay ${money(unpaid)} yourself`, (b) => act(b, ENDPOINTS.splits.cover)));
      actions.push(confirmButton('Cancel split & refund everyone', 'Tap again to cancel', (b) => act(b, ENDPOINTS.splits.cancel)));
    }

    const pct = Math.min(100, Math.round((s.funded_total / s.total) * 100));
    show(s.title || 'Split bill', `${s.biller_name} · ${s.item_name}`,
      h('div', { style: 'display:flex;justify-content:space-between;align-items:center;' },
        h('strong', { style: 'font-size:22px;' }, money(s.total)), chip(s.status, s.status_label)),
      h('div', { style: 'font-size:13px;color:#64748b;margin:2px 0 8px;' },
        `${s.customer_name || s.customer_id}${s.customer_name ? ` (${s.customer_id})` : ''} · organized by ${s.is_organizer ? 'you' : s.organizer_name}`),
      h('div', { role: 'progressbar', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100, style: 'height:8px;background:#e2e8f0;border-radius:999px;overflow:hidden;' },
        h('div', { style: `height:100%;width:${pct}%;background:#008a57;` })),
      h('div', { style: 'font-size:12px;color:#64748b;margin:4px 0 10px;' },
        `${money(s.funded_total)} of ${money(s.total)} collected${s.status === 'open' ? ` · ${timeLeft(s.expires_at)}` : ''}`),
      h('div', {}, s.shares.map((x) => h('div', { style: 'display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid #f1f5f9;' },
        h('span', { style: x.is_me ? 'font-weight:700;' : '' }, `${x.is_me ? 'You' : x.name}${x.covered ? ' (covered by organizer)' : ''}`),
        h('span', { style: `font-size:13px;color:${x.status === 'funded' ? '#047857' : '#64748b'};` }, `${money(x.amount)} · ${x.status_label}`)))),
      s.status === 'paid' ? h('p', { style: 'color:#047857;font-weight:700;margin-top:10px;' }, 'The bill has been paid.') : null,
      s.token ? h('p', { style: 'margin-top:10px;font-weight:700;' }, `Token: ${s.token}`) : null,
      s.status === 'paying' ? h('p', { role: 'status', style: 'color:#1d4ed8;margin-top:10px;' }, 'Everyone has paid. The bill is being processed; if it can\'t be completed everyone is refunded automatically.') : null,
      s.status === 'refunded' ? h('p', { style: 'color:#475569;margin-top:10px;' }, ({ cancelled: 'Cancelled by the organizer. All money was returned.', expired: 'Not everyone paid in time. All money was returned.', payment_failed: 'The provider could not complete the bill. All money was returned.' })[s.closed_reason] || 'All money was returned.') : null,
      err, h('div', { style: 'margin-top:12px;' }, actions),
      h('button', { type: 'button', class: 'btn-secondary w-full', style: 'margin-top:8px;', onclick: viewList }, 'All my splits'));

    if (s.status === 'paying' && pollsLeft > 0) {
      setTimeout(async () => {
        if (!els.content.isConnected || !els.modal.classList.contains('active')) return;
        try {
          const fresh = await authorizedRequest(ENDPOINTS.splits.split(s.reference));
          if (fresh.status !== 'paying') onChange();
          viewDetail(s.reference, fresh, pollsLeft - 1);
        } catch { /* try again next tick */ }
      }, POLL_MS);
    }
  }

  if (hooks.reference) viewDetail(hooks.reference);
  else viewList();
}
