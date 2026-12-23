/* ==========================================================================
   FOOD VENDOR DASHBOARD
   - signed out            -> auth.html?next=food-vendor-dashboard.html
   - signed in, no store   -> food.html (API answers 403 on /food/vendor/me)
   - vendor                -> live orders, menu, store profile, wallet from /api/food/vendor/*
   Money: customers pay into escrow; the restaurant's wallet is credited only when the
   customer confirms delivery, so "Balance" here is released money, not pending orders.
   ========================================================================== */
import { authorizedRequest, isAuthenticated } from '../state/session.js';
import { ApiError } from '../api/client.js';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { $, closeModal, errorMessage, h, money, moneyShort, openModal, setText, toast } from '../ui/dom.js';
import { uploadPhoto } from '../ui/image.js';
import { pickLocation } from '../ui/picker.js';

const POLL_MS = 15000;
const CATEGORY_SLUG = {
  'Authentic Local Buka': 'buka',
  'Fine Dining Restaurant': 'fine',
  'Grills & Suya Spot': 'grill',
  'Bakery & Pastries': 'bakery',
};

const state = { store: null, orders: [], menu: [], promos: [], busy: false, seen: null, editing: null };
const DAYS = [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']];

/* ---------- boot ---------- */

async function boot() {
  if (!isAuthenticated()) {
    window.location.replace('auth.html?next=food-vendor-dashboard.html');
    return;
  }
  try {
    state.store = await authorizedRequest(ENDPOINTS.food.vendor.me);
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) {
      window.location.replace('food.html'); // no restaurant yet: the vendor sign-up form lives there
      return;
    }
    toast(errorMessage(err), 'error');
    return;
  }
  renderStore();
  await Promise.all([refreshOrders(), refreshMenu(), refreshSummary(), refreshPromos()]);
  setInterval(() => {
    if (document.visibilityState === 'visible') { refreshOrders(); refreshSummary(); }
  }, POLL_MS);
}

function renderStore() {
  const s = state.store;
  setText('sidebarStoreName', s.name);
  if (s.image_url) $('sidebarStoreAvatar').src = s.image_url;
  $('storeStatusCheckbox').checked = s.is_open;
  paintStatusText(s.is_open);
  $('storeNameInput').value = s.name;
  $('storeAddressInput').value = s.address;
  $('storePhoneInput').value = s.phone;
  $('storeHoursInput').value = s.hours || '';
  $('storePreorders').checked = !!s.accepts_preorders;
  $('storeMinOrder').value = s.min_order || '';
  $('storeFreeOver').value = s.free_delivery_over || '';
  $('storeDeliveryFee').value = s.delivery_fee ?? '';
  $('storeEtaMin').value = s.eta_min || '';
  $('storeEtaMax').value = s.eta_max || '';
  paintHoursEditor();
  paintStorePhoto();
  paintStorePin();
  setText('storeCategoryText', s.category_label);
  $('storeCategoryHidden').value = s.category_label;
  if (!s.is_active) toast('Your store is awaiting approval and is not visible to customers yet.');
}

function paintStatusText(open) {
  const text = $('statusText');
  text.textContent = open ? 'Accepting Orders' : 'Store Offline';
  text.style.color = open ? 'var(--emerald-dark)' : 'var(--danger)';
}

/* ---------- summary / wallet ---------- */

async function refreshSummary() {
  try {
    const s = await authorizedRequest(ENDPOINTS.food.vendor.summary);
    setText('mSales', moneyShort(s.sales_today));
    setText('mActive', String(s.active_orders));
    setText('mDone', String(s.completed_today));
    setText('walletBalance', money(s.balance));
    setText('withdrawAvailable', money(s.balance));
    $('withdrawAmount').max = String(Math.floor(s.balance));
  } catch { /* keep placeholders */ }
}

/* ---------- orders (kanban) ---------- */

async function refreshOrders() {
  try {
    state.orders = await authorizedRequest(ENDPOINTS.food.vendor.orders);
    alertNewOrders();
    renderKanbanBoard();
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) window.location.replace('food.html');
  }
}

