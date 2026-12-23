import { authorizedRequest, getCurrentUser, hydrateProfile, isAuthenticated } from '../state/session.js';
import { withPin } from '../state/security.js';
import { ApiError, newIdempotencyKey, request } from '../api/client.js';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { buildDirectoryQuery, DIRECTORY_PAGE_SIZE } from '@thekapita/shared/directoryQuery';
import { currentPosition, locationAlreadyGranted } from '../ui/map.js';
import * as foodCart from '../state/foodCart.js';
import { withPhotoCredit } from '../ui/photoCredit.js';

/* Application State */
let orderKey = null;    // { fingerprint, key }: Idempotency-Key for the cart being placed (reused only for network retries)
let restaurants = [];   // orderable vendors, from GET /food/restaurants?source=food
let isOnline = navigator.onLine;
const quick = { open: false, fast: false, fav: false }; // the "Open now / Under 30 min / Favourites" chips
let favourites = new Set();        // slugs of the signed-in customer's favourite restaurants
const infoCache = new Map();       // slug -> full restaurant (hours, fees, menu): the cart needs it for totals and pre-orders
let promo = null;                  // { code, discount, forSubtotal } once a code has been checked
let promoText = '';                // what is typed in the promo box (kept across cart repaints)
let scheduleOn = false;            // "schedule for later" ticked (forced on while the restaurant is closed)
let scheduleValue = '';            // datetime-local value, read as Nigerian time

function requireLogin() {
  if (isAuthenticated()) return true;
  window.location.href = 'auth.html?next=food.html';
  return false;
}

const naira = (n) => `\u20A6${Number(n || 0).toLocaleString('en-NG')}`;

/* Screen Reader Voice Announcer Helper */
function announceToSR(message) {
  const announcer = document.getElementById('srAnnouncer');
  if (announcer) {
    announcer.textContent = message;
  }
}

/* Toast Notification Helper Function */
function showNotification(message, type = 'success') {
  const container = document.getElementById('toastNotificationContainer');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `kapita-toast ${type}`;
  
  const icon = type === 'success' ? 'check_circle' : 'error';
  const iconColor = type === 'success' ? 'var(--emerald)' : 'var(--danger)';

  const iconEl = document.createElement('span');
  iconEl.className = 'material-symbols-outlined';
  iconEl.style.cssText = `color: ${iconColor}; font-size: 20px;`;
  iconEl.setAttribute('aria-hidden', 'true');
  iconEl.textContent = icon;
  const textEl = document.createElement('span');
  textEl.style.flex = '1';
  textEl.textContent = message; // message can contain server text: never as HTML
  toast.append(iconEl, textEl);

  container.appendChild(toast);
  announceToSR(message);

  setTimeout(() => {
    toast.style.animation = 'fadeOutToast 0.3s ease forwards';
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}

/* Live restaurant list from the API.
 *
 * Orderable vendors are few, so they load in one request. The directory can hold thousands of places, so it loads one
 * page at a time and the SERVER does the searching and filtering. Never download the whole catalogue to filter it here:
 * that is slow for everyone and gets slower with every import. */
const VENDOR_LIMIT = 100;
const DIRECTORY_PAGE = DIRECTORY_PAGE_SIZE;
const dir = { rows: [], hasMore: false, loading: false, token: 0, category: 'all', chip: 'all', q: '', timer: null };
let userPos = null; // {lat, lng}, only when the browser already allows location (never a surprise prompt)

// Neutral tile for places with no photo. A stock food photo would pretend to be the real place.
const NO_PHOTO = `data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="#e2e8f0"/>'
  + '<path d="M28 20v14a4 4 0 0 0 4 4v22h4V38a4 4 0 0 0 4-4V20h-3v10h-2V20h-3v10h-2V20zM50 20c-4 2-6 8-6 14h6v26h4V20z" fill="#94a3b8"/></svg>',
)}`;

function ensureDirectorySection() {
  let list = document.getElementById('restaurantDirectoryList');
  if (!list) {
    const anchor = document.getElementById('restaurantCardList');
    list = el('div', { id: 'restaurantDirectoryList' });
    anchor.after(el('section', { id: 'restaurantDirectorySection', 'aria-labelledby': 'restaurantDirectoryHeading', style: 'margin-top: 24px;' },
      el('h3', { id: 'restaurantDirectoryHeading' }, 'Restaurant directory ', el('small', { id: 'directoryCountTag' })),
      list));
  }
  if (!document.getElementById('restaurantDirectoryAttribution')) {
    list.after(el('p', { id: 'restaurantDirectoryAttribution', hidden: '', style: 'font-size: 11px; color: #64748b; text-align: center;' }));
  }
  if (!document.getElementById('directoryLoadMore')) {
    list.after(el('div', { style: 'text-align: center; margin: 16px 0;' },
      el('button', { type: 'button', id: 'directoryLoadMore', class: 'btn-see-menu', hidden: '', onclick: () => loadDirectory(false) }, 'Show more restaurants')));
  }
  return list;
}

async function locateQuietly() {
  if (userPos || !(await locationAlreadyGranted())) return userPos;
  const here = await Promise.race([currentPosition(), new Promise((resolve) => setTimeout(resolve, 2500, null))]);
  userPos = here || null;
  return userPos;
}

function withPosition(params) {
  if (userPos) {
    params.set('lat', userPos.lat);
    params.set('lng', userPos.lng);
  }
  return params;
}

async function fetchRealVendorData() {
  const container = document.getElementById('restaurantCardList');
  if (!container) return;
  const directoryContainer = ensureDirectorySection();

  // Render Skeleton Loaders
  container.innerHTML = `
    <div class="skeleton-card" aria-hidden="true">
      <div class="skeleton-box img"></div>
      <div class="skeleton-box title"></div>
      <div class="skeleton-box text"></div>
    </div>
    <div class="skeleton-card" aria-hidden="true">
      <div class="skeleton-box img"></div>
      <div class="skeleton-box title"></div>
      <div class="skeleton-box text"></div>
    </div>
  `;
  directoryContainer.replaceChildren(el('p', { class: 'directory-load-state' }, 'Loading restaurant directory...'));

  await locateQuietly();
  try {
    const params = withPosition(new URLSearchParams({ source: 'food', limit: VENDOR_LIMIT }));
    if (quick.open) params.set('open_now', 'true');
    if (quick.fast) params.set('max_eta', '30');
    const [vendors] = await Promise.all([request(`${ENDPOINTS.food.restaurants}?${params}`), loadFavourites()]);
    if (!Array.isArray(vendors)) throw new Error('The Eats catalogue returned an invalid response.');
    restaurants = quick.fav ? vendors.filter((v) => favourites.has(v.slug)) : vendors;
    renderVendorCards(restaurants);
    populateReservationSelect();
  } catch (error) {
    restaurants = [];
    renderVendorCards([], error);
  }
  await loadDirectory(true);
}

/** The server filter for the directory section, from the mode tabs, the cuisine chip and the search box. */
function directoryParams(offset) {
  if (quick.open || quick.fast || quick.fav) return null; // directory places have no opening hours or delivery time to filter on
  return buildDirectoryQuery({ category: dir.category, chip: dir.chip, q: dir.q, offset, limit: DIRECTORY_PAGE, position: userPos });
}

function paintDirectoryMore() {
  const btn = document.getElementById('directoryLoadMore');
  if (!btn) return;
  btn.hidden = !dir.hasMore;
  btn.disabled = dir.loading;
  btn.textContent = dir.loading ? 'Loading...' : 'Show more restaurants';
}

async function loadDirectory(reset) {
  const list = ensureDirectorySection();
  const token = ++dir.token; // a newer request makes any older answer irrelevant
  if (reset) {
    dir.rows = [];
    dir.hasMore = false;
    list.replaceChildren(el('p', { class: 'directory-load-state' }, 'Loading restaurant directory...'));
  }
  dir.loading = true;
  paintDirectoryMore();
  try {
    const params = directoryParams(reset ? 0 : dir.rows.length);
    const page = params ? await request(`${ENDPOINTS.food.restaurants}?${params}`) : [];
    if (!Array.isArray(page)) throw new Error('The restaurant directory returned an invalid response.');
    if (token !== dir.token) return;
    const have = new Set(dir.rows.map((row) => row.id));
    dir.rows = dir.rows.concat(page.filter((row) => !have.has(row.id)));
    dir.hasMore = params !== null && page.length === DIRECTORY_PAGE;
    renderDirectoryCards(dir.rows);
  } catch (error) {
    if (token !== dir.token) return;
    if (reset) renderDirectoryCards([], error);
    else showNotification(error.message || 'Could not load more restaurants.', 'error');
  } finally {
    if (token === dir.token) {
      dir.loading = false;
      paintDirectoryMore();
    }
  }
}

function reloadDirectorySoon(delay = 0) {
  clearTimeout(dir.timer);
  dir.timer = setTimeout(() => loadDirectory(true), delay);
}

const CATEGORY_IMG = {
  buka: 'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=200&q=80',
  fine: 'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?auto=format&fit=crop&w=200&q=80',
  grill: 'https://images.unsplash.com/photo-1529193591184-b1d58069ecdd?auto=format&fit=crop&w=200&q=80',
  bakery: 'https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=200&q=80',
};

async function loadFavourites() {
  if (!isAuthenticated()) { favourites = new Set(); return; }
  try {
    const rows = await authorizedRequest(ENDPOINTS.food.favourites);
    favourites = new Set(rows.map((r) => r.slug));
  } catch {
    /* hearts are a convenience */
  }
}

async function toggleFavourite(slug, btn) {
  if (!requireLogin()) return;
  const on = !favourites.has(slug);
  on ? favourites.add(slug) : favourites.delete(slug); // optimistic
  btn.setAttribute('aria-pressed', String(on));
  try {
    await authorizedRequest(ENDPOINTS.food.favourite(slug), { method: on ? 'POST' : 'DELETE' });
    if (quick.fav && !on) fetchRealVendorData();
  } catch (err) {
    on ? favourites.delete(slug) : favourites.add(slug);
    btn.setAttribute('aria-pressed', String(!on));
    showNotification(err.message, 'error');
  }
}

function toggleQuick(kind, btn) {
  if (kind === 'fav' && !quick.fav && !requireLogin()) return;
  quick[kind] = !quick[kind];
  btn.setAttribute('aria-pressed', String(quick[kind]));
  fetchRealVendorData();
}

function closedLabel(v) {
  if (v.open_now) return null;
  return el('span', { style: 'color:var(--danger);font-weight:700;' }, v.accepts_preorders ? '\u2022 Closed \u00B7 pre-order' : '\u2022 Closed');
}

function perks(v) {
  const tags = [];
  if (v.min_order > 0) tags.push(`Min ${naira(v.min_order)}`);
  if (v.free_delivery_over != null) tags.push(`Free delivery over ${naira(v.free_delivery_over)}`);
  if (v.hours_today && v.hours_today !== 'Closed today') tags.push(`Today ${v.hours_today}`);
  return tags.length ? el('div', { class: 'vendor-perks' }, ...tags.map((t) => el('span', {}, t))) : null;
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined));
  return node;
}

