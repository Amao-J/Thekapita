/* Logistics company dashboard: process orders, pick couriers, set fees by location, manage the API key.
   All data comes from /logistics/* (see Backend/src/logistics/api.py). Text goes in through h(), never innerHTML. */
import { ENDPOINTS as E } from '@thekapita/shared/endpoints';
import { authorizedRequest as api, isAuthenticated } from '../state/session.js';
import { $, h, moneyShort, toast, errorMessage } from '../ui/dom.js';

if (!isAuthenticated()) window.location.href = 'auth.html';

const STATUSES = [
  ['active', 'Open'], ['new', 'New'], ['processing', 'Courier assigned'], ['picked_up', 'Picked up'],
  ['in_transit', 'In transit'], ['out_for_delivery', 'Out for delivery'], ['delivered', 'Delivered'],
  ['failed', 'Failed'], ['', 'All'],
];
const NEXT = { new: null, processing: ['picked_up', 'Mark picked up'], picked_up: ['in_transit', 'Mark in transit'],
  in_transit: ['out_for_delivery', 'Out for delivery'], out_for_delivery: ['delivered', 'Mark delivered'] };
const SOURCE = { kapita_market: 'theKapita', api: 'API', manual: 'Dashboard' };
const PAGE = 25;

const S = { tab: 'orders', me: null, status: 'active', q: '', orders: { items: [], total: 0 }, offset: 0,
  selected: new Set(), pricing: null, service: 'standard', customers: null, keys: null, latestId: 0, open: null };

