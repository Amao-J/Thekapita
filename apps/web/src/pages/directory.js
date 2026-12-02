/* ==========================================================================
   DIRECTORY
   Public browsing needs no account. Reviews, bookmarks, reports, submitting a listing and "My Biz"
   need sign-in (we send people to auth.html?next=directories.html and bring them back).
   Notifications and billing are still UI-only: there is no backend for them yet.
   ========================================================================== */
import { authorizedRequest, isAuthenticated } from '../state/session.js';
import { ApiError, request } from '../api/client.js';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { $, closeModal, errorMessage, h, openModal, setText, toast } from '../ui/dom.js';
import { currentPosition, geocode, hasCoords } from '../ui/map.js';
import { uploadPhoto } from '../ui/image.js';
import { photoCreditTag } from '../ui/photoCredit.js';
import { describeRoute, getRoadRoute } from '../ui/route.js';
import { getReadNotificationIds, saveReadNotificationIds } from '../state/notificationRead.js';

const state = {
  category: 'All',        // 'All' | 'Businesses' | 'Government' | 'Schools' | 'Hospitals' (labels the page already uses)
  view: 'grid',
  mode: 'explore',        // explore | bookmarks | dashboard
  listings: [],
  bookmarks: new Set(),
  pos: null,              // {lat, lng}
  query: '',
  selected: null,         // listing open in the detail modal
  rating: 0,
  transit: 'drive',
  route: null,
  searchTimer: null,
  loadToken: 0,
  hasMore: false,         // the last page was full, so there may be more
  loadingMore: false,
};

const PAGE_SIZE = 60;
const NOTIFICATION_READ_KEY = 'kapita.notifications.directory.read.v1';

const SPEED_KMH = { drive: 30, transit: 20, walk: 5 }; // rough city averages for a straight-line estimate

function requireLogin() {
  if (isAuthenticated()) return true;
  window.location.href = 'auth.html?next=directories.html';
  return false;
}

function initials(name) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
}

/* ---------- loading & rendering ---------- */

/** Load the first page (append = false) or the next page of the current filter (append = true). */
async function loadListings(append = false) {
  const token = ++state.loadToken; // ignore answers that arrive after a newer request
  const grid = $('directoryGrid');
  if (append) {
    state.loadingMore = true;
    $('loadMoreBtn').disabled = true;
  } else {
    state.hasMore = false;
    grid.replaceChildren(h('p', { style: 'padding:24px;color:#64748b;font-size:13px;' }, 'Loading listings...'));
    paintLoadMore();
  }
  try {
    let rows;
    if (state.mode === 'bookmarks') {
      if (!requireLogin()) return;
      rows = await authorizedRequest(ENDPOINTS.directory.bookmarks);
      state.hasMore = false;
    } else {
      const params = new URLSearchParams({ limit: PAGE_SIZE, offset: append ? state.listings.length : 0 });
      if (state.category !== 'All') params.set('category', state.category.toLowerCase());
      if (state.query) params.set('q', state.query);
      if (state.pos) { params.set('lat', state.pos.lat); params.set('lng', state.pos.lng); }
      rows = await request(`${ENDPOINTS.directory.listings}?${params}`);
      state.hasMore = rows.length === PAGE_SIZE;
    }
    if (token !== state.loadToken) return;
    if (append) {
      const have = new Set(state.listings.map((l) => l.id));
      state.listings = state.listings.concat(rows.filter((l) => !have.has(l.id)));
    } else {
      state.listings = rows;
    }
    renderGrid();
    fillReportSelect();
  } catch (err) {
    if (token !== state.loadToken) return;
    if (append) toast(errorMessage(err, 'Could not load more listings.'), 'error');
    else grid.replaceChildren(h('p', { role: 'alert', style: 'padding:24px;color:#b91c1c;font-size:13px;' }, errorMessage(err, 'Could not load the directory.')));
  } finally {
    if (token === state.loadToken) {
      state.loadingMore = false;
      paintLoadMore();
    }
  }
}

function paintLoadMore() {
  const btn = $('loadMoreBtn');
  btn.hidden = !state.hasMore;
  btn.disabled = state.loadingMore;
  btn.textContent = state.loadingMore ? 'Loading...' : 'Show more';
}