function renderVendorCards(vendors, error = null) {
  const container = document.getElementById('restaurantCardList');
  container.replaceChildren();

  if (error) {
    container.append(el('div', { class: 'directory-load-error', role: 'alert' },
      el('strong', {}, 'Food vendors could not be loaded.'),
      el('span', {}, error.message || 'Please check your connection and retry.'),
      el('button', { type: 'button', class: 'btn-retry', onclick: fetchRealVendorData }, 'Retry Loading'),
    ));
  }

  if (!vendors.length) {
    if (!error) container.append(el('p', { style: 'text-align:center;color:var(--text-muted);padding:24px;font-size:13px;' }, 'No onboarded food vendors are available yet.'));
  }

  for (const v of vendors) {
    const card = el('article', {
      class: 'restaurant-option-card',
      dataset: { category: v.category, cuisine: [v.category, ...(v.tags || [])].join(' '), slug: v.slug, source: 'food' },
    },
      el('div', { class: 'vendor-card-header' },
        v.video_url
          ? el('video', { src: v.video_url, controls: '', playsinline: '', preload: 'metadata', class: 'vendor-thumb-box', 'aria-label': `${v.name} video` })
          : el('img', { src: v.image_url || CATEGORY_IMG[v.category] || CATEGORY_IMG.buka, alt: `${v.name}`, class: 'vendor-thumb-box' }),
        el('div', { class: 'vendor-info' },
          el('div', { class: 'vendor-title-row' },
            el('h4', {}, v.name),
            el('span', { class: `vendor-type-tag ${v.category}` }, v.category_label.split(' ')[0]),
            el('button', { type: 'button', class: 'fav-btn', 'aria-label': `Favourite ${v.name}`, 'aria-pressed': String(favourites.has(v.slug)), onclick: (e) => toggleFavourite(v.slug, e.currentTarget) }, '\u2665'),
          ),
          el('div', { class: 'vendor-meta-row' },
            el('span', { class: 'vendor-rating' }, v.rating ? `\u2605 ${v.rating} (${v.review_count})` : 'New'),
            el('span', {}, `\u2022 ${v.eta_min}-${v.eta_max} mins`),
            v.distance_km != null ? el('span', {}, `\u2022 ${v.distance_km} km`) : null,
            closedLabel(v),
          ),
          perks(v),
        ),
      ),
      el('div', { class: 'vendor-card-actions' },
        el('span', { class: 'vendor-dispatch-tag' }, `${naira(v.delivery_fee)} Delivery`),
        el('button', { type: 'button', class: 'btn-see-menu', onclick: () => openFullVendorMenu(v.slug) },
          el('span', {}, 'See Menu'),
          el('span', { class: 'material-symbols-outlined', style: 'font-size: 16px;', 'aria-hidden': 'true' }, 'arrow_forward'),
        ),
      ),
    );
    container.append(card);
  }

  updateVisibleCounts();
  announceToSR(`${vendors.length} orderable food vendors loaded.`);
}

function directoryPlaceType(place) {
  if (['buka', 'bakery', 'grill', 'fine'].includes(place.category)) return place.category;
  const text = `${place.name} ${place.description || ''} ${(place.services || []).join(' ')}`.toLowerCase().replace(/[_-]/g, ' ');
  if (/\b(buka|bukateria)\b/.test(text)) return 'buka';
  if (/\bfine dining\b/.test(text)) return 'fine';
  return 'external';
}