const post = (path, body, method = 'POST') => api(path, { method, body });
const when = (iso) => new Date(iso).toLocaleString('en-NG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const pill = (s, label) => h('span', { class: `lg-pill st-${s}` }, label);
const num = (v) => (v === '' || v === null || v === undefined ? null : Number(v));

async function guard(fn) {
  try { return await fn(); } catch (err) { toast(errorMessage(err), 'error'); return undefined; }
}

/* ---------- shell ---------- */
async function loadMe() {
  S.me = await api(E.logistics.me);
  $('lgCompany').textContent = S.me.company.name;
  $('lgSub').textContent = `${S.me.active} open · ${S.me.today} received today`;
  const b = $('lgNewBadge');
  b.hidden = !S.me.new_unseen;
  b.textContent = S.me.new_unseen;
  document.title = (S.me.new_unseen ? `(${S.me.new_unseen}) ` : '') + 'theKapita Logistics';
}

function setTab(tab) {
  S.tab = tab;
  document.querySelectorAll('#lgTabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  render();
}

async function render() {
  const main = $('lgMain');
  await guard(async () => {
    if (S.tab === 'orders') await renderOrders(main);
    else if (S.tab === 'pricing') await renderPricing(main);
    else if (S.tab === 'customers') await renderCustomers(main);
    else await renderDevelopers(main);
  });
}

/* ---------- orders ---------- */
async function fetchOrders() {
  const qs = new URLSearchParams({ limit: PAGE, offset: S.offset });
  if (S.status) qs.set('status', S.status);
  if (S.q) qs.set('q', S.q);
  S.orders = await api(`${E.logistics.orders}?${qs}`);
}

async function renderOrders(main) {
  await Promise.all([loadMe(), fetchOrders()]);
  const c = S.me.counts;
  const kpis = h('div', { class: 'lg-kpis' },
    ...[['New', c.new || 0], ['With couriers', (c.processing || 0) + (c.picked_up || 0) + (c.in_transit || 0) + (c.out_for_delivery || 0)],
      ['Delivered', c.delivered || 0], ['Needs a price', S.me.unpriced]].map(([l, v]) =>
      h('div', { class: 'lg-kpi' }, h('b', {}, String(v)), h('span', {}, l))));
  const chips = h('div', { class: 'lg-bar' },
    ...STATUSES.map(([v, l]) => h('button', { class: `lg-chip${S.status === v ? ' on' : ''}`, type: 'button',
      onclick: () => { S.status = v; S.offset = 0; S.selected.clear(); render(); } }, l)),
    h('span', { class: 'lg-grow' }),
    h('input', { class: 'lg-input', type: 'search', placeholder: 'Search name, phone, tracking…', value: S.q, 'aria-label': 'Search orders',
      onchange: (e) => { S.q = e.target.value.trim(); S.offset = 0; render(); } }));

  const active = S.me.couriers.filter((x) => x.is_active);
  const bulk = h('div', { class: 'lg-bulk', hidden: !S.selected.size },
    h('b', {}, `${S.selected.size} selected`), h('span', { class: 'lg-sub' }, 'Give to'),
    ...active.map((x) => h('button', { class: 'lg-btn lg-btn-sm', type: 'button', onclick: () => bulkAssign(x) }, `${x.name} at my rates`)));

  const rows = S.orders.items.map((o) => h('tr', { class: `row${o.is_new ? ' fresh' : ''}`, onclick: () => openOrder(o.reference) },
    h('td', { onclick: (e) => e.stopPropagation() },
      h('input', { type: 'checkbox', 'aria-label': `Select ${o.reference}`, checked: S.selected.has(o.reference) || null,
        disabled: o.status !== 'new' || null,
        onchange: (e) => { e.target.checked ? S.selected.add(o.reference) : S.selected.delete(o.reference); bulk.hidden = !S.selected.size; bulk.firstChild.textContent = `${S.selected.size} selected`; } })),
    h('td', {}, h('b', {}, o.reference), h('div', { class: 'lg-src' }, o.source_label)),
    h('td', {}, o.recipient_name, h('div', { class: 'lg-sub' }, [o.city, o.state].filter(Boolean).join(', ') || 'No location')),
    h('td', { class: 'lg-hide-sm' }, o.courier ? [o.courier, h('div', { class: 'lg-sub' }, o.tracking_number || 'no tracking yet')]
      : o.suggested_courier ? h('span', { class: 'lg-sub' }, `Suggest: ${o.suggested_courier}`) : h('span', { class: 'lg-sub' }, '—')),
    h('td', {}, o.fee !== null ? moneyShort(o.fee) : o.suggested_fee ? h('span', { class: 'lg-sub' }, `~${moneyShort(o.suggested_fee)}`) : h('span', { class: 'lg-sub' }, 'set fee')),
    h('td', {}, pill(o.status, o.status_label)),
    h('td', { class: 'lg-hide-sm lg-sub' }, when(o.created_at))));

  const table = S.orders.items.length
    ? h('div', { class: 'lg-scroll' }, h('table', { class: 'lg-table' },
      h('thead', {}, h('tr', {}, ...['', 'Order', 'Recipient', 'Courier', 'Fee', 'Status', 'Received'].map((t, i) => h('th', { class: i > 2 && (i === 3 || i === 6) ? 'lg-hide-sm' : '' }, t)))),
      h('tbody', {}, ...rows)))
    : h('div', { class: 'lg-empty' }, 'No orders here yet. New ones from theKapita, your API keys, or the “New order” button will appear automatically.');

  const end = Math.min(S.offset + PAGE, S.orders.total);
  const pager = S.orders.total > PAGE ? h('div', { class: 'lg-pager' },
    h('span', {}, `${S.offset + 1}–${end} of ${S.orders.total}`),
    h('span', {}, h('button', { class: 'lg-btn lg-btn-sm', disabled: S.offset === 0 || null, onclick: () => { S.offset -= PAGE; render(); } }, 'Previous'), ' ',
      h('button', { class: 'lg-btn lg-btn-sm', disabled: end >= S.orders.total || null, onclick: () => { S.offset += PAGE; render(); } }, 'Next'))) : null;

  main.replaceChildren(kpis, chips, h('div', { class: 'lg-card' }, bulk, table, pager));
}

async function bulkAssign(courier) {
  const r = await guard(() => post(E.logistics.bulkAssign, { references: [...S.selected], courier_id: courier.id }));
  if (!r) return;
  S.selected.clear();
  toast(r.failed.length ? `${r.assigned.length} assigned. ${r.failed.length} need a price: ${r.failed[0].reason}` : `${r.assigned.length} orders given to ${courier.name}`,
    r.failed.length ? 'error' : 'success');
  render();
}

/* ---------- order drawer ---------- */
function closeDrawer() { $('lgDrawerWrap').hidden = true; S.open = null; }

async function openOrder(ref) {
  const o = await guard(() => api(E.logistics.order(ref)));
  if (o) showOrder(o);
}

async function showOrder(o) {
  S.open = o.reference;
  $('lgDrawerWrap').hidden = false;
  const drawer = $('lgDrawer');
  const done = ['delivered', 'cancelled', 'returned'].includes(o.status);
  const quote = await guard(() => post(E.logistics.quote, { state: o.state, city: o.city, weight_kg: o.weight_kg, service: o.service }));
  const options = quote ? quote.options : [];
  let pick = o.courier_id || (options[0] && options[0].courier_id) || null;
  const fee = h('input', { class: 'lg-input', type: 'number', min: 0, step: 50, id: 'lgFee', value: o.fee ?? (options.find((x) => x.courier_id === pick)?.fee ?? '') });
  const track = h('input', { class: 'lg-input', id: 'lgTrack', value: o.tracking_number, placeholder: 'From the courier, e.g. GIG123456' });
  const err = h('div', { class: 'lg-err' });
  const optBtns = {};
  const choose = (id, price) => {
    pick = id;
    Object.entries(optBtns).forEach(([k, b]) => b.classList.toggle('on', Number(k) === id));
    if (price !== undefined && !o.fee_is_manual) fee.value = price;
  };
  const couriers = S.me.couriers.filter((x) => x.is_active);
  const optList = couriers.map((x) => {
    const q = options.find((p) => p.courier_id === x.id);
    const b = h('button', { type: 'button', class: `lg-opt${x.id === pick ? ' on' : ''}`, onclick: () => choose(x.id, q ? q.fee : '') },
      h('span', {}, x.name, h('small', {}, q ? `Your rate for ${quote.zone}` : 'No rate set — type a fee')), h('b', {}, q ? moneyShort(q.fee) : '—'));
    optBtns[x.id] = b;
    return b;
  });

  const next = NEXT[o.status];
  const actions = done ? [] : [
    next && h('button', { class: 'lg-btn lg-btn-primary', type: 'button', onclick: () => setStatus(o, next[0]) }, next[1]),
    o.courier_id && h('button', { class: 'lg-btn', type: 'button', onclick: () => setStatus(o, 'failed') }, 'Delivery failed'),
    o.courier_id && h('button', { class: 'lg-btn', type: 'button', onclick: () => setStatus(o, 'returned') }, 'Returned'),
    h('button', { class: 'lg-btn lg-btn-danger', type: 'button', onclick: () => confirm('Cancel this order?') && setStatus(o, 'cancelled') }, 'Cancel order'),
  ];

  drawer.replaceChildren(...[
    h('div', { class: 'lg-row', style: 'align-items:center' }, h('h2', {}, o.reference), pill(o.status, o.status_label),
      h('button', { class: 'lg-btn lg-btn-sm', type: 'button', style: 'flex:0', onclick: closeDrawer, 'aria-label': 'Close' }, '✕')),
    h('p', { class: 'lg-sub' }, `${o.source_label}${o.external_ref ? ` · their ref ${o.external_ref}` : ''} · ${when(o.created_at)}`),
    h('h3', {}, 'Deliver to'),
    h('dl', { class: 'lg-kv' },
      h('dt', {}, 'Recipient'), h('dd', {}, o.recipient_name), h('dt', {}, 'Phone'), h('dd', {}, h('a', { href: `tel:${o.recipient_phone}` }, o.recipient_phone)),
      h('dt', {}, 'Address'), h('dd', {}, [o.address, o.city, o.state].filter(Boolean).join(', ')),
      o.pickup_address && [h('dt', {}, 'Pick up from'), h('dd', {}, o.pickup_address)],
      h('dt', {}, 'Parcel'), h('dd', {}, `${o.weight_kg} kg · ${o.service}${o.description ? ` · ${o.description}` : ''}`),
      h('dt', {}, 'Zone'), h('dd', {}, o.zone || 'No matching zone — add one in Delivery fees')),
    !done && [
      h('h3', {}, o.courier_id ? 'Courier & fee' : 'Pick a courier'),
      h('div', { class: 'lg-opts' }, ...optList),
      h('div', { class: 'lg-row', style: 'margin-top:12px' },
        h('div', { class: 'lg-field' }, h('label', { for: 'lgFee' }, 'Fee charged (₦)'), fee),
        h('div', { class: 'lg-field' }, h('label', { for: 'lgTrack' }, 'Tracking number'), track)),
      err,
      h('button', { class: 'lg-btn lg-btn-primary', type: 'button', style: 'width:100%', onclick: async () => {
        err.textContent = '';
        if (!pick) { err.textContent = 'Choose a courier.'; return; }
        try {
          const fresh = await post(E.logistics.assign(o.reference), { courier_id: pick, tracking_number: track.value.trim(), fee: num(fee.value) });
          toast(`Assigned to ${fresh.courier}`, 'success');
          showOrder(fresh); loadMe(); if (S.tab === 'orders') render();
        } catch (e) { err.textContent = errorMessage(e); }
      } }, o.courier_id ? 'Update courier & fee' : 'Assign courier')],
    o.courier_id && o.tracking_number && !done && h('div', { style: 'margin-top:10px' },
      o.live_tracking ? h('button', { class: 'lg-btn lg-btn-sm', type: 'button', onclick: () => refreshOrder(o) }, 'Check with courier now')
        : h('span', { class: 'lg-sub' }, 'Live tracking is off for this courier. Set it up under Delivery fees › Couriers.'),
      o.last_tracked_at && h('div', { class: 'lg-sub', style: 'margin-top:4px' }, `Checked ${when(o.last_tracked_at)}${o.tracking_note ? `: ${o.tracking_note}` : ''}`)),
    o.tracking_url && h('p', { style: 'margin-top:10px' }, h('a', { href: o.tracking_url, target: '_blank', rel: 'noopener noreferrer' }, `Track on ${o.courier} ↗`)),
    actions.length && [h('h3', {}, 'Progress'), h('div', { class: 'lg-row' }, ...actions.filter(Boolean))],
    h('h3', {}, 'History'),
    h('ul', { class: 'lg-tl' }, ...[...o.events].reverse().map((e) => h('li', {}, h('b', {}, e.note || e.status), h('div', { class: 'lg-sub' }, `${when(e.at)}${e.actor ? ` · ${e.actor}` : ''}`))))].flat().filter(Boolean));
  $('lgScrim').onclick = closeDrawer;
  loadMe();
}

async function refreshOrder(o) {
  const r = await guard(() => post(E.logistics.refreshOrder(o.reference), {}));
  if (!r) return;
  toast(r.refresh_problem ? `Couldn't check: ${r.refresh_problem}` : 'Updated from the courier', r.refresh_problem ? 'error' : 'success');
  showOrder(r); if (S.tab === 'orders') render();
}

async function setStatus(o, status) {
  const fresh = await guard(() => post(E.logistics.status(o.reference), { status }));
  if (fresh) { showOrder(fresh); if (S.tab === 'orders') render(); }
}

/* ---------- new manual order ---------- */
function newOrderForm() {
  $('lgDrawerWrap').hidden = false;
  const f = {};
  const field = (key, label, attrs = {}) => {
    f[key] = h('input', { class: 'lg-input', id: `no_${key}`, ...attrs });
    return h('div', { class: 'lg-field' }, h('label', { for: `no_${key}` }, label), f[key]);
  };
  const err = h('div', { class: 'lg-err' });
  const preview = h('p', { class: 'lg-sub' });
  const refreshPreview = async () => {
    if (!f.state.value && !f.city.value) { preview.textContent = ''; return; }
    const q = await guard(() => post(E.logistics.quote, { state: f.state.value, city: f.city.value, weight_kg: f.weight_kg.value || 1, service: f.service.value }));
    preview.textContent = !q ? '' : q.options.length ? `Zone ${q.zone}: ${q.options.map((o) => `${o.courier} ${moneyShort(o.fee)}`).join(' · ')}` : 'No rate for this location yet.';
  };
  f.service = h('select', { class: 'lg-select', id: 'no_service' }, h('option', { value: 'standard' }, 'Standard'), h('option', { value: 'express' }, 'Express'));
  $('lgDrawer').replaceChildren(
    h('div', { class: 'lg-row', style: 'align-items:center' }, h('h2', {}, 'New order'),
      h('button', { class: 'lg-btn lg-btn-sm', type: 'button', style: 'flex:0', onclick: closeDrawer }, '✕')),
    h('h3', {}, 'Recipient'),
    field('recipient_name', 'Name'), field('recipient_phone', 'Phone', { type: 'tel' }), field('address', 'Street address'),
    h('div', { class: 'lg-row' }, field('city', 'City / area', { onchange: refreshPreview }), field('state', 'State', { onchange: refreshPreview })),
    h('h3', {}, 'Parcel'),
    field('description', 'What is it?'), field('pickup_address', 'Pick up from (optional)'),
    h('div', { class: 'lg-row' }, field('weight_kg', 'Weight (kg)', { type: 'number', min: 0.1, step: 0.1, value: 1, onchange: refreshPreview }),
      h('div', { class: 'lg-field' }, h('label', { for: 'no_service' }, 'Service'), f.service)),
    preview, err,
    h('button', { class: 'lg-btn lg-btn-primary', type: 'button', style: 'width:100%', onclick: async () => {
      err.textContent = '';
      const body = { service: f.service.value, weight_kg: f.weight_kg.value || 1 };
      for (const k of ['recipient_name', 'recipient_phone', 'address', 'city', 'state', 'description', 'pickup_address']) body[k] = f[k].value.trim();
      if (!body.recipient_name || !body.recipient_phone || !body.address) { err.textContent = 'Name, phone and address are required.'; return; }
      try { const o = await post(E.logistics.orders, body); toast('Order created', 'success'); await loadMe(); render(); showOrder(o); }
      catch (e) { err.textContent = errorMessage(e); }
    } }, 'Create order'));
  $('lgScrim').onclick = closeDrawer;
  f.recipient_name.focus();
}

/* ---------- delivery fees ---------- */
async function renderPricing(main) {
  S.pricing = await api(E.logistics.pricing);
  const { zones, rates, couriers } = S.pricing;
  const active = couriers.filter((c) => c.is_active);
  const cell = (z, c) => rates.find((r) => r.zone_id === z.id && r.courier_id === c.id && r.service === S.service);
  const grid = {};

  const head = h('tr', {}, h('th', {}, 'Where it’s going'), ...active.map((c) => h('th', {}, c.name)));
  const body = zones.map((z) => h('tr', {},
    h('td', {}, h('div', { class: 'lg-zone-name' }, z.name), h('div', { class: 'lg-zone-locs' }, z.locations.join(', ')),
      h('div', {}, h('button', { class: 'lg-btn lg-btn-sm', type: 'button', onclick: () => zoneForm(z) }, 'Edit'))),
    ...active.map((c) => {
      const r = cell(z, c);
      const base = h('input', { type: 'number', min: 0, step: 50, 'aria-label': `${z.name} ${c.name} fee`, value: r ? Number(r.base_fee) : '', placeholder: '₦' });
      const extra = h('input', { type: 'number', min: 0, step: 50, 'aria-label': `${z.name} ${c.name} per extra kg`, value: r && Number(r.extra_kg_fee) ? Number(r.extra_kg_fee) : '', placeholder: '₦' });
      grid[`${z.id}:${c.id}`] = { z, c, base, extra, r };
      return h('td', {}, base, h('small', {}, 'first kg'), h('div', { style: 'margin-top:6px' }, extra), h('small', {}, 'each extra kg'));
    })));

  const save = async () => {
    const out = [];
    for (const { z, c, base, extra, r } of Object.values(grid)) {
      if (base.value === '') continue;
      out.push({ zone_id: z.id, courier_id: c.id, service: S.service, base_fee: String(base.value),
        included_kg: r ? r.included_kg : '1', extra_kg_fee: String(extra.value || 0) });
    }
    if (!out.length) { toast('Enter at least one fee first.', 'error'); return; }
    const res = await guard(() => post(E.logistics.rates, { rates: out }, 'PUT'));
    if (res) { toast('Fees saved. Waiting orders were re-priced.', 'success'); render(); }
  };
  const copyFirst = () => {
    const first = active[0];
    for (const z of zones) {
      const src = grid[`${z.id}:${first.id}`];
      for (const c of active.slice(1)) { const t = grid[`${z.id}:${c.id}`]; if (t.base.value === '') { t.base.value = src.base.value; t.extra.value = src.extra.value; } }
    }
    toast(`Empty cells filled with ${first.name}’s prices. Adjust, then save.`);
  };

  main.replaceChildren(
    h('div', { class: 'lg-card' },
      h('h2', {}, 'Delivery fees by location'),
      h('p', { class: 'lg-help' }, 'What you charge the customer, per courier. When an order arrives we match its city/state to a zone and suggest the cheapest courier. You can always override the fee on an order.'),
      h('div', { class: 'lg-bar lg-pad' },
        ...['standard', 'express'].map((s) => h('button', { class: `lg-chip${S.service === s ? ' on' : ''}`, type: 'button', onclick: () => { S.service = s; render(); } }, s === 'standard' ? 'Standard' : 'Express')),
        h('span', { class: 'lg-grow' }),
        active.length > 1 && h('button', { class: 'lg-btn lg-btn-sm', type: 'button', onclick: copyFirst }, `Fill empty cells like ${active[0].name}`),
        h('button', { class: 'lg-btn lg-btn-sm', type: 'button', onclick: () => zoneForm() }, '+ Add zone'),
        h('button', { class: 'lg-btn lg-btn-primary lg-btn-sm', type: 'button', onclick: save }, 'Save fees')),
      zones.length ? h('div', { class: 'lg-scroll' }, h('table', { class: 'lg-table lg-grid' }, h('thead', {}, head), h('tbody', {}, ...body)))
        : h('div', { class: 'lg-empty' }, 'Add your first zone, e.g. “Lagos” with the state lagos, then set a price per courier.')),
    h('div', { class: 'lg-card' },
      h('h2', {}, 'Couriers'),
      h('p', { class: 'lg-help' }, 'The carriers you hand parcels to. Paste the tracking link pattern so you can open any parcel on the carrier’s site.'),
      h('div', { class: 'lg-pad' }, ...couriers.map((c) => h('div', { class: 'lg-switch' },
        h('input', { type: 'checkbox', checked: c.is_active || null, 'aria-label': `${c.name} active`,
          onchange: async (e) => { await guard(() => post(`${E.logistics.couriers}/${c.id}`, { name: c.name, code: c.code, tracking_url: c.tracking_url, is_active: e.target.checked }, 'PATCH')); render(); } }),
        h('div', { class: 'lg-grow' }, h('b', {}, c.name), h('div', { class: 'lg-sub' }, c.live_tracking ? 'Live tracking on' : 'Live tracking off. Add the courier’s API key to track automatically')),
        h('button', { class: 'lg-btn lg-btn-sm', type: 'button', onclick: () => courierForm(c) }, 'Set up'),
        h('button', { class: 'lg-btn lg-btn-sm lg-btn-danger', type: 'button', onclick: async () => {
          if (!confirm(`Remove ${c.name} and the prices you set for it?`)) return;
          if (await guard(() => api(E.logistics.courier(c.id), { method: 'DELETE' }))) { toast(`${c.name} removed`, 'success'); render(); }
        } }, 'Remove')))),
      h('div', { class: 'lg-pad' }, h('button', { class: 'lg-btn lg-btn-sm', type: 'button', onclick: () => courierForm() }, '+ Add another courier'))));
}

function zoneForm(z) {
  $('lgDrawerWrap').hidden = false;
  const name = h('input', { class: 'lg-input', id: 'zn', value: z ? z.name : '', placeholder: 'e.g. South West' });
  const locs = h('textarea', { class: 'lg-input', id: 'zl', rows: 4, placeholder: 'ogun, oyo, osun' }, z ? z.locations.join(', ') : '');
  const err = h('div', { class: 'lg-err' });
  $('lgDrawer').replaceChildren(
    h('div', { class: 'lg-row', style: 'align-items:center' }, h('h2', {}, z ? 'Edit zone' : 'New zone'), h('button', { class: 'lg-btn lg-btn-sm', type: 'button', style: 'flex:0', onclick: closeDrawer }, '✕')),
    h('p', { class: 'lg-sub', style: 'margin:8px 0 16px' }, 'List the states and/or cities this zone covers, separated by commas. A city match wins over a state match. Use * for “everywhere else”.'),
    h('div', { class: 'lg-field' }, h('label', { for: 'zn' }, 'Zone name'), name),
    h('div', { class: 'lg-field' }, h('label', { for: 'zl' }, 'States / cities'), locs), err,
    h('div', { class: 'lg-row' },
      h('button', { class: 'lg-btn lg-btn-primary', type: 'button', onclick: async () => {
        const locations = locs.value.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
        try { await (z ? post(`${E.logistics.zones}/${z.id}`, { name: name.value.trim(), locations }, 'PUT') : post(E.logistics.zones, { name: name.value.trim(), locations })); closeDrawer(); render(); }
        catch (e) { err.textContent = errorMessage(e); }
      } }, 'Save zone'),
      z && h('button', { class: 'lg-btn lg-btn-danger', type: 'button', onclick: async () => {
        if (!confirm(`Delete ${z.name} and its prices?`)) return;
        await guard(() => api(`${E.logistics.zones}/${z.id}`, { method: 'DELETE' })); closeDrawer(); render();
      } }, 'Delete')));
  $('lgScrim').onclick = closeDrawer;
}

function courierForm(c) {
  $('lgDrawerWrap').hidden = false;
  const name = h('input', { class: 'lg-input', id: 'cn', placeholder: 'e.g. Kwik', value: c ? c.name : '' });
  const url = h('input', { class: 'lg-input', id: 'cu', placeholder: 'https://example.com/track/{tracking}', value: c ? c.tracking_url : '' });
  const apiUrl = h('input', { class: 'lg-input', id: 'ca', placeholder: c && c.code === 'dhl' ? 'Built in for DHL: leave empty' : 'https://api.courier.com/track/{tracking}', value: c ? c.api_url : '' });
  const apiKey = h('input', { class: 'lg-input', id: 'ck', type: 'password', autocomplete: 'off', placeholder: c && c.has_api_key ? 'Saved. Type a new key to replace it' : 'Key the courier gave you' });
  const header = h('input', { class: 'lg-input', id: 'ch', placeholder: c && c.code === 'dhl' ? 'DHL-API-Key (default)' : 'Authorization (default)', value: c ? c.api_key_header : '' });
  const err = h('div', { class: 'lg-err' });
  $('lgDrawer').replaceChildren(
    h('div', { class: 'lg-row', style: 'align-items:center' }, h('h2', {}, c ? c.name : 'Add courier'), h('button', { class: 'lg-btn lg-btn-sm', type: 'button', style: 'flex:0', onclick: closeDrawer }, '✕')),
    h('div', { class: 'lg-field', style: 'margin-top:16px' }, h('label', { for: 'cn' }, 'Name'), name),
    h('div', { class: 'lg-field' }, h('label', { for: 'cu' }, 'Tracking link for your team (optional)'), url),
    h('h3', {}, 'Live tracking'),
    h('p', { class: 'lg-sub' }, 'Give us the courier’s tracking API key and we fetch each parcel’s progress from the courier by its tracking number, update the status and keep the history for you. DHL needs only the key. For another courier, also paste the tracking API address from their developer page, with {tracking} where the number goes.'),
    h('div', { class: 'lg-field' }, h('label', { for: 'ca' }, 'Courier tracking API address'), apiUrl),
    h('div', { class: 'lg-field' }, h('label', { for: 'ck' }, 'API key'), apiKey),
    h('div', { class: 'lg-field' }, h('label', { for: 'ch' }, 'Header name for the key (optional)'), header), err,
    h('div', { class: 'lg-row' }, h('button', { class: 'lg-btn lg-btn-primary', type: 'button', onclick: async () => {
      err.textContent = '';
      const body = { name: name.value.trim(), tracking_url: url.value.trim(), api_url: apiUrl.value.trim(), api_key_header: header.value.trim() };
      if (apiKey.value.trim()) body.api_key = apiKey.value.trim();
      try { await (c ? post(E.logistics.courier(c.id), body, 'PATCH') : post(E.logistics.couriers, body)); closeDrawer(); await loadMe(); render(); }
      catch (e) { err.textContent = errorMessage(e); }
    } }, c ? 'Save courier' : 'Add courier'),
    c && c.has_api_key && h('button', { class: 'lg-btn lg-btn-danger', type: 'button', onclick: async () => {
      if (!confirm('Remove the saved API key? Live tracking stops for this courier.')) return;
      if (await guard(() => post(E.logistics.courier(c.id), { api_key: '' }, 'PATCH'))) { closeDrawer(); render(); }
    } }, 'Remove key')));
  $('lgScrim').onclick = closeDrawer;
}

/* ---------- customers ---------- */
async function renderCustomers(main) {
  const data = await api(E.logistics.customers);
  main.replaceChildren(h('div', { class: 'lg-card' }, h('h2', {}, 'Customers'),
    h('p', { class: 'lg-help' }, 'Everyone you have delivered to, built automatically from orders. Search an order by phone to see their history.'),
    data.items.length ? h('div', { class: 'lg-scroll' }, h('table', { class: 'lg-table' },
      h('thead', {}, h('tr', {}, ...['Name', 'Phone', 'Orders', 'Delivered value', 'Customer since'].map((t) => h('th', {}, t)))),
      h('tbody', {}, ...data.items.map((c) => h('tr', { class: 'row', onclick: () => { S.q = c.phone; S.status = ''; S.offset = 0; setTab('orders'); } },
        h('td', {}, h('b', {}, c.name)), h('td', {}, c.phone), h('td', {}, String(c.orders)), h('td', {}, moneyShort(c.spent)), h('td', { class: 'lg-sub' }, when(c.since)))))))
      : h('div', { class: 'lg-empty' }, 'No customers yet.')));
}

/* ---------- API & alerts ---------- */
async function renderDevelopers(main) {
  await loadMe();
  S.keys = await api(E.logistics.keys);
  const c = S.me.company;
  const apiBase = (import.meta.env.VITE_API_BASE_URL || `${location.origin}/api`);
  const secretBox = h('div', { id: 'lgSecret' });
  const label = h('input', { class: 'lg-input lg-grow', placeholder: 'Who is this key for? e.g. Jumia store', 'aria-label': 'Key label' });
  const hook = h('input', { class: 'lg-input lg-grow', type: 'url', value: c.webhook_url, placeholder: 'https://yourapp.com/hooks/kapita', 'aria-label': 'Webhook URL' });

  const toggle = (key, title, help) => h('label', { class: 'lg-switch' },
    h('input', { type: 'checkbox', checked: c[key] || null, onchange: async (e) => { await guard(() => post(E.logistics.company, { [key]: e.target.checked }, 'PATCH')); } }),
    h('span', {}, h('b', {}, title), h('div', { class: 'lg-sub' }, help)));

  main.replaceChildren(
    h('div', { class: 'lg-card' }, h('h2', {}, 'API keys'),
      h('p', { class: 'lg-help' }, 'Give a key to any store or service that should send you deliveries. Orders they push appear here instantly and you are alerted.'),
      secretBox,
      h('div', { class: 'lg-bar lg-pad' }, label,
        h('button', { class: 'lg-btn lg-btn-primary', type: 'button', disabled: !c.is_owner || null, title: c.is_owner ? '' : 'Only the account owner can create keys', onclick: async () => {
          if (!label.value.trim()) { toast('Name the key first.', 'error'); return; }
          const k = await guard(() => post(E.logistics.keys, { label: label.value.trim() }));
          if (!k) return;
          secretBox.replaceChildren(h('div', { class: 'lg-secret' }, h('b', {}, 'Copy this key now — it won’t be shown again.'), h('code', {}, k.key),
            h('button', { class: 'lg-btn lg-btn-sm', type: 'button', onclick: () => navigator.clipboard?.writeText(k.key).then(() => toast('Copied', 'success')) }, 'Copy')));
          label.value = '';
        } }, 'Create key')),
      S.keys.keys.length ? h('div', { class: 'lg-scroll' }, h('table', { class: 'lg-table' },
        h('thead', {}, h('tr', {}, ...['For', 'Key', 'Last used', ''].map((t) => h('th', {}, t)))),
        h('tbody', {}, ...S.keys.keys.map((k) => h('tr', {},
          h('td', {}, h('b', {}, k.label), k.revoked && h('span', { class: 'lg-pill st-cancelled', style: 'margin-left:6px' }, 'revoked')),
          h('td', {}, h('code', {}, `${k.prefix}…`)), h('td', { class: 'lg-sub' }, k.last_used_at ? when(k.last_used_at) : 'never'),
          h('td', {}, !k.revoked && c.is_owner && h('button', { class: 'lg-btn lg-btn-sm lg-btn-danger', type: 'button', onclick: async () => {
            if (confirm(`Revoke the key for ${k.label}? Anything using it stops working.`)) { await guard(() => api(`${E.logistics.keys}/${k.id}`, { method: 'DELETE' })); render(); }
          } }, 'Revoke'))))))) : h('div', { class: 'lg-empty' }, 'No keys yet.')),
    h('div', { class: 'lg-card' }, h('h2', {}, 'Send us an order'),
      h('p', { class: 'lg-help' }, 'Repeat calls with the same external_ref never create duplicates. Track with GET /logistics/v1/orders/{reference or external_ref}.'),
      h('div', { class: 'lg-pad' }, h('div', { class: 'lg-code' },
`curl -X POST ${apiBase}/logistics/v1/orders \\
  -H "X-API-Key: kapl_your_key" -H "Content-Type: application/json" \\
  -d '{"external_ref":"ORDER-1001","recipient_name":"Ada Obi",
       "recipient_phone":"08012345678","address":"12 Allen Ave",
       "city":"Ikeja","state":"Lagos","weight_kg":2,
       "callback_url":"https://yourapp.com/hooks/delivery"}'`))),
    h('div', { class: 'lg-card' }, h('h2', {}, 'Alerts'),
      h('p', { class: 'lg-help' }, 'Everyone on your team gets an in-app and push alert for each new order.'),
      h('div', { class: 'lg-pad' },
        toggle('notify_email', 'Email me new orders', 'Sent to every team member’s theKapita email.'),
        toggle('auto_assign_cheapest', 'Auto-assign the cheapest courier', 'Orders with a known rate go straight to the cheapest active courier. You can still change them.'),
        h('div', { class: 'lg-field', style: 'margin-top:8px' }, h('label', {}, 'Webhook — we POST each new order to your system'),
          h('div', { class: 'lg-bar' }, hook, h('button', { class: 'lg-btn', type: 'button', onclick: async () => {
            if (await guard(() => post(E.logistics.company, { webhook_url: hook.value.trim() }, 'PATCH'))) toast('Webhook saved', 'success');
          } }, 'Save')),
          h('div', { class: 'lg-sub' }, 'Signed with HMAC-SHA256 in the X-Kapita-Signature header. Your signing secret: ', h('code', {}, c.webhook_secret))))),
    S.keys.webhooks.length ? h('div', { class: 'lg-card' }, h('h2', {}, 'Recent webhook deliveries'), h('div', { class: 'lg-scroll', style: 'margin-top:8px' }, h('table', { class: 'lg-table' },
      h('tbody', {}, ...S.keys.webhooks.map((w) => h('tr', {}, h('td', { class: 'lg-sub' }, when(w.at)), h('td', {}, w.event), h('td', {}, w.reference || ''),
        h('td', {}, w.status_code ? String(w.status_code) : w.error || 'failed'))))))) : null);
}

/* ---------- live new-order alerts ---------- */
async function poll() {
  try {
    const r = await api(`${E.logistics.poll}?after=${S.latestId}`);
    if (S.latestId && r.new.length) {
      const n = r.new[0];
      toast(r.new.length === 1 ? `New order from ${n.source_label}: ${n.recipient_name}${n.city ? `, ${n.city}` : ''}` : `${r.new.length} new orders`, 'success');
      if (S.tab === 'orders' && !S.open) render(); else loadMe();
    }
    S.latestId = r.latest_id;
  } catch { /* offline or signed out: try again next tick */ }
}

$('lgTabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-tab]'); if (b) setTab(b.dataset.tab); });
$('lgNewOrder').addEventListener('click', newOrderForm);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('lgDrawerWrap').hidden) closeDrawer(); });

(async () => {
  try {
    await loadMe();
  } catch (err) {
    $('lgSub').textContent = '';
    $('lgMain').replaceChildren(h('div', { class: 'lg-card' }, h('div', { class: 'lg-empty' },
      err.status === 403 ? 'Your account isn’t linked to a logistics company yet. Ask theKapita to onboard you.' : errorMessage(err))));
    return;
  }
  await poll();
  render();
  setInterval(poll, 15000);
})();