/* A short beep and a toast when an order we have not seen before arrives (the board polls every 15 s). */
function alertNewOrders() {
  const incoming = state.orders.filter((o) => o.status === 'incoming').map((o) => o.reference);
  if (state.seen) {
    const fresh = incoming.filter((r) => !state.seen.has(r));
    if (fresh.length) {
      toast(fresh.length === 1 ? `New order #${fresh[0]}` : `${fresh.length} new orders`, 'success');
      beep();
      announce('A new order has arrived.');
    }
  }
  state.seen = new Set([...(state.seen || []), ...incoming]);
}

function beep() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    osc.frequency.value = 880;
    osc.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.25);
  } catch { /* browsers may block sound until the page has been tapped */ }
}

function whenText(iso) {
  return new Date(iso).toLocaleString('en-NG', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function orderCard(o, actions, note) {
  return h('div', { class: 'order-card', id: `order-${o.reference}` },
    h('div', { class: 'order-header' },
      h('span', { class: 'order-id' }, `#${o.reference}`),
      h('span', { class: 'order-time' }, new Date(o.created_at).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' })),
    ),
    h('div', { class: 'order-items' },
      o.scheduled_for ? h('div', { class: 'preorder-flag' }, `PRE-ORDER for ${whenText(o.scheduled_for)}`) : null,
      o.items.map((i) => h('div', {}, `${i.qty}\u00D7 ${i.name}`,
        (i.options || []).length ? h('div', { class: 'order-opts' }, i.options.join(' \u2022 ')) : null)),
      o.discount > 0 ? h('div', { style: 'margin-top:6px;font-size:11px;' }, `Promo ${o.promo_code}: -${money(o.discount)}`) : null,
      o.note ? h('div', { style: 'margin-top:6px;font-style:italic;' }, `Note: ${o.note}`) : null,
      h('div', { style: 'margin-top:6px;font-size:11px;' }, `${o.customer_name} \u2022 ${o.delivery_address || 'No address given'}`),
      note,
    ),
    h('div', { class: 'order-actions' }, actions),
  );
}

function renderKanbanBoard() {
  renderNewOrders();
  const by = (status) => state.orders.filter((o) => o.status === status);
  const incoming = by('incoming');
  const preparing = by('preparing');
  const dispatch = state.orders.filter((o) => o.status === 'dispatch' || o.status === 'handed_over');
  const btn = (cls, label, onclick, extra = {}) => h('button', { type: 'button', class: `btn-action ${cls}`, onclick, ...extra }, label);

  $('ordersKanbanContainer').replaceChildren(
    h('div', { class: 'kanban-col' },
      h('h3', {}, 'Incoming New ', h('span', { class: 'col-count' }, incoming.length)),
      incoming.map((o) => orderCard(o, [
        btn('btn-reject', 'Decline', () => setOrderStatus(o, 'declined')),
        btn('btn-accept', 'Accept Order', () => setOrderStatus(o, 'preparing')),
      ], h('span', { style: 'display:block;margin-top:8px;color:var(--emerald-dark);' }, `Total: ${money(o.total)} (Paid to Escrow)`)))),
    h('div', { class: 'kanban-col' },
      h('h3', {}, 'Preparing ', h('span', { class: 'col-count' }, preparing.length)),
      preparing.map((o) => orderCard(o, [btn('btn-ready', 'Ready for Dispatch', () => setOrderStatus(o, 'dispatch'))]))),
    h('div', { class: 'kanban-col' },
      h('h3', {}, 'Awaiting Dispatch ', h('span', { class: 'col-count' }, dispatch.length)),
      dispatch.map((o) => o.status === 'dispatch'
        ? orderCard(o, [btn('btn-reject', 'Mark Handed Over', () => setOrderStatus(o, 'handed_over'), { style: 'width:100%;' })])
        : orderCard(o, [], h('span', { style: 'display:block;margin-top:8px;color:var(--warning);' }, 'Handed over \u2014 waiting for the customer to confirm. You are paid when they do.')))),
  );
}

/* The orders badge and the Overview's recent activity, both from the live order list. */
function renderNewOrders() {
  const fresh = state.orders.filter((o) => o.status === 'incoming');
  const badge = $('ordersBadge');
  if (badge) {
    badge.hidden = !fresh.length;
    badge.textContent = String(fresh.length);
    badge.setAttribute('aria-label', `${fresh.length} pending orders`);
  }
  $('recentActivity')?.replaceChildren(...(fresh.length
    ? fresh.slice(0, 3).map((o) => h('div', { class: 'menu-item-row' },
      h('div', { class: 'menu-item-info' },
        h('h4', {}, `New order #${o.reference}`),
        h('p', { class: 'activity-meta-text' }, `${money(o.total)} \u2022 ${o.items.map((i) => `${i.name} \u00D7${i.qty}`).join(', ')}`)),
      h('button', { type: 'button', class: 'btn-action btn-accept', onclick: () => switchTab('orders', document.querySelectorAll('.nav-item')[1]) }, 'View')))
    : [h('p', { class: 'hint-text' }, 'No new orders right now.')]));
}

async function setOrderStatus(order, status) {
  if (state.busy) return;
  state.busy = true;
  try {
    await authorizedRequest(ENDPOINTS.food.vendor.orderStatus(order.reference), { method: 'POST', body: { status } });
    announce(`Order ${order.reference} is now ${status.replace('_', ' ')}.`);
  } catch (err) {
    toast(errorMessage(err), 'error');
  } finally {
    state.busy = false;
    refreshOrders();
    refreshSummary();
  }
}

/* ---------- menu ---------- */

async function refreshMenu() {
  try {
    state.menu = await authorizedRequest(ENDPOINTS.food.vendor.menu);
    renderMenu();
  } catch { /* keep empty */ }
}

function sectionNames() {
  return [...new Set(state.menu.map((m) => (m.category || '').trim()).filter(Boolean))];
}

function renderMenu() {
  const q = ($('menuSearchInput')?.value || '').trim().toLowerCase();
  const list = $('vendor-menu-list');
  $('sectionList')?.replaceChildren(...sectionNames().map((n) => h('option', { value: n })));
  if (!state.menu.length) {
    list.replaceChildren(h('p', { style: 'padding:20px;text-align:center;color:var(--text-muted);font-size:13px;' },
      'No dishes yet. Tap "Add Item" to publish your first one.'));
    return;
  }
  const rows = state.menu.filter((m) => !q || m.name.toLowerCase().includes(q));
  if (!rows.length) {
    list.replaceChildren(h('p', { style: 'padding:20px;text-align:center;color:var(--text-muted);font-size:13px;' }, 'No dishes match your search.'));
    return;
  }
  const out = [];
  let last = null;
  rows.forEach((m) => {
    const section = (m.category || '').trim() || 'No section';
    if (section !== last) {
      out.push(h('h4', { class: 'menu-section-title' }, section));
      last = section;
    }
    out.push(menuRow(m, !q));
  });
  list.replaceChildren(...out);
}

function menuRow(m, canMove) {
  const small = 'padding:4px 8px;font-size:11px;';
  const groups = (m.option_groups || []).length;
  return h('div', { class: 'menu-item-row' },
    h('div', { class: 'menu-item-left' },
      m.image_url ? h('img', { src: m.image_url, alt: '', class: 'menu-item-thumb', loading: 'lazy' }) : null,
      h('div', { class: 'menu-item-info' },
        h('h4', {}, m.name, m.sold_out ? h('span', { class: 'soldout-tag' }, 'Sold out today') : null),
        h('p', { style: 'color:var(--text-muted);font-weight:500;font-size:11px;' },
          `${money(m.price)}${m.prep_minutes ? ` \u2022 ${m.prep_minutes} min` : ''}${groups ? ` \u2022 ${groups} choice group${groups > 1 ? 's' : ''}` : ''}${m.rating ? ` \u2022 \u2605 ${m.rating.toFixed(1)} (${m.rating_count})` : ''}`),
        h('div', { class: 'menu-row-actions' },
          h('button', { type: 'button', class: 'btn-action', style: small, onclick: () => openDishEdit(m) }, 'Edit'),
          h('button', { type: 'button', class: 'btn-action', style: small, onclick: () => chooseDishPhoto(m) }, m.image_url ? 'Change photo' : 'Add photo'),
          h('button', { type: 'button', class: 'btn-action', style: small, onclick: () => toggleSoldOut(m) }, m.sold_out ? 'Back in stock' : 'Sold out today'),
          canMove ? h('button', { type: 'button', class: 'btn-action', style: small, 'aria-label': `Move ${m.name} up`, onclick: () => moveDish(m, -1) }, '\u2191') : null,
          canMove ? h('button', { type: 'button', class: 'btn-action', style: small, 'aria-label': `Move ${m.name} down`, onclick: () => moveDish(m, 1) }, '\u2193') : null,
          h('button', { type: 'button', class: 'btn-action btn-reject', style: small, onclick: () => deleteDish(m) }, 'Delete'),
        ),
      ),
    ),
    h('label', { class: 'switch', title: m.is_available ? 'On the menu' : 'Hidden from customers' },
      h('input', { type: 'checkbox', checked: m.is_available, onchange: (e) => setAvailability(m, e.target.checked) }),
      h('span', { class: 'slider round', 'aria-hidden': 'true' }),
      h('span', { class: 'sr-only' }, `Show ${m.name} on the menu`),
    ),
  );
}

async function toggleSoldOut(item) {
  try {
    const updated = await authorizedRequest(ENDPOINTS.food.vendor.menuSoldOut(item.id), { method: 'POST', body: { sold_out: !item.sold_out } });
    Object.assign(item, updated);
    renderMenu();
    toast(item.sold_out ? `${item.name} is sold out until tomorrow.` : `${item.name} is back in stock.`, 'success');
  } catch (err) {
    toast(errorMessage(err), 'error');
  }
}

async function deleteDish(item) {
  if (!window.confirm(`Delete "${item.name}" from your menu? Past orders keep their record.`)) return;
  try {
    await authorizedRequest(ENDPOINTS.food.vendor.menuItem(item.id), { method: 'DELETE' });
    state.menu = state.menu.filter((m) => m.id !== item.id);
    renderMenu();
    toast(`"${item.name}" deleted.`, 'success');
  } catch (err) {
    toast(errorMessage(err), 'error');
  }
}

/* Moves a dish up or down inside its own section, then saves the whole order. */
async function moveDish(item, delta) {
  const key = (m) => (m.category || '').trim();
  const mates = state.menu.filter((m) => key(m) === key(item));
  const at = mates.indexOf(item);
  const swap = mates[at + delta];
  if (!swap) return;
  const i = state.menu.indexOf(item);
  const j = state.menu.indexOf(swap);
  [state.menu[i], state.menu[j]] = [state.menu[j], state.menu[i]];
  renderMenu();
  try {
    await authorizedRequest(ENDPOINTS.food.vendor.menuReorder, { method: 'POST', body: { ids: state.menu.map((m) => m.id) } });
  } catch (err) {
    toast(errorMessage(err), 'error');
    refreshMenu();
  }
}

/* ---------- dish editor: details + choices ---------- */

function openDishEdit(item) {
  state.editing = item;
  setText('dishEditTitle', `Edit ${item.name}`);
  $('editName').value = item.name;
  $('editPrice').value = item.price;
  $('editCategory').value = item.category || '';
  $('editDesc').value = item.description || '';
  $('editPrep').value = item.prep_minutes || 0;
  $('editMaxQty').value = item.max_qty || 20;
  $('optionGroupsEditor').replaceChildren(...(item.option_groups || []).map(groupEditor));
  openModal('dishEditModal');
}

function optionRow(o = {}) {
  return h('div', { class: 'opt-row' },
    h('input', { type: 'text', class: 'form-control opt-name', placeholder: 'e.g. Large, Extra chicken, No pepper', value: o.name || '', maxlength: '80' }),
    h('input', { type: 'number', class: 'form-control opt-price', placeholder: '+\u20A6', min: '0', value: o.price_delta || '' }),
    h('button', { type: 'button', class: 'btn-action btn-reject', 'aria-label': 'Remove choice', onclick: (e) => e.target.closest('.opt-row').remove() }, '\u00D7'),
  );
}

function groupEditor(g = {}) {
  const options = h('div', { class: 'opt-list' }, (g.options || [{}]).map(optionRow));
  return h('div', { class: 'opt-group' },
    h('div', { class: 'opt-group-head' },
      h('input', { type: 'text', class: 'form-control grp-name', placeholder: 'Group name, e.g. Size or Extras', value: g.name || '', maxlength: '60' }),
      h('button', { type: 'button', class: 'btn-action btn-reject', onclick: (e) => e.target.closest('.opt-group').remove() }, 'Remove group'),
    ),
    h('div', { class: 'opt-group-rules' },
      h('label', { class: 'check-row' }, h('input', { type: 'checkbox', class: 'grp-required', checked: !!g.required }), 'Customer must choose'),
      h('label', {}, 'Pick up to ', h('input', { type: 'number', class: 'form-control grp-max', min: '1', max: '10', value: g.max_select || 1, style: 'width:64px;display:inline-block;' })),
    ),
    options,
    h('button', { type: 'button', class: 'btn-action', style: 'padding:4px 10px;font-size:11px;', onclick: () => options.append(optionRow()) }, '+ Add choice'),
  );
}

function addOptionGroup() { $('optionGroupsEditor').append(groupEditor()); }

function readGroups() {
  return [...document.querySelectorAll('#optionGroupsEditor .opt-group')].map((g) => ({
    name: g.querySelector('.grp-name').value.trim(),
    required: g.querySelector('.grp-required').checked,
    max_select: Math.max(1, Number(g.querySelector('.grp-max').value) || 1),
    options: [...g.querySelectorAll('.opt-row')]
      .map((r) => ({ name: r.querySelector('.opt-name').value.trim(), price_delta: Number(r.querySelector('.opt-price').value) || 0 }))
      .filter((o) => o.name),
  })).filter((g) => g.name || g.options.length);
}

async function saveDishEdit(e) {
  e.preventDefault();
  const item = state.editing;
  if (!item) return;
  const groups = readGroups();
  const bad = groups.find((g) => !g.name || !g.options.length);
  if (bad) { toast('Every choice group needs a name and at least one choice.', 'error'); return; }
  const btn = $('dishEditSave');
  btn.disabled = true;
  try {
    const updated = await authorizedRequest(ENDPOINTS.food.vendor.menuItem(item.id), {
      method: 'PATCH',
      body: {
        name: $('editName').value.trim(),
        price: Number($('editPrice').value),
        category: $('editCategory').value.trim(),
        description: $('editDesc').value.trim(),
        prep_minutes: Number($('editPrep').value) || 0,
        max_qty: Number($('editMaxQty').value) || 20,
      },
    });
    Object.assign(item, updated);
    Object.assign(item, await authorizedRequest(ENDPOINTS.food.vendor.menuOptions(item.id), { method: 'PUT', body: { groups } }));
    closeModal('dishEditModal');
    renderMenu();
    toast(`"${item.name}" saved.`, 'success');
  } catch (err) {
    toast(errorMessage(err), 'error');
  } finally {
    btn.disabled = false;
  }
}

async function setAvailability(item, available) {
  try {
    const updated = await authorizedRequest(ENDPOINTS.food.vendor.menuItem(item.id), { method: 'PATCH', body: { is_available: available } });
    Object.assign(item, updated);
    toast(available ? `${item.name} is back on the menu` : `${item.name} hidden from customers`, 'success');
  } catch (err) {
    toast(errorMessage(err), 'error');
    refreshMenu();
  }
}

function filterMenuList() { renderMenu(); }

async function handleAddNewDish(e) {
  e.preventDefault();
  const btn = $('addDishSubmitBtn');
  btn.disabled = true;
  try {
    const dish = await authorizedRequest(ENDPOINTS.food.vendor.menu, {
      method: 'POST',
      body: {
        name: $('newDishName').value.trim(),
        price: Number($('newDishPrice').value),
        category: $('dishCategoryHidden').value,
      },
    });
    const photo = $('newDishPhoto').files[0];
    state.menu.push(dish);
    closeModal('addItemModal');
    e.target.reset();
    toast(`"${dish.name}" published at ${money(dish.price)}`, 'success');
    if (photo) {
      try {
        await uploadDishPhoto(dish, photo);
      } catch (photoError) {
        // The dish itself is saved; only the picture failed, and it can be added again from the menu list.
        toast(`The dish was added, but its photo was not: ${errorMessage(photoError)}`, 'error');
      }
    }
    renderMenu();
  } catch (err) {
    toast(errorMessage(err), 'error');
  } finally {
    btn.disabled = false;
  }
}

/* ---------- store profile / open switch ---------- */

async function patchStore(body) {
  state.store = await authorizedRequest(ENDPOINTS.food.vendor.store, { method: 'PATCH', body });
  renderStore();
}

async function toggleStoreStatus(checkbox) {
  const wanted = checkbox.checked;
  paintStatusText(wanted);
  try {
    await patchStore({ is_open: wanted });
    announce(wanted ? 'Store is now accepting orders.' : 'Store is now offline.');
  } catch (err) {
    checkbox.checked = !wanted;
    paintStatusText(!wanted);
    toast(errorMessage(err), 'error');
  }
}

async function handleStoreUpdate(e) {
  e.preventDefault();
  const btn = $('storeSaveBtn');
  if (btn) btn.disabled = true;
  try {
    await patchStore({
      name: $('storeNameInput').value.trim(),
      category: CATEGORY_SLUG[$('storeCategoryHidden').value] || state.store.category,
      address: $('storeAddressInput').value.trim(),
      phone: $('storePhoneInput').value.trim(),
      hours: $('storeHoursInput').value.trim(),
      opening_hours: readHours(),
      accepts_preorders: $('storePreorders').checked,
      min_order: Number($('storeMinOrder').value) || 0,
      free_delivery_over: Number($('storeFreeOver').value) || 0,
      delivery_fee: Number($('storeDeliveryFee').value) || 0,
      ...(Number($('storeEtaMin').value) ? { eta_min: Number($('storeEtaMin').value) } : {}),
      ...(Number($('storeEtaMax').value) ? { eta_max: Number($('storeEtaMax').value) } : {}),
    });
    toast('Store profile updated', 'success');
  } catch (err) {
    toast(errorMessage(err), 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

/* ---------- opening hours editor: one row per day, one open/close pair (second range optional) ---------- */

function paintHoursEditor() {
  const saved = state.store.opening_hours || {};
  $('hoursEditor').replaceChildren(...DAYS.map(([key, label]) => {
    const ranges = saved[key] || [];
    const [a = ['09:00', '21:00'], b] = ranges;
    const time = (cls, value) => h('input', { type: 'time', class: `form-control ${cls}`, value, 'aria-label': `${label} ${cls}` });
    return h('div', { class: 'hours-row', dataset: { day: key } },
      h('label', { class: 'check-row hours-day' }, h('input', { type: 'checkbox', class: 'hours-on', checked: ranges.length > 0 }), label),
      time('from1', a[0]), h('span', {}, 'to'), time('to1', a[1]),
      time('from2', b ? b[0] : ''), h('span', {}, 'to'), time('to2', b ? b[1] : ''),
    );
  }));
}

/* Only ticked days are sent. If no day is ticked the result is {} = follow the "Accepting Orders" switch. */
function readHours() {
  const out = {};
  document.querySelectorAll('#hoursEditor .hours-row').forEach((row) => {
    if (!row.querySelector('.hours-on').checked) return;
    const pairs = [['.from1', '.to1'], ['.from2', '.to2']]
      .map(([f, t]) => [row.querySelector(f).value, row.querySelector(t).value])
      .filter(([f, t]) => f && t);
    if (pairs.length) out[row.dataset.day] = pairs;
  });
  return out;
}

/* ---------- promo codes ---------- */

async function refreshPromos() {
  try {
    state.promos = await authorizedRequest(ENDPOINTS.food.vendor.promos);
    renderPromos();
  } catch { /* keep empty */ }
}

function renderPromos() {
  const box = $('promoList');
  if (!state.promos.length) {
    box.replaceChildren(h('p', { class: 'hint-text' }, 'No codes yet.'));
    return;
  }
  box.replaceChildren(...state.promos.map((p) => h('div', { class: 'promo-row' },
    h('div', {},
      h('strong', {}, p.code),
      h('div', { class: 'hint-text' },
        `${p.kind === 'percent' ? `${p.value}% off` : `${money(p.value)} off`}${p.min_order ? ` over ${moneyShort(p.min_order)}` : ''} \u2022 used ${p.uses}${p.max_uses ? `/${p.max_uses}` : ''} times`),
    ),
    h('label', { class: 'switch', title: p.is_active ? 'Active' : 'Switched off' },
      h('input', { type: 'checkbox', checked: p.is_active, onchange: (e) => setPromoActive(p, e.target.checked) }),
      h('span', { class: 'slider round', 'aria-hidden': 'true' }),
      h('span', { class: 'sr-only' }, `Code ${p.code} active`),
    ),
    h('button', { type: 'button', class: 'btn-action btn-reject', style: 'padding:4px 8px;font-size:11px;', onclick: () => deletePromo(p) }, 'Delete'),
  )));
}

async function handleAddPromo(e) {
  e.preventDefault();
  try {
    const promo = await authorizedRequest(ENDPOINTS.food.vendor.promos, {
      method: 'POST',
      body: {
        code: $('promoCode').value.trim(),
        kind: $('promoKind').value,
        value: Number($('promoValue').value),
        min_order: Number($('promoMin').value) || 0,
        max_uses: Number($('promoMax').value) || null,
      },
    });
    state.promos.unshift(promo);
    renderPromos();
    e.target.reset();
    toast(`Code ${promo.code} is live.`, 'success');
  } catch (err) {
    toast(errorMessage(err), 'error');
  }
}

async function setPromoActive(promo, on) {
  try {
    Object.assign(promo, await authorizedRequest(ENDPOINTS.food.vendor.promo(promo.id), { method: 'PATCH', body: { is_active: on } }));
  } catch (err) {
    toast(errorMessage(err), 'error');
    refreshPromos();
  }
}

async function deletePromo(promo) {
  if (!window.confirm(`Delete code ${promo.code}?`)) return;
  try {
    await authorizedRequest(ENDPOINTS.food.vendor.promo(promo.id), { method: 'DELETE' });
    state.promos = state.promos.filter((p) => p.id !== promo.id);
    renderPromos();
  } catch (err) {
    toast(errorMessage(err), 'error');
  }
}

/* ---------- photos and map pin (uploads go straight to private storage; see ui/image.js) ---------- */

function paintStorePhoto() {
  const s = state.store;
  if (s.image_url) $('sidebarStoreAvatar').src = s.image_url;
  $('storePhotoRemove').hidden = !s.image_url;
}

function paintStorePin() {
  const s = state.store;
  $('storePinStatus').textContent = s.latitude != null && s.longitude != null
    ? `Pinned (${s.latitude.toFixed(4)}, ${s.longitude.toFixed(4)}). Customers can see your distance and a delivery time.`
    : 'Not pinned yet. Pinning lets customers see how far you are and get a delivery time.';
  $('storePinBtn').textContent = s.latitude != null ? 'Move pin' : 'Pin on map';
}

async function pinStoreOnMap() {
  const s = state.store;
  const spot = await pickLocation({
    title: 'Pin your store on the map',
    initial: s.latitude != null ? { lat: s.latitude, lng: s.longitude } : null,
  });
  if (!spot) return;
  try {
    // Only the pin is sent. The form below may have unsaved edits that a full refresh would wipe.
    state.store = await authorizedRequest(ENDPOINTS.food.vendor.store, { method: 'PATCH', body: { latitude: spot.lat, longitude: spot.lng } });
    paintStorePin();
    toast('Store pinned on the map.', 'success');
  } catch (err) {
    toast(errorMessage(err), 'error');
  }
}

async function uploadStorePhoto(event) {
  const file = event.target.files[0];
  if (!file) return;
  const status = $('storePhotoStatus');
  status.textContent = 'Resizing and uploading...';
  try {
    const result = await uploadPhoto(file, {
      issue: (spec) => authorizedRequest(ENDPOINTS.food.vendor.storeImageUploadUrl, { method: 'POST', body: spec }),
      confirm: (key) => authorizedRequest(ENDPOINTS.food.vendor.storeImage, { method: 'POST', body: { key } }),
    });
    Object.assign(state.store, result);
    paintStorePhoto();
    status.textContent = 'Photo saved.';
  } catch (err) {
    status.textContent = errorMessage(err);
  } finally {
    event.target.value = '';
  }
}

async function removeStorePhoto() {
  try {
    Object.assign(state.store, await authorizedRequest(ENDPOINTS.food.vendor.storeImage, { method: 'DELETE' }));
    paintStorePhoto();
    $('storePhotoStatus').textContent = 'Photo removed.';
  } catch (err) {
    toast(errorMessage(err), 'error');
  }
}

async function uploadDishPhoto(dish, file) {
  const result = await uploadPhoto(file, {
    issue: (spec) => authorizedRequest(ENDPOINTS.food.vendor.dishImageUploadUrl(dish.id), { method: 'POST', body: spec }),
    confirm: (key) => authorizedRequest(ENDPOINTS.food.vendor.dishImage(dish.id), { method: 'POST', body: { key } }),
  });
  Object.assign(dish, result);
}

function chooseDishPhoto(dish) {
  const input = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp' });
  input.addEventListener('change', async () => {
    if (!input.files[0]) return;
    try {
      await uploadDishPhoto(dish, input.files[0]);
      renderMenu();
      toast(`Photo saved for ${dish.name}.`, 'success');
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  });
  input.click();
}

/* ---------- withdrawals ---------- */

function handleWithdrawal(e) {
  e.preventDefault();
 
  closeModal('withdrawModal');
  toast('Bank withdrawals are not live yet. Your earnings stay safe in your wallet on theKapita.');
}

/* ---------- tabs, dropdowns, a11y (same behaviour as before) ---------- */

function announce(message) {
  const node = $('srAnnouncer');
  if (node) node.textContent = message;
}

function switchTab(tabId, btnElement) {
  document.querySelectorAll('.nav-item').forEach((b) => b.classList.remove('active'));
  btnElement?.classList.add('active');
  const titles = {
    dashboard: 'Dashboard Overview', orders: 'Live Order Queue', menu: 'Menu Management',
    wallet: 'Escrow Wallet & Payouts', store: 'Store Profile & Details',
  };
  setText('pageTitleDisplay', titles[tabId]);
  document.querySelectorAll('.view-section').forEach((s) => s.classList.remove('active'));
  $(`view-${tabId}`)?.classList.add('active');
  if (tabId === 'orders') refreshOrders();
  if (tabId === 'wallet') refreshSummary();
  announce(`Switched to ${titles[tabId]}`);
}

function toggleCustomDropdown(dropdownId, event) {
  event.stopPropagation();
  const open = $(dropdownId).classList.toggle('active');
  event.currentTarget.setAttribute('aria-expanded', open);
}

function selectDropdownOption(dropdownId, textSpanId, hiddenInputId, value) {
  setText(textSpanId, value);
  $(hiddenInputId).value = value;
  $(dropdownId).classList.remove('active');
}

window.addEventListener('click', () => {
  document.querySelectorAll('.header-nav-dropdown-menu').forEach((m) => m.classList.remove('active'));
});

Object.assign(window, {
  switchTab, openModal, closeModal, toggleCustomDropdown, selectDropdownOption,
  toggleStoreStatus, handleWithdrawal, handleAddNewDish, handleStoreUpdate, filterMenuList,
  pinStoreOnMap, uploadStorePhoto, removeStorePhoto,
  saveDishEdit, addOptionGroup, handleAddPromo,
});

boot();