function renderDirectoryCards(listings, error = null) {
  const container = document.getElementById('restaurantDirectoryList');
  const credit = document.getElementById('restaurantDirectoryAttribution');
  container.replaceChildren();

  if (error) {
    container.append(el('div', { class: 'directory-load-error', role: 'alert' },
      el('strong', {}, 'Restaurant directory could not be loaded.'),
      el('span', {}, error.message || 'Please check your connection and retry.'),
      el('button', { type: 'button', class: 'btn-retry', onclick: fetchRealVendorData }, 'Retry Loading'),
    ));
  }

  if (!listings.length && !error) {
    const filtered = dir.q || dir.category !== 'all' || dir.chip !== 'all';
    container.append(el('p', { class: 'directory-load-state' },
      filtered ? 'No directory restaurants match these filters. Try clearing the search or choosing All.' : 'No restaurant directory listings are available yet.'));
  }

  for (const place of listings) {
    const type = directoryPlaceType(place);
    const terms = [type, place.name, place.description, ...(place.services || [])]
      .filter(Boolean).join(' ').toLowerCase().replace(/[_-]/g, ' ');
    const address = [place.address, place.city].filter(Boolean).join(', ');
    const detailLines = [
      address,
      place.distance_km != null ? `${place.distance_km} km away` : '',
      place.hours ? `Hours: ${place.hours}` : '',
      place.phone ? `Phone: ${place.phone}` : '',
      place.services?.length ? place.services.join(' · ') : '',
      place.image_credit || '',
    ].filter(Boolean);
    container.append(el('article', {
      class: 'restaurant-option-card directory-restaurant-card',
      dataset: { category: type, cuisine: terms, source: 'directory' },
    },
    el('div', { class: 'vendor-card-header' },
      withPhotoCredit(
      place.video_url
        ? el('video', { src: place.video_url, controls: '', playsinline: '', preload: 'metadata', class: 'vendor-thumb-box', 'aria-label': `${place.name} video` })
        : el('img', { src: place.image_url || NO_PHOTO, alt: place.image_url ? place.name : '', class: 'vendor-thumb-box', loading: 'lazy' }),
        place.image_url ? place.image_credit : null),
      el('div', { class: 'vendor-info' },
        el('div', { class: 'vendor-title-row' },
          el('h4', {}, place.name),
          el('span', { class: `vendor-type-tag ${type}` }, type === 'buka' ? 'Buka' : 'Restaurant'),
        ),
        ...detailLines.map((line) => el('p', { class: 'directory-place-detail' }, line)),
      ),
    ),
    el('div', { class: 'vendor-card-actions' },
      el('span', { class: 'directory-discovery-label' }, 'Directory listing · Not orderable'),
      el('a', { href: 'directories.html', class: 'btn-see-menu btn-directory-link' }, 'Browse Directory'),
    )));
  }

  const credits = [...new Set(listings.map((place) => place.attribution).filter(Boolean))];
  credit.hidden = credits.length === 0;
  credit.textContent = credits.length ? `Restaurant directory data: ${credits.join('; ')}` : '';
  updateVisibleCounts();
}

function updateVisibleCounts() {
  const cards = [...document.querySelectorAll('.restaurant-option-card')];
  const visibleFood = cards.filter((card) => card.dataset.source !== 'directory' && card.style.display !== 'none').length;
  const visibleDirectory = cards.filter((card) => card.dataset.source === 'directory' && card.style.display !== 'none').length;
  const merchantCount = document.getElementById('merchantCountTag');
  const directoryCount = document.getElementById('directoryCountTag');
  if (merchantCount) merchantCount.textContent = `${visibleFood} Merchants Active`;
  if (directoryCount) directoryCount.textContent = `${visibleDirectory}${dir.hasMore ? '+' : ''} Listings`;
}
/* Modal Handlers with Keyboard Escape Support */
function openModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) {
    modal.classList.add('active');
    const firstInput = modal.querySelector('input, select, button:not(.modal-close-btn)');
    if (firstInput) firstInput.focus();
    if (modalId === 'historyModal') loadOrderHistory();
  }
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) modal.classList.remove('active');
}

function openExternalDetails(name, address, desc, imgUrl) {
  document.getElementById('extSpotTitle').textContent = name;
  document.getElementById('extSpotAddress').textContent = address;
  document.getElementById('extSpotDesc').textContent = desc;
  document.getElementById('extSpotImg').src = imgUrl;
  openModal('externalSpotModal');
}

/* Keyboard Navigation Global Listener */
window.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') {
    document.querySelectorAll('.wallet-modal-overlay.active').forEach(modal => {
      modal.classList.remove('active');
    });
    document.querySelectorAll('.header-nav-dropdown-menu.active').forEach(menu => {
      menu.classList.remove('active');
    });
  }
});

/* Header Nav Dropdown Toggle */
function toggleDropdown() {
  const dropdown = document.getElementById('navDropdown');
  const btn = document.querySelector('.header-menu-pill-btn');
  const isExpanded = dropdown.classList.toggle('active');
  btn.setAttribute('aria-expanded', isExpanded);
}

/* Cart: several dishes from one restaurant, placed as ONE escrow order (see state/foodCart.js). */

/**
 * Add a dish to the cart. If the cart holds another restaurant's dishes, ask before replacing it
 * (escrow pays one restaurant per order). Returns true when the dish is now in the cart.
 */
function addToCart(restaurant, item, qty = 1, options = []) {
  let result = foodCart.addItem(restaurant, item, qty, options);
  if (result.conflict) {
    const current = foodCart.getCart().vendor;
    if (!window.confirm(`Your cart has dishes from ${current}. Start a new cart with ${restaurant.name}?`)) return false;
    promo = null;
    result = foodCart.replaceWith(restaurant, item, qty, options);
  }
  if (result.full) {
    showNotification('Your cart is full. Remove a dish before adding another.', 'error');
    return false;
  }
  return Boolean(result.ok);
}

/**
 * Two ways in: openDishModal({ id, slug, name, price, vendor, img }) from the live menu, and the
 * old openDishModal(title, price, vendorName, img) used by the static "top picks" cards, which we
 * resolve against the live menu by name so every order still goes through the backend.
 * Either way the dish goes into the cart and the cart opens.
 */
async function openDishModal(first, price, vendorName, img) {
  if (typeof first === 'object') return showDish(first);
  const restaurant = restaurants.find((r) => r.name === vendorName);
  if (!restaurant) return showNotification('That restaurant is not available right now.', 'error');
  try {
    const detail = await request(ENDPOINTS.food.restaurant(restaurant.slug));
    const item = detail.menu.find((m) => m.name === first);
    if (!item) return showNotification(`${first} isn't on the menu right now.`, 'error');
    showDish({ id: item.id, slug: restaurant.slug, name: item.name, price: item.price, vendor: restaurant.name, img: item.image_url || img });
  } catch (err) {
    showNotification(err.message, 'error');
  }
}

async function showDish(dish) {
  if (!addToCart({ slug: dish.slug, name: dish.vendor }, dish)) return;
  await openCart();
}

async function ensureInfo(slug) {
  if (infoCache.has(slug)) return infoCache.get(slug);
  try {
    const info = await request(ENDPOINTS.food.restaurant(slug));
    infoCache.set(slug, info);
    return info;
  } catch {
    return null; // the order itself is still checked by the server
  }
}

async function openCart() {
  if (foodCart.isEmpty()) return showNotification('Your cart is empty. Add a dish from a menu first.', 'error');
  await ensureInfo(foodCart.getCart().slug);
  renderCart();
  const address = document.getElementById('dishAddress');
  if (address && !address.value) {
    // Prefill from the profile when we can; the customer can still edit it per order.
    const user = getCurrentUser() || (isAuthenticated() ? await hydrateProfile().catch(() => null) : null);
    address.value = user?.preferences?.default_address || user?.address || '';
  }
  openModal('dishModal');
}

function openCartFromMenu() {
  closeModal('fullMenuModal');
  openCart();
}

function addMoreFromCart() {
  const { slug } = foodCart.getCart();
  closeModal('dishModal');
  if (slug) openFullVendorMenu(slug);
}

function clearFoodCart() {
  foodCart.clearCart();
  closeModal('dishModal');
}