/** Licences such as OpenStreetMap's require a visible credit for imported data. */
function paintAttribution() {
  const credits = [...new Set(state.listings.map((l) => l.attribution).filter(Boolean))];
  const note = $('directoryAttribution');
  note.hidden = credits.length === 0;
  note.textContent = credits.length ? `Some listings: ${credits.join('; ')}` : '';
}

function renderGrid(rows = state.listings) {
  const grid = $('directoryGrid');
  grid.classList.toggle('list-view', state.view === 'list');
  if (!rows.length) {
    grid.replaceChildren(h('p', { style: 'padding:24px;color:#64748b;font-size:13px;' },
      state.mode === 'bookmarks' ? 'You have not saved any listings yet.' : 'No listings match yet.'));
    return;
  }
  grid.replaceChildren(...rows.map(card));
  paintAttribution();
  paintLoadMore();
}

function card(l) {
  const saved = state.bookmarks.has(l.id);
  const logo = h('div', { class: 'entity-logo-box' },
    l.image_url
      ? h('img', {
        src: l.image_url, alt: `${l.name} photo`, loading: 'lazy',
        style: 'width:100%;height:100%;object-fit:cover;border-radius:inherit;',
      })
      : initials(l.name));
  if (l.image_url && l.image_credit) {
    logo.style.position = 'relative'; // the "© Google" tag sits on the picture
    logo.append(photoCreditTag(l.image_credit));
  }
  return h('article', { class: 'directory-card entity-card' + (l.tier === 'sponsored' ? ' sponsored' : '') },
    h('div', { class: 'entity-header' },
      logo,
      h('div', {},
        h('h3', { class: 'entity-name' }, l.name, l.is_verified ? h('span', { class: 'material-symbols-outlined', title: 'Verified', style: 'font-size:16px;color:#008a57;vertical-align:middle;margin-left:4px;' }, 'verified') : null),
        h('span', { class: 'entity-category' }, l.category_label),
      ),
    ),
    h('p', { class: 'entity-address' }, l.address),
    h('p', { class: 'entity-meta', style: 'font-size:12px;color:#64748b;' },
      l.rating !== null ? `\u2605 ${l.rating} (${l.review_count})` : 'No reviews yet',
      l.distance_km !== null ? ` \u2022 ${l.distance_km} km away` : '',
      l.tier === 'sponsored' ? ' \u2022 Sponsored' : '',
    ),
    h('div', { class: 'entity-actions', style: 'display:flex;gap:8px;margin-top:10px;' },
      h('button', { type: 'button', class: 'btn-submit-primary', onclick: () => openDetail(l.id) }, 'Details'),
      h('button', { type: 'button', class: 'btn-submit-primary', style: 'background:transparent;border:2px solid var(--border-color);color:var(--black);', onclick: () => openRoute(l) }, 'Directions'),
      h('button', {
        type: 'button', class: 'icon-btn', 'aria-label': saved ? `Remove ${l.name} from saved` : `Save ${l.name}`, 'aria-pressed': String(saved),
        onclick: () => toggleBookmark(l),
      }, h('span', { class: 'material-symbols-outlined', style: saved ? "font-variation-settings:'FILL' 1;" : '' }, 'bookmark')),
    ),
  );
}

/* ---------- filters, search ---------- */

function setCategoryFilter(category, btn) {
  state.category = category;
  document.querySelectorAll('.cat-pill').forEach((b) => b.classList.toggle('active', b === btn));
  setText('aiParsedText', '');
  $('aiParsedFeedback').style.display = 'none';
  loadListings();
}

function setDirectoryView(view) {
  state.view = view;
  $('gridViewBtn').classList.toggle('active', view === 'grid');
  $('listViewBtn').classList.toggle('active', view === 'list');
  renderGrid();
}

function handleSearchKeyup(event) {
  if (event.key === 'Enter') return executeAISearch();
  clearTimeout(state.searchTimer);
  state.searchTimer = setTimeout(() => {
    state.query = $('directorySearchInput').value.trim();
    $('aiParsedFeedback').style.display = 'none';
    loadListings();
  }, 300);
}