/** Repaint every part of the page that shows the cart: the checkout lines, the totals and the "View cart" buttons. */
function renderCart() {
  const cart = foodCart.getCart();
  const count = foodCart.itemCount();
  const label = count ? `View cart \u2022 ${count} item${count === 1 ? '' : 's'} \u2022 ${naira(foodCart.subtotal())}` : '';

  const floating = document.getElementById('floatingCartBtn');
  if (floating) {
    floating.style.display = count ? 'inline-flex' : 'none'; // not [hidden]: the inline display would override it
    document.getElementById('floatingCartLabel').textContent = label;
  }
  const menuBtn = document.getElementById('menuViewCartBtn');
  if (menuBtn) {
    menuBtn.style.display = count ? '' : 'none';
    document.getElementById('menuViewCartLabel').textContent = label;
  }

  const lines = document.getElementById('cartLines');
  if (!lines) return;
  document.getElementById('modalVendorTitle').textContent = cart.vendor || 'Your order';
  lines.replaceChildren(...cart.lines.map((line) => el('div', { class: 'cart-line', style: 'display:flex;align-items:center;gap:10px;' },
    el('div', { style: 'flex:1;min-width:0;' },
      el('div', { style: 'font-weight:700;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' }, line.name),
      line.options.length ? el('div', { class: 'cart-opts' }, line.options.map((o) => o.name).join(', ')) : null,
      el('div', { style: 'font-size:12px;color:var(--text-muted);' }, `${naira(line.price)} each`)),
    el('div', { style: 'display:inline-flex;align-items:center;background:var(--surface-gray);border:1px solid var(--border-color);border-radius:10px;overflow:hidden;' },
      el('button', { type: 'button', class: 'add-dish-btn', style: 'background:transparent;color:var(--text-dark);border-radius:0;', 'aria-label': `Remove one ${line.name}`, onclick: () => foodCart.changeQty(line.key, -1) }, line.qty === 1 ? '\u00D7' : '-'),
      el('span', { style: 'width:32px;text-align:center;font-weight:800;font-size:14px;', 'aria-live': 'polite' }, String(line.qty)),
      el('button', { type: 'button', class: 'add-dish-btn', style: 'background:transparent;color:var(--text-dark);border-radius:0;', 'aria-label': `Add one more ${line.name}`, onclick: () => foodCart.changeQty(line.key, 1) }, '+')),
    el('div', { style: 'width:78px;text-align:right;font-weight:800;font-size:13px;' }, naira(line.price * line.qty)),
  )));
  renderCartExtras();
}

/** What the customer will pay, worked out the same way the server does (the server's figure is the one that counts). */
function cartTotals() {
  const info = infoCache.get(foodCart.getCart().slug);
  const sub = foodCart.subtotal();
  const free = Boolean(info && info.free_delivery_over != null && sub >= info.free_delivery_over);
  const fee = info ? (free ? 0 : info.delivery_fee) : 0;
  const discount = promo && promo.forSubtotal === sub ? promo.discount : 0;
  return { info, sub, free, fee, discount, total: sub - discount + fee, short: info && info.min_order > sub ? info.min_order - sub : 0 };
}

function lagosLocalMin() {
  // The earliest time a pre-order can be placed (30 min from now), as a datetime-local value.
  const d = new Date(Date.now() + 35 * 60000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function renderCartExtras() {
  const box = document.getElementById('cartExtras');
  if (!box) return;
  const t = cartTotals();
  if (promo && promo.forSubtotal !== t.sub) applyPromo(promo.code, true); // the basket changed: re-check the code quietly
  const rows = [
    el('div', { class: 'cart-row' }, el('span', {}, 'Food'), el('span', {}, naira(t.sub))),
    t.discount ? el('div', { class: 'cart-row good' }, el('span', {}, `Promo ${promo.code}`), el('span', {}, `-${naira(t.discount)}`)) : null,
    el('div', { class: `cart-row${t.free ? ' good' : ''}` }, el('span', {}, 'Delivery'), el('span', {}, t.info ? (t.free ? 'Free' : naira(t.fee)) : 'added at checkout')),
    t.info && !t.free && t.info.free_delivery_over != null
      ? el('div', { class: 'cart-opts' }, `Add ${naira(t.info.free_delivery_over - t.sub)} more for free delivery`) : null,
    t.short ? el('div', { class: 'cart-warn' }, `Minimum order is ${naira(t.info.min_order)}. Add ${naira(t.short)} more.`) : null,
  ];
  const input = el('input', { type: 'text', class: 'form-control', id: 'promoInput', placeholder: 'Promo code', maxlength: '30', autocomplete: 'off', value: promoText });
  input.addEventListener('input', () => { promoText = input.value; });
  rows.push(el('div', { class: 'promo-row' }, input,
    el('button', { type: 'button', onclick: () => (promo ? removePromo() : applyPromo(input.value.trim())) }, promo ? 'Remove' : 'Apply')));

  const info = t.info;
  if (info && !info.open_now) {
    const next = info.next_open ? ` It opens ${new Date(info.next_open).toLocaleString('en-NG', { weekday: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' })}.` : '';
    scheduleOn = info.accepts_preorders;
    rows.push(info.accepts_preorders
      ? el('div', { class: 'schedule-box' }, el('strong', {}, `${info.name} is closed right now.${next}`), el('br'),
        'Choose when you want it:', el('input', { type: 'datetime-local', id: 'scheduleInput', class: 'form-control', min: lagosLocalMin(), value: scheduleValue, style: 'margin-top:6px;' }))
      : el('div', { class: 'cart-warn' }, `${info.name} is closed right now.${next} You can order when it opens.`));
  } else if (info && info.accepts_preorders) {
    rows.push(el('div', { class: 'schedule-box' },
      el('label', { style: 'display:flex;gap:8px;align-items:center;font-weight:700;' },
        el('input', { type: 'checkbox', id: 'scheduleToggle', ...(scheduleOn ? { checked: '' } : {}) }), 'Schedule for later'),
      scheduleOn ? el('input', { type: 'datetime-local', id: 'scheduleInput', class: 'form-control', min: lagosLocalMin(), value: scheduleValue, style: 'margin-top:6px;' }) : null));
  } else {
    scheduleOn = false;
  }
  box.replaceChildren(...rows.filter(Boolean));
  box.querySelector('#scheduleToggle')?.addEventListener('change', (e) => { scheduleOn = e.target.checked; if (!scheduleOn) scheduleValue = ''; renderCartExtras(); });
  box.querySelector('#scheduleInput')?.addEventListener('input', (e) => { scheduleValue = e.target.value; });

  document.getElementById('cartSubtotal').textContent = naira(t.sub);
  document.getElementById('modalDishPrice').textContent = t.info ? `${naira(t.total)} total` : `${naira(t.sub)} + delivery`;
  const btn = document.getElementById('cartPlaceOrderBtn');
  if (btn && !btn.dataset.busy) {
    btn.disabled = Boolean(t.short) || Boolean(info && !info.open_now && !info.accepts_preorders);
    btn.textContent = scheduleOn ? 'Place Pre-order' : 'Place Escrow Order';
  }
}

async function applyPromo(code, quiet = false) {
  const { slug } = foodCart.getCart();
  const sub = foodCart.subtotal();
  if (!code) { if (!quiet) showNotification('Type a promo code first.', 'error'); return; }
  if (!requireLogin()) return;
  try {
    const r = await authorizedRequest(ENDPOINTS.food.promoCheck, { method: 'POST', body: { restaurant: slug, code, subtotal: sub } });
    if (!r.valid) {
      promo = null;
      if (!quiet) showNotification(r.message, 'error');
    } else {
      promo = { code: r.code, discount: r.discount, forSubtotal: sub };
      promoText = r.code;
      if (!quiet) showNotification(`${r.code} applied: you save ${naira(r.discount)}.`);
    }
  } catch (err) {
    promo = null;
    if (!quiet) showNotification(err.message, 'error');
  }
  renderCartExtras();
}

function removePromo() {
  promo = null;
  promoText = '';
  renderCartExtras();
}

foodCart.subscribe(() => {
  renderCart();
  if (foodCart.isEmpty()) document.getElementById('dishModal')?.classList.remove('active');
});

async function confirmOrderCheckout() {
  if (foodCart.isEmpty() || !requireLogin()) return;
  const btn = document.getElementById('cartPlaceOrderBtn');
  const originalText = btn.textContent;
  const address = (document.getElementById('dishAddress')?.value || '').trim();
  if (!address) {
    showNotification('Enter a delivery address so the restaurant can reach you.', 'error');
    document.getElementById('dishAddress')?.focus();
    return;
  }

  btn.innerHTML = `<span class="btn-spinner"></span> Processing...`;
  btn.disabled = true;
  btn.dataset.busy = '1';

  try {
    // The key is tied to the exact cart + address: any change makes it a different order and gets a new key.
    const t = cartTotals();
    if (t.short) throw new Error(`Minimum order is ${naira(t.info.min_order)}.`);
    let scheduled = '';
    if (scheduleOn) {
      if (!scheduleValue) throw new Error('Choose the date and time you want your order.');
      scheduled = `${scheduleValue}:00+01:00`; // Nigerian time
    }
    const body = foodCart.orderPayload(address, { scheduled_for: scheduled, promo_code: promo && promo.forSubtotal === t.sub ? promo.code : '' });
    const fingerprint = JSON.stringify(body);
    if (!orderKey || orderKey.fingerprint !== fingerprint) orderKey = { fingerprint, key: newIdempotencyKey() };
    const { order } = await withPin((pinHeaders) => authorizedRequest(ENDPOINTS.food.orders, {
      method: 'POST',
      headers: { 'Idempotency-Key': orderKey.key, ...pinHeaders },
      body,
    }));
    orderKey = null;
    promo = null; promoText = ''; scheduleOn = false; scheduleValue = '';
    foodCart.clearCart(); // also closes the checkout modal
    closeModal('dishModal');
    showNotification(order.scheduled_for
      ? `Pre-order ${order.reference} placed for ${new Date(order.scheduled_for).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' })}. ${naira(order.total)} is held in escrow.`
      : `Order ${order.reference} placed! ${naira(order.total)} is held in escrow until you confirm delivery.`);
    paintWalletBalance();
    loadActiveOrder();
  } catch (err) {
    // The server remembers a failed attempt under its key, so after a real answer (not a dropped connection) start fresh.
    if (err instanceof ApiError && err.status !== 0 && err.status !== 408) orderKey = null;
    showNotification(err.message || 'Failed to post order to network. Try again.', 'error');
  } finally {
    delete btn.dataset.busy;
    btn.textContent = originalText;
    btn.disabled = false;
    renderCartExtras();
  }
}

/* Orders: escrow only pays the restaurant when the customer confirms. */
const STEP_INDEX = { incoming: 0, preparing: 1, dispatch: 2, handed_over: 2, completed: 3 };

async function paintWalletBalance() {
  const node = document.getElementById('escrowWalletVal');
  if (!node || !isAuthenticated()) return;
  try {
    const { balance } = await authorizedRequest(ENDPOINTS.wallet.balance);
    node.textContent = naira(balance);
  } catch { /* keep the dash */ }
}

async function loadActiveOrder() {
  const card = document.getElementById('activeOrderCard');
  const title = document.getElementById('activeOrderTitle');
  if (!card || !isAuthenticated()) return;
  let orders = [];
  try {
    orders = await authorizedRequest(ENDPOINTS.food.orders);
  } catch {
    return;
  }
  const active = orders.find((o) => ['incoming', 'preparing', 'dispatch', 'handed_over'].includes(o.status));
  card.style.display = title.style.display = active ? '' : 'none';
  if (!active) return;

  card.querySelector('.tracking-code').textContent = `Order ${active.reference}`;
  card.querySelector('.status-badge span:last-child').textContent = active.status_label.toUpperCase();
  card.querySelectorAll('.timeline-step').forEach((step, i) => {
    const at = STEP_INDEX[active.status];
    step.classList.toggle('completed', i < at);
    step.classList.toggle('active', i === at);
  });
  // No rider is dispatched through the app for food yet, so hide the placeholder rider and PIN.
  card.querySelector('.courier-driver-box')?.style.setProperty('display', 'none');
  card.querySelector('.proof-of-delivery-box')?.style.setProperty('display', 'none');

  card.querySelector('#activeOrderActions')?.remove();
  const actions = el('div', { id: 'activeOrderActions', style: 'display:flex;gap:8px;margin-top:12px;' },
    el('span', { style: 'flex:1;font-size:12px;color:var(--text-muted);align-self:center;' },
      `${active.restaurant} \u2022 ${naira(active.total)}`,
      active.scheduled_for ? ` \u2022 for ${new Date(active.scheduled_for).toLocaleString('en-NG', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' })}`
        : (active.status === 'incoming' || active.status === 'preparing') ? ` \u2022 about ${active.eta_min}-${active.eta_max} min` : ''),
    active.status === 'incoming'
      ? el('button', { type: 'button', class: 'btn-secondary', onclick: () => orderAction(ENDPOINTS.food.cancelOrder(active.reference), 'Order cancelled and refunded.') }, 'Cancel')
      : null,
    ['dispatch', 'handed_over'].includes(active.status)
      ? el('button', { type: 'button', class: 'btn-primary', onclick: () => orderAction(ENDPOINTS.food.confirmOrder(active.reference), 'Thanks! The restaurant has been paid.') }, 'I received my order')
      : null,
  );
  card.append(actions);
}

async function orderAction(path, successMessage) {
  try {
    await authorizedRequest(path, { method: 'POST' });
    showNotification(successMessage);
  } catch (err) {
    showNotification(err.message, 'error');
  }
  loadActiveOrder();
  if (document.getElementById('historyModal')?.classList.contains('active')) loadOrderHistory();
}

async function loadOrderHistory() {
  const list = document.getElementById('historyList');
  if (!list) return;
  if (!isAuthenticated()) {
    list.replaceChildren(el('p', { style: 'font-size:13px;color:var(--text-muted);' }, 'Sign in to see your orders.'));
    return;
  }
  try {
    const orders = await authorizedRequest(ENDPOINTS.food.orders);
    if (!orders.length) {
      list.replaceChildren(el('p', { style: 'font-size:13px;color:var(--text-muted);' }, 'No orders yet.'));
      return;
    }
    list.replaceChildren(...orders.map((o) => el('div', { class: 'history-card', style: 'background: var(--surface-gray); padding: 12px; border-radius: 12px; border: 1px solid var(--border-color);' },
      el('div', { style: 'display:flex;justify-content:space-between;font-weight:700;font-size:13px;margin-bottom:4px;' },
        el('span', {}, o.restaurant), el('span', { style: 'color: var(--emerald-dark);' }, naira(o.total))),
      el('p', { style: 'font-size:11px;color:var(--text-muted);margin-bottom:8px;' },
        `${o.items.map((i) => `${i.qty}\u00D7 ${i.name}${i.options.length ? ` (${i.options.map((x) => x.split(': ').pop()).join(', ')})` : ''}`).join(', ')} \u2022 ${o.status_label} \u2022 ${new Date(o.created_at).toLocaleDateString('en-NG', { dateStyle: 'medium' })}${o.discount ? ` \u2022 saved ${naira(o.discount)}` : ''}`),
      ['dispatch', 'handed_over'].includes(o.status)
        ? el('button', { type: 'button', class: 'add-dish-btn', style: 'width:100%;border-radius:8px;height:32px;font-size:12px;', onclick: () => orderAction(ENDPOINTS.food.confirmOrder(o.reference), 'Thanks! The restaurant has been paid.') }, 'I received this order')
        : null,
      el('div', { class: 'history-actions' },
        el('button', { type: 'button', class: 'add-dish-btn', style: 'flex:1;border-radius:8px;height:32px;font-size:12px;', onclick: () => reorderOrder(o) }, 'Order again'),
        o.status === 'completed' && !o.reviewed
          ? el('button', { type: 'button', class: 'add-dish-btn', style: 'flex:1;border-radius:8px;height:32px;font-size:12px;background:#f59e0b;', onclick: () => openReviewModal(o) }, 'Rate this order')
          : (o.reviewed ? el('span', { style: 'flex:1;font-size:12px;align-self:center;text-align:center;color:var(--text-muted);' }, '\u2605 Reviewed') : null)),
    )));
  } catch (err) {
    list.replaceChildren(el('p', { style: 'font-size:13px;color:var(--danger);' }, err.message));
  }
}

/* Order again: put the dishes of an earlier order back in the cart, skipping what is gone today. */
async function reorderOrder(o) {
  try {
    const re = await authorizedRequest(ENDPOINTS.food.reorder(o.reference));
    const detail = await ensureInfo(re.restaurant_slug);
    const usable = re.lines.filter((l) => l.available && l.item_id);
    if (!detail || !usable.length) return showNotification('None of those dishes are available right now.', 'error');
    const cart = foodCart.getCart();
    if (cart.lines.length && cart.slug !== re.restaurant_slug) {
      if (!window.confirm(`Your cart has dishes from ${cart.vendor}. Start a new cart with ${re.restaurant}?`)) return;
      foodCart.clearCart();
      promo = null;
    }
    for (const l of usable) {
      const item = detail.menu.find((m) => m.id === l.item_id);
      if (!item) continue;
      const wanted = new Set(l.option_ids);
      const options = item.option_groups.flatMap((g) => g.options).filter((x) => wanted.has(x.id)).map((x) => ({ id: x.id, name: x.name, price: x.price_delta }));
      foodCart.addItem({ slug: re.restaurant_slug, name: re.restaurant }, { id: item.id, name: item.name, price: item.price, img: item.image_url || '' }, l.qty, options);
    }
    const skipped = re.lines.length - usable.length;
    if (skipped) showNotification(`${skipped} dish${skipped === 1 ? ' is' : 'es are'} no longer available and was left out.`, 'error');
    closeModal('historyModal');
    openCart();
  } catch (err) {
    showNotification(err.message, 'error');
  }
}

/* Reviews: after an order is completed the customer rates the restaurant and each dish. */
function starInput(initial = 0) {
  let value = initial;
  const wrap = el('span', { class: 'star-input', role: 'radiogroup' });
  const paint = () => wrap.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', i < value));
  for (let i = 1; i <= 5; i += 1) {
    wrap.append(el('button', { type: 'button', 'aria-label': `${i} star${i === 1 ? '' : 's'}`, onclick: () => { value = i; paint(); } }, '\u2605'));
  }
  paint();
  return { node: wrap, get: () => value };
}

function openReviewModal(order) {
  let overlay = document.getElementById('reviewModal');
  if (!overlay) {
    overlay = el('div', { class: 'wallet-modal-overlay', id: 'reviewModal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Rate your order' });
    document.body.append(overlay);
  }
  const main = starInput();
  const comment = el('textarea', { class: 'form-control', maxlength: '500', rows: '3', placeholder: 'Tell others about the food and delivery (optional)', style: 'width:100%;margin:8px 0;' });
  const dishes = [...new Map(order.items.filter((i) => i.menu_item_id).map((i) => [i.menu_item_id, i])).values()]
    .map((i) => ({ item: i, stars: starInput() }));
  const send = el('button', { type: 'button', class: 'btn-primary w-full', onclick: async () => {
    if (!main.get()) return showNotification('Pick 1 to 5 stars for the restaurant.', 'error');
    send.disabled = true;
    try {
      await authorizedRequest(ENDPOINTS.food.review(order.reference), { method: 'POST', body: {
        rating: main.get(), comment: comment.value.trim(),
        dishes: dishes.filter((d) => d.stars.get()).map((d) => ({ item_id: d.item.menu_item_id, rating: d.stars.get() })),
      } });
      closeModal('reviewModal');
      showNotification('Thanks for your review!');
      loadOrderHistory();
    } catch (err) {
      showNotification(err.message, 'error');
      send.disabled = false;
    }
  } }, 'Submit review');
  overlay.replaceChildren(el('div', { class: 'wallet-modal-card' },
    el('div', { class: 'wallet-modal-header' }, el('div', {}, el('h3', {}, order.restaurant), el('p', { class: 'modal-sub' }, 'How was your order?')),
      el('button', { type: 'button', class: 'modal-close-btn', 'aria-label': 'Close', onclick: () => closeModal('reviewModal') }, el('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true' }, 'close'))),
    main.node, comment,
    ...(dishes.length ? [el('div', { style: 'font-weight:800;font-size:13px;margin:6px 0;' }, 'Rate the dishes (optional)')] : []),
    ...dishes.map((d) => el('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;font-size:13px;' }, el('span', {}, d.item.name), d.stars.node)),
    el('div', { style: 'margin-top:12px;' }, send)));
  openModal('reviewModal');
}