/** "AI Search" is a keyword parser on the server today (category words + free text), not an LLM. */
async function executeAISearch() {
  const q = $('directorySearchInput').value.trim();
  if (!q) return toast('Type what you are looking for, e.g. "hospital in Ikeja".');
  clearTimeout(state.searchTimer);
  try {
    const params = new URLSearchParams({ q });
    if (state.pos) { params.set('lat', state.pos.lat); params.set('lng', state.pos.lng); }
    const res = await request(`${ENDPOINTS.directory.search}?${params}`);
    state.mode = 'explore';
    state.listings = res.results;
    state.hasMore = false; // search answers are one ranked page
    const bits = [];
    if (res.intent.category) bits.push(`category: ${res.intent.category}`);
    if (res.intent.keywords.length) bits.push(`keywords: ${res.intent.keywords.join(', ')}`);
    setText('aiParsedText', `Understood ${bits.join(' \u2022 ') || 'your search as plain text'}`);
    $('aiParsedFeedback').style.display = '';
    renderGrid();
  } catch (err) {
    toast(errorMessage(err), 'error');
  }
}

async function detectUserLocation() {
  setText('currentLocationLabel', 'Locating...');
  const pos = await currentPosition();
  if (!pos) {
    setText('currentLocationLabel', 'Location unavailable');
    return toast('Could not get your location. Check browser permissions.', 'error');
  }
  state.pos = pos;
  setText('currentLocationLabel', 'Near you');
  loadListings(); // server sorts sponsored first, then nearest
}

/* ---------- detail, reviews, bookmarks ---------- */

async function openDetail(id) {
  try {
    const l = await (isAuthenticated()
      ? authorizedRequest(ENDPOINTS.directory.listing(id))
      : request(ENDPOINTS.directory.listing(id)));
    state.selected = l;
    state.rating = 0;
    setText('modalLogo', initials(l.name));
    setText('modalTitle', l.name);
    setText('modalCategory', l.category_label);
    const photo = $('modalImage');
    if (l.image_url) photo.src = l.image_url;
    else photo.removeAttribute('src'); // src="" would make some browsers re-request the page itself
    photo.alt = l.image_url ? `${l.name} photo` : '';
    photo.hidden = !l.image_url;
    let video = $('modalVideo');
    if (!video) {
      video = h('video', { id: 'modalVideo', controls: '', playsinline: '', preload: 'metadata', class: 'detail-modal-image' });
      photo.after(video);
    }
    if (l.video_url) {
      video.src = l.video_url;
      video.hidden = false;
    } else {
      video.pause();
      video.removeAttribute('src');
      video.hidden = true;
    }
    // Google photos must say so, in words, right under the picture.
    let credit = $('modalImageCredit');
    if (!credit) {
      credit = h('p', { id: 'modalImageCredit', style: 'margin:6px 0 0;font-size:12px;font-weight:700;color:#475569;' });
      photo.after(credit);
    }
    credit.textContent = l.image_url ? l.image_credit || '' : '';
    credit.hidden = !(l.image_url && l.image_credit);
    $('modalImageUploadForm').hidden = !l.can_upload_image;
    $('modalImageRemoveBtn').hidden = !(l.can_upload_image && l.image_url && !l.image_credit); // a Google photo is not ours to delete
    $('modalImageInput').value = '';
    $('modalVerifiedBanner').hidden = !l.is_verified; // only listings staff have verified may claim it
    setText('modalAddress', l.address);
    setText('modalPhone', l.phone || 'Phone not listed');
    setText('modalHours', l.hours || 'Hours not provided');
    setText('modalAttribution', l.attribution || '');
    $('modalAttribution').hidden = !l.attribution;
    $('modalServices').replaceChildren(...l.services.map((s) => h('span', { class: 'stat-badge badge-emerald' }, s)));
    $('reviewCommentInput').value = '';
    paintStars(0);
    $('modalReviewsList').replaceChildren(...(l.reviews.length
      ? l.reviews.map((r) => h('div', { class: 'review-item', style: 'padding:8px 0;border-bottom:1px solid var(--border-color);' },
        h('strong', {}, r.author), ` \u2014 ${'\u2605'.repeat(r.rating)}${'\u2606'.repeat(5 - r.rating)}`,
        r.comment ? h('p', { style: 'font-size:12px;color:#475569;margin-top:2px;' }, r.comment) : null))
      : [h('p', { style: 'font-size:12px;color:#64748b;' }, 'No reviews yet. Be the first.')]));
    openModal('detailModal');
  } catch (err) {
    toast(errorMessage(err), 'error');
  }
}