async function showReviews(slug, holder) {
  holder.replaceChildren(el('p', { class: 'menu-item-meta' }, 'Loading reviews...'));
  try {
    const rows = await request(ENDPOINTS.food.reviews(slug));
    holder.replaceChildren(...(rows.length
      ? rows.map((r) => el('div', { class: 'review-card' }, el('strong', {}, `${'\u2605'.repeat(r.rating)} ${r.name}`), r.comment ? el('div', {}, r.comment) : null))
      : [el('p', { class: 'menu-item-meta' }, 'No written reviews yet.')]));
  } catch (err) {
    holder.replaceChildren(el('p', { class: 'menu-item-meta' }, err.message));
  }
}

/* Dish choices: sizes, extras, "no pepper". The server checks every rule again when the order is placed. */
function openOptionsModal(r, item, img) {
  const groups = item.option_groups;
  const picked = new Map(groups.map((g) => [g.id, new Set()]));
  let qty = 1;
  const addBtn = document.getElementById('optionsAddBtn');
  const body = document.getElementById('optionsBody');
  document.getElementById('optionsTitle').textContent = item.name;
  document.getElementById('optionsSub').textContent = item.description || r.name;

  const chosen = () => groups.flatMap((g) => g.options.filter((o) => picked.get(g.id).has(o.id)));
  const missing = () => groups.find((g) => g.required && picked.get(g.id).size === 0);
  const unit = () => item.price + chosen().reduce((n, o) => n + o.price_delta, 0);
  const paint = () => {
    document.getElementById('optionsQty').textContent = String(qty);
    const gap = missing();
    addBtn.disabled = Boolean(gap);
    addBtn.textContent = gap ? `Choose ${gap.name.toLowerCase()}` : `Add to cart \u2022 ${naira(unit() * qty)}`;
  };

  body.replaceChildren(...groups.map((g) => {
    const single = g.max_select === 1;
    const hint = g.required ? 'Required' : single ? 'Optional' : `Up to ${g.max_select}`;
    return el('fieldset', { class: 'opt-group' },
      el('legend', {}, g.name, el('small', {}, hint)),
      ...g.options.map((o) => {
        const input = el('input', { type: single && g.required ? 'radio' : 'checkbox', name: `grp${g.id}` });
        input.addEventListener('change', () => {
          const set = picked.get(g.id);
          if (input.checked) {
            if (single) { set.clear(); body.querySelectorAll(`input[name="grp${g.id}"]`).forEach((x) => { if (x !== input) x.checked = false; }); }
            if (set.size >= g.max_select) { input.checked = false; showNotification(`Pick up to ${g.max_select} for ${g.name.toLowerCase()}.`, 'error'); return paint(); }
            set.add(o.id);
          } else {
            set.delete(o.id);
          }
          paint();
        });
        return el('label', { class: 'opt-row' }, input, el('span', {}, o.name), el('span', {}, o.price_delta ? `+${naira(o.price_delta)}` : ''));
      }));
  }));
  document.getElementById('optionsMinus').onclick = () => { qty = Math.max(1, qty - 1); paint(); };
  document.getElementById('optionsPlus').onclick = () => { qty = Math.min(item.max_qty, qty + 1); paint(); };
  addBtn.onclick = () => {
    const options = chosen().map((o) => ({ id: o.id, name: o.name, price: o.price_delta }));
    if (addToCart({ slug: r.slug, name: r.name }, { id: item.id, name: item.name, price: item.price, img }, qty, options)) {
      closeModal('dishOptionsModal');
      showNotification(`${item.name} added to your cart.`);
    }
  };
  paint();
  openModal('dishOptionsModal');
}

/* Table reservations */
function populateReservationSelect() {
  const select = document.getElementById('resRestaurantSelect');
  if (!select) return;
  select.replaceChildren(...restaurants.map((r) => el('option', { value: r.slug }, `${r.name} (${r.address})`)));
  const date = document.getElementById('resDate');
  if (date) {
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    date.min = new Date().toISOString().slice(0, 10);
    date.value = tomorrow;
  }
}

async function handleReservationSubmit(e) {
  e.preventDefault();
  if (!requireLogin()) return;
  const btn = document.getElementById('resSubmitBtn');
  const originalText = btn.textContent;

  btn.innerHTML = `<span class="btn-spinner"></span> Securing Table...`;
  btn.disabled = true;

  const select = document.getElementById('resRestaurantSelect');
  try {
    const res = await authorizedRequest(ENDPOINTS.food.reservations, {
      method: 'POST',
      body: {
        restaurant: select.value,
        date: document.getElementById('resDate').value,
        time: document.getElementById('resTime').value,
        guests: Number(document.getElementById('resGuests').value),
      },
    });
    closeModal('reservationModal');
    showNotification(`Table reserved at ${res.restaurant} for ${res.guests} on ${res.date} at ${res.time}. Ref ${res.reference}`);
  } catch (err) {
    showNotification(err.message || "Failed to connect to API. Please check network.", 'error');
  } finally {
    btn.textContent = originalText;
    btn.disabled = false;
  }
}

async function openReservationsListModal() {
  openModal('reservationsListModal');
  const box = document.getElementById('reservationsListContainer');
  if (!isAuthenticated()) {
    box.replaceChildren(el('p', { style: 'font-size:13px;color:var(--text-muted);' }, 'Sign in to see your reservations.'));
    return;
  }
  try {
    const rows = await authorizedRequest(ENDPOINTS.food.reservations);
    if (!rows.length) {
      box.replaceChildren(el('p', { style: 'font-size:13px;color:var(--text-muted);' }, 'No reservations yet.'));
      return;
    }
    box.replaceChildren(...rows.map((r) => el('div', { class: 'history-card', style: 'background: var(--surface-gray); padding: 12px; border-radius: 12px; border: 1px solid var(--border-color);' },
      el('div', { style: 'display:flex;justify-content:space-between;font-weight:700;font-size:13px;' }, el('span', {}, r.restaurant), el('span', {}, r.status_label)),
      el('p', { style: 'font-size:11px;color:var(--text-muted);margin:4px 0 8px;' }, `${r.date} at ${r.time} \u2022 ${r.guests} guest${r.guests === 1 ? '' : 's'} \u2022 ${r.reference}`),
      r.status === 'confirmed'
        ? el('button', { type: 'button', class: 'add-dish-btn', style: 'width:100%;border-radius:8px;height:32px;font-size:12px;', onclick: async () => {
          try { await authorizedRequest(ENDPOINTS.food.cancelReservation(r.reference), { method: 'POST' }); } catch (err) { showNotification(err.message, 'error'); }
          openReservationsListModal();
        } }, 'Cancel reservation')
        : null,
    )));
  } catch (err) {
    box.replaceChildren(el('p', { style: 'font-size:13px;color:var(--danger);' }, err.message));
  }
}

/* Search Bar Filter */
// Orderable vendors are few, so they are filtered right here. The directory can be huge, so its filters go to the server.
function vendorCards() {
  return document.querySelectorAll('.restaurant-option-card:not(.directory-restaurant-card)');
}

function handleFilterSearch() {
  const raw = document.getElementById('foodSearchInput').value;
  const q = raw.toLowerCase();
  vendorCards().forEach((card) => {
    card.style.display = card.textContent.toLowerCase().includes(q) ? 'flex' : 'none';
  });
  dir.q = raw.trim();
  updateVisibleCounts();
  reloadDirectorySoon(350); // wait for a pause in typing
}

function switchVendorCategory(category, btnElement) {
  document.querySelectorAll('.service-mode-toggle .mode-btn').forEach(btn => {
    btn.classList.remove('active');
    btn.setAttribute('aria-selected', 'false');
  });
  btnElement.classList.add('active');
  btnElement.setAttribute('aria-selected', 'true');

  vendorCards().forEach((card) => {
    card.style.display = category === 'all' || card.dataset.category === category ? 'flex' : 'none';
  });
  dir.category = category;
  updateVisibleCounts();
  reloadDirectorySoon();
}

function filterByCuisine(cuisine, chipElement) {
  document.querySelectorAll('.cuisine-filter-bar .cuisine-chip').forEach(c => c.classList.remove('active'));
  chipElement.classList.add('active');

  vendorCards().forEach((card) => {
    const categories = card.dataset.cuisine.split(' ');
    card.style.display = cuisine === 'all' || categories.includes(cuisine) ? 'flex' : 'none';
  });
  dir.chip = cuisine;
  updateVisibleCounts();
  reloadDirectorySoon();
}

function toggleAiWidget() {
  const widget = document.getElementById('aiFloatingWidget');
  if (widget) widget.classList.toggle('expanded');
}

function quickAiOrder() {
  // "Surprise me": open a random open restaurant's menu.
  const open = restaurants.filter((r) => r.open_now);
  if (!open.length) return showNotification('No restaurants are open right now.', 'error');
  openFullVendorMenu(open[Math.floor(Math.random() * open.length)].slug);
}

async function handleVendorRegistration(event) {
  event.preventDefault();
  if (!requireLogin()) return;
  const btn = document.getElementById('vendorSubmitBtn');
  btn.disabled = true;
  try {
    await authorizedRequest(ENDPOINTS.food.vendor.register, {
      method: 'POST',
      body: {
        name: document.getElementById('vendorStoreName').value.trim(),
        category: document.getElementById('vendorCategorySelect').value,
        address: document.getElementById('vendorAddress').value.trim(),
        phone: document.getElementById('vendorPhone').value.trim(),
      },
    });
    window.location.href = 'food-vendor-dashboard.html';
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      window.location.href = 'food-vendor-dashboard.html'; // already a vendor: just go to the dashboard
      return;
    }
    showNotification(err.message || 'Could not submit your application.', 'error');
    btn.disabled = false;
  }
}