function paintStars(n) {
  document.querySelectorAll('#starRatingRow .material-symbols-outlined').forEach((star, i) => {
    star.classList.toggle('selected', i < n);
  });
}

function setRating(n) {
  state.rating = n;
  paintStars(n);
}

async function submitReview() {
  if (!requireLogin() || !state.selected) return;
  if (!state.rating) return toast('Tap the stars to choose a rating first.', 'error');
  try {
    await authorizedRequest(ENDPOINTS.directory.reviews(state.selected.id), {
      method: 'POST',
      body: { rating: state.rating, comment: $('reviewCommentInput').value.trim() },
    });
    toast('Review posted. Thank you!', 'success');
    await openDetail(state.selected.id);
    loadListings();
  } catch (err) {
    toast(errorMessage(err), 'error');
  }
}

async function loadBookmarks() {
  if (!isAuthenticated()) return;
  try {
    const rows = await authorizedRequest(ENDPOINTS.directory.bookmarks);
    state.bookmarks = new Set(rows.map((r) => r.id));
    renderGrid();
  } catch { /* bookmarks are a nicety; the page works without them */ }
}

async function toggleBookmark(listing) {
  if (!requireLogin()) return;
  try {
    const { bookmarked } = await authorizedRequest(ENDPOINTS.directory.bookmark(listing.id), { method: 'POST' });
    if (bookmarked) state.bookmarks.add(listing.id); else state.bookmarks.delete(listing.id);
    if (state.mode === 'bookmarks' && !bookmarked) state.listings = state.listings.filter((l) => l.id !== listing.id);
    renderGrid();
  } catch (err) {
    toast(errorMessage(err), 'error');
  }
}

/* ---------- directions (straight-line estimate + hand-off to a maps app) ---------- */

function haversineKm(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(x));
}

async function openRoute(listing) {
  state.route = listing;
  setText('routeModalTitle', `Directions to ${listing.name}`);
  setText('routeCurrentLocDisplay', state.pos ? 'Your current location' : 'Location not shared');
  openModal('routeModal');
  if (!state.pos) state.pos = await currentPosition();
  setText('routeCurrentLocDisplay', state.pos ? 'Your current location' : 'Location not shared');
  paintRoute();
}

function setTransitMode(mode) {
  state.transit = mode;
  paintRoute();
}

let routeToken = 0;

async function paintRoute() {
  for (const [id, mode] of [['modeDrive', 'drive'], ['modeTransit', 'transit'], ['modeWalk', 'walk']]) {
    $(id)?.classList.toggle('active', state.transit === mode);
  }
  const l = state.route;
  if (!l) return;
  const dest = hasCoords(l.latitude, l.longitude) ? { lat: l.latitude, lng: l.longitude } : null;
  const token = ++routeToken; // the newest request wins; older answers are dropped
  if (state.pos && dest) {
    const km = haversineKm(state.pos, dest);
    const mins = Math.max(1, Math.round((km / SPEED_KMH[state.transit]) * 60));
    setText('routeDistanceTime', `~${mins} min (${km.toFixed(1)} km straight line, estimate)`);
    if (state.transit === 'drive') {
      // Driving gets a real road route (with traffic when the backend has it). Walking/transit stay estimates.
      const road = await getRoadRoute(state.pos, dest);
      if (token === routeToken && state.transit === 'drive' && road) setText('routeDistanceTime', describeRoute(road));
    }
  } else {
    setText('routeDistanceTime', dest ? 'Share your location for an estimate' : 'No map position for this listing yet');
  }
  $('turnByTurnList').replaceChildren(h('div', {}, `Head to ${l.address}. Tap "Open in Maps" for turn-by-turn road directions.`));
}

function launchExternalMaps() {
  const l = state.route;
  if (!l) return;
  const destination = hasCoords(l.latitude, l.longitude) ? `${l.latitude},${l.longitude}` : `${l.name}, ${l.address}`;
  const url = new URL('https://www.google.com/maps/dir/');
  url.searchParams.set('api', '1');
  url.searchParams.set('destination', destination);
  url.searchParams.set('travelmode', { drive: 'driving', transit: 'transit', walk: 'walking' }[state.transit]);
  window.open(url, '_blank', 'noopener');
}

/* ---------- submit a listing / report ---------- */

async function handleBusinessSubmit(event) {
  event.preventDefault();
  if (!requireLogin()) return;
  const button = event.target.querySelector('button[type="submit"]');
  if (button) button.disabled = true;
  try {
    const address = $('newAddress').value.trim();
    const where = await geocode(address); // best effort: lets listings sort by distance
    const listing = await authorizedRequest(ENDPOINTS.directory.listings, {
      method: 'POST',
      body: {
        name: $('newEntityName').value.trim(),
        category: $('newCategory').value.toLowerCase(),
        phone: $('newPhone').value.trim(),
        address,
        tier: $('newTier').value,
        latitude: where?.lat ?? null,
        longitude: where?.lng ?? null,
      },
    });
    const image = $('newListingImage').files?.[0];
    if (image) {
      try {
        await uploadListingImage(listing.id, image);
      } catch (err) {
        closeModal('addBusinessModal');
        event.target.reset();
        toast(`Your listing was submitted, but its photo could not be uploaded: ${errorMessage(err)}`, 'error');
        if (state.mode === 'dashboard') loadMyListings();
        return;
      }
    }
    closeModal('addBusinessModal');
    event.target.reset();
    toast(image
      ? 'Your listing and photo were submitted.'
      : listing.status === 'approved' ? 'Your listing is live.' : 'Submitted! Your listing will appear once our team reviews it.',
    'success');
    if (listing.status === 'approved') loadListings();
    if (state.mode === 'dashboard') loadMyListings();
  } catch (err) {
    toast(errorMessage(err), 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

/** Shrinks the photo on the device, uploads it straight to storage, then asks the server to verify and save it. */
function uploadListingImage(listingId, image) {
  return uploadPhoto(image, {
    issue: (spec) => authorizedRequest(ENDPOINTS.directory.listingImageUploadUrl(listingId), { method: 'POST', body: spec }),
    confirm: (key) => authorizedRequest(ENDPOINTS.directory.listingImage(listingId), { method: 'POST', body: { key } }),
  });
}

async function removeSelectedListingImage() {
  if (!requireLogin() || !state.selected) return;
  try {
    await authorizedRequest(ENDPOINTS.directory.listingImage(state.selected.id), { method: 'DELETE' });
    toast('Listing photo removed.', 'success');
    await openDetail(state.selected.id);
    loadListings();
  } catch (err) {
    toast(errorMessage(err), 'error');
  }
}

async function uploadSelectedListingImage(event) {
  event.preventDefault();
  if (!requireLogin() || !state.selected) return;
  const file = $('modalImageInput').files?.[0];
  if (!file) return toast('Choose a photo to upload.', 'error');
  const button = event.target.querySelector('button[type="submit"]');
  if (button) { button.disabled = true; button.textContent = 'Uploading...'; }
  try {
    await uploadListingImage(state.selected.id, file);
    toast('Listing photo uploaded.', 'success');
    await openDetail(state.selected.id);
    loadListings();
  } catch (err) {
    toast(errorMessage(err), 'error');
  } finally {
    if (button) { button.disabled = false; button.textContent = 'Upload photo'; }
  }
}

function fillReportSelect() {
  const select = $('reportEntitySelect');
  if (!select) return;
  select.replaceChildren(...state.listings.map((l) => h('option', { value: String(l.id) }, l.name)));
}

async function submitReport() {
  if (!requireLogin()) return;
  const listingId = Number($('reportEntitySelect').value);
  if (!listingId) return toast('Pick the listing you want to report.', 'error');
  try {
    await authorizedRequest(ENDPOINTS.directory.reports, {
      method: 'POST',
      body: { listing_id: listingId, issue_type: $('reportIssueType').value, notes: $('reportNotes').value.trim() },
    });
    closeModal('reportModal');
    $('reportNotes').value = '';
    toast('Report received. Thanks for helping keep the directory accurate.', 'success');
  } catch (err) {
    toast(errorMessage(err), 'error');
  }
}

/* ---------- tabs / My Biz ---------- */

async function switchNavMode(mode, btn) {
  state.mode = mode;
  document.querySelectorAll('.market-nav-btn').forEach((b) => b.classList.toggle('active', b === btn));
  $('exploreSection').classList.toggle('hidden', mode === 'dashboard');
  $('dashboardSection').classList.toggle('hidden', mode !== 'dashboard');
  if (mode === 'dashboard') return loadMyListings();
  loadListings();
}

async function loadMyListings() {
  const body = $('myListingsBody');
  if (!isAuthenticated()) {
    body.textContent = 'Sign in to see the listings you submitted.';
    return;
  }
  try {
    const rows = await authorizedRequest(ENDPOINTS.directory.mine);
    body.replaceChildren(...(rows.length
      ? rows.map((l) => h('div', { style: 'display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px solid var(--border-color);' },
        h('span', {}, h('strong', {}, l.name), ` \u2022 ${l.category_label}`),
        h('span', {}, `${l.status_label} \u2022 ${l.review_count} review${l.review_count === 1 ? '' : 's'} \u2022 ${l.bookmark_count} saved`)))
      : [h('span', {}, 'You have not submitted a listing yet. Use "Add Listing" at the top.')]));
  } catch (err) {
    body.textContent = err instanceof ApiError ? err.message : 'Could not load your listings.';
  }
}

/* ---------- UI-only pieces (no backend yet) ---------- */

function toggleNotifDropdown() {
  $('notifDropdown').classList.toggle('active');
}

function refreshNotifBadge() {
  const items = Array.from(document.querySelectorAll('#notifDropdown .notif-item'));
  const unread = items.filter((item) => !item.classList.contains('read')).length;
  const badge = $('notifBadge');
  if (badge) {
    badge.textContent = String(unread);
    badge.style.display = unread ? '' : 'none';
  }
  const markAll = document.querySelector('#notifDropdown .notif-header button');
  if (markAll) markAll.hidden = unread === 0;
}

function markNotificationRead(id) {
  const dropdown = $('notifDropdown');
  const item = $(id);
  if (!dropdown || !item || !dropdown.contains(item)) return;
  const ids = getReadNotificationIds(NOTIFICATION_READ_KEY);
  ids.add(item.id);
  saveReadNotificationIds(NOTIFICATION_READ_KEY, ids);
  item.classList.add('read');
  refreshNotifBadge();
}

function markAllNotificationsRead() {
  const items = Array.from(document.querySelectorAll('#notifDropdown .notif-item'));
  const ids = getReadNotificationIds(NOTIFICATION_READ_KEY);
  items.forEach((item) => {
    ids.add(item.id);
    item.classList.add('read');
  });
  saveReadNotificationIds(NOTIFICATION_READ_KEY, ids);
  refreshNotifBadge();
}

function restoreNotificationReadState() {
  const ids = getReadNotificationIds(NOTIFICATION_READ_KEY);
  document.querySelectorAll('#notifDropdown .notif-item').forEach((item) => {
    item.classList.toggle('read', ids.has(item.id));
  });
  refreshNotifBadge();
}

function saveBillingSettings() {
  closeModal('billingModal');
  toast('Billing is not live yet, so nothing was changed.');
}

Object.assign(window, {
  openModal, closeModal, setCategoryFilter, setDirectoryView, handleSearchKeyup, executeAISearch,
  detectUserLocation, setRating, submitReview, setTransitMode, launchExternalMaps,
  handleBusinessSubmit, submitReport, switchNavMode, toggleNotifDropdown,
  markNotificationRead, markAllNotificationsRead, saveBillingSettings, uploadSelectedListingImage,
  removeSelectedListingImage,
});

$('aiParsedFeedback').style.display = 'none';
$('loadMoreBtn').addEventListener('click', () => loadListings(true));
restoreNotificationReadState();
loadListings();
loadBookmarks();