/* Menu (loaded per restaurant from the API) */
/** "About 12 min away by road": shown above the menu when we know where the person is and where the restaurant is. */
async function showDeliveryEstimate(restaurant, menuList) {
  if (!userPos || restaurant.latitude == null || !isAuthenticated()) return;
  try {
    const params = new URLSearchParams({ lat: userPos.lat, lng: userPos.lng });
    const estimate = await authorizedRequest(`${ENDPOINTS.food.deliveryEstimate(restaurant.slug)}?${params}`);
    if (document.getElementById('fullMenuVendorName').textContent !== restaurant.name) return; // they opened another menu meanwhile
    const how = estimate.source === 'road' ? 'by road' : '(estimate)';
    const text = estimate.minutes ? `About ${estimate.minutes} min away ${how}, ${estimate.distance_km} km` : 'You are right next to this restaurant';
    menuList.before(el('p', { id: 'fullMenuEta', style: 'font-size:12px;font-weight:600;color:var(--text-muted);margin:0 0 10px;' }, text));
  } catch {
    /* the menu is fine without an estimate */
  }
}

function menuRow(r, item) {
  const img = item.image_url || CATEGORY_IMG[r.category] || CATEGORY_IMG.buka;
  const meta = [
    item.rating ? `\u2605 ${item.rating} (${item.rating_count})` : null,
    item.prep_minutes ? `~${item.prep_minutes} min extra` : null,
    item.option_groups.length ? 'Customisable' : null,
  ].filter(Boolean).join(' \u00B7 ');
  return el('div', { class: `menu-list-item${item.sold_out ? ' sold-out' : ''}` },
    item.video_url
      ? el('video', { src: item.video_url, controls: '', playsinline: '', preload: 'metadata', class: 'menu-item-thumb', 'aria-label': `${item.name} video` })
      : el('img', { src: img, alt: item.name, class: 'menu-item-thumb' }),
    el('div', { class: 'menu-item-info' }, el('h4', {}, item.name),
      item.description ? el('div', { class: 'menu-item-desc' }, item.description) : null,
      el('span', { class: 'price' }, naira(item.price)),
      item.sold_out ? el('div', { class: 'menu-item-meta sold-out-tag' }, 'Sold out today') : (meta ? el('div', { class: 'menu-item-meta' }, meta) : null)),
    el('button', {
      type: 'button', class: 'add-dish-btn', 'aria-label': `Add ${item.name}`, ...(item.sold_out ? { disabled: '' } : {}),
      onclick: () => {
        if (!r.is_open) return showNotification(`${r.name} isn't accepting orders right now.`, 'error');
        if (!r.open_now && !r.accepts_preorders) return showNotification(`${r.name} is closed right now.`, 'error');
        // Dishes with choices ask first; plain dishes go straight in. Either way the customer stays in the menu.
        if (item.option_groups.length) return openOptionsModal(r, item, img);
        if (addToCart({ slug: r.slug, name: r.name }, { id: item.id, name: item.name, price: item.price, img })) {
          showNotification(`${item.name} added to your cart.`);
        }
      },
    }, el('span', { class: 'material-symbols-outlined', style: 'font-size: 18px;', 'aria-hidden': 'true' }, 'add')),
  );
}

function menuHeader(r) {
  const reviewsBox = el('div', {});
  const lines = [
    el('div', {},
      r.rating ? el('strong', {}, `\u2605 ${r.rating}`) : el('strong', {}, 'New'),
      r.review_count ? ` (${r.review_count} review${r.review_count === 1 ? '' : 's'}) ` : ' ',
      r.review_count ? el('button', { type: 'button', class: 'menu-link-btn', onclick: () => showReviews(r.slug, reviewsBox) }, 'Read reviews') : null),
    el('div', {}, `${r.eta_min}-${r.eta_max} min \u2022 ${naira(r.delivery_fee)} delivery`
      + (r.free_delivery_over != null ? ` (free over ${naira(r.free_delivery_over)})` : '')
      + (r.min_order > 0 ? ` \u2022 min order ${naira(r.min_order)}` : '')),
    r.hours_today ? el('div', {}, `Hours today: ${r.hours_today}`) : null,
    !r.open_now ? el('div', { class: 'closed-note' }, r.accepts_preorders
      ? 'Closed right now. You can pre-order for later.' : 'Closed right now.') : null,
    reviewsBox,
  ];
  return el('div', { class: 'menu-info' }, ...lines.filter(Boolean));
}

async function openFullVendorMenu(slug) {
  document.getElementById('fullMenuEta')?.remove();
  document.getElementById('menuInfoBox')?.remove();
  const menuList = document.getElementById('fullMenuList');
  menuList.replaceChildren(el('p', { style: 'text-align:center;color:var(--text-muted);font-size:13px;padding:20px;' }, 'Loading menu...'));
  document.getElementById('fullMenuVendorName').textContent = restaurants.find((r) => r.slug === slug)?.name || 'Vendor Menu';
  openModal('fullMenuModal');

  try {
    const r = await request(ENDPOINTS.food.restaurant(slug));
    infoCache.set(slug, r);
    document.getElementById('fullMenuVendorName').textContent = r.name;
    const header = menuHeader(r);
    header.id = 'menuInfoBox';
    menuList.before(header);
    showDeliveryEstimate(r, menuList); // in the background: never delay the menu
    if (!r.menu.length) {
      menuList.replaceChildren(el('p', { style: 'text-align:center;color:var(--text-muted);font-size:13px;padding:20px;' }, 'No menu items available yet.'));
      return;
    }
    const byId = new Map(r.menu.map((m) => [m.id, m]));
    const popular = (r.popular || []).map((id) => byId.get(id)).filter((m) => m && !m.sold_out);
    const sections = new Map(); // section name -> dishes, in menu order
    for (const m of r.menu) {
      const name = m.category || 'Menu';
      if (!sections.has(name)) sections.set(name, []);
      sections.get(name).push(m);
    }
    const nodes = [];
    if (popular.length) nodes.push(el('h4', { class: 'menu-section-title' }, '\uD83D\uDD25 Popular'), ...popular.map((m) => menuRow(r, m)));
    for (const [name, dishes] of sections) {
      if (sections.size > 1 || popular.length) nodes.push(el('h4', { class: 'menu-section-title' }, name));
      nodes.push(...dishes.map((m) => menuRow(r, m)));
    }
    menuList.replaceChildren(...nodes);
  } catch (err) {
    menuList.replaceChildren(el('p', { style: 'text-align:center;color:var(--danger);font-size:13px;padding:20px;' }, err.message));
  }
}

/* On Document Ready */
document.addEventListener('DOMContentLoaded', () => {
  foodCart.restoreCart();
  fetchRealVendorData();
  loadActiveOrder();
});

window.addEventListener('online', () => { isOnline = true; });
window.addEventListener('offline', () => { isOnline = false; });

/* The page calls these from inline onclick="..." attributes, so they must be on window now that this is a module. */
Object.assign(window, {
  openModal, closeModal, toggleDropdown, confirmOrderCheckout, openCartFromMenu, addMoreFromCart, clearFoodCart, handleReservationSubmit,
  openReservationsListModal, handleFilterSearch, switchVendorCategory, filterByCuisine, toggleAiWidget,
  quickAiOrder, handleVendorRegistration, openDishModal, openFullVendorMenu, fetchRealVendorData, toggleQuick,
});
