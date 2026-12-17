/* ==========================================================================
   THEKAPITA MARKETPLACE ENGINE (WITH REAL NETWORK FEEDBACK & API INTEGRATION)
   ========================================================================== */
import { addItem, lineKey, qtyOfProduct, subscribe as cartSubscribe, clearCart as clearCartState, getItems, getTotal, removeItem as removeCartItem, setQty } from '../state/cart.js';
import { request, ApiError } from '../api/client.js';
import { authorizedRequest, isAuthenticated } from '../state/session.js';
import { withPin } from '../state/security.js';
import { showToast } from './app.js';
import { refreshBalance, getBalanceDisplay } from '../state/ledger.js';

let currentCategory = 'all';
let currentSort = 'featured';
let checkoutKey = null; // Idempotency-Key for the current cart state
let products = [];
let wishlist = new Set();
let selectedProduct = null;
let dropdownCategoryKeys = new Set();
let selectedOptions = {}; // the buyer's choices on the open product page, e.g. { Size: 'M' }
let currentView = 'browse';
let historyIndex = 0; // how many views we have pushed on the browser history in this visit (0 = none)
const VIEW_HASHES = new Set(['cart', 'orders', 'wishlist']);

try {
  wishlist = new Set(JSON.parse(localStorage.getItem('kapita.market.wishlist') || '[]').map(String));
} catch {
  wishlist = new Set();
}

// Seller-supplied text goes into innerHTML, so escape it.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let onlyVerified = false;

function setHtml(element, markup) {
  // eslint-disable-next-line no-restricted-properties -- Marketplace data is escaped before dynamic templates are rendered.
  element.innerHTML = markup;
}

/** "Size: M · Color: Red" for a cart line / order line; '' when nothing was chosen. */
const optionsLabel = (options) => Object.entries(options || {}).map(([name, value]) => `${name}: ${value}`).join(' · ');
const hasOptions = (product) => Array.isArray(product?.attributes) && product.attributes.length > 0;
const maxQtyFor = (product) => (product ? Math.min(Number(product.stock) || 50, 50) : 50);

function sizeChartTable(chart) {
  return `
    <div class="sizechart-scroll"><table class="sizechart-table">
      <thead><tr>${chart.columns.map((c) => `<th scope="col">${esc(c)}</th>`).join('')}</tr></thead>
      <tbody>${chart.rows.map((row) => `<tr>${row.map((cell, i) => (i === 0 ? `<th scope="row">${esc(cell)}</th>` : `<td>${esc(cell)}</td>`)).join('')}</tr>`).join('')}</tbody>
    </table></div>
    ${chart.note ? `<p class="sizechart-note">${esc(chart.note)}</p>` : ''}`;
}

function getProductImages(product) {
  if (!product || typeof product !== 'object') return [];
  const rawList = [
    product.image_url,
    ...(Array.isArray(product.images) ? product.images : []),
    ...(Array.isArray(product.gallery_images) ? product.gallery_images : []),
    ...(Array.isArray(product.additional_images) ? product.additional_images : []),
  ];
  const seen = new Set();
  const urls = [];
  rawList.forEach((entry) => {
    const url = typeof entry === 'string' ? entry.trim() : String(entry?.url || entry?.image_url || '').trim();
    if (url && !seen.has(url)) {
      seen.add(url);
      urls.push(url);
    }
  });
  return urls;
}

function getProductVideos(product) {
  if (!product || typeof product !== 'object') return [];
  const rawList = [
    product.video_url,
    ...(Array.isArray(product.videos) ? product.videos : []),
    ...(Array.isArray(product.gallery_videos) ? product.gallery_videos : []),
  ];
  const seen = new Set();
  const urls = [];
  rawList.forEach((entry) => {
    const url = typeof entry === 'string' ? entry.trim() : String(entry?.url || entry?.video_url || '').trim();
    if (url && !seen.has(url)) {
      seen.add(url);
      urls.push(url);
    }
  });
  return urls;
}

function syncWishlistButtons() {
  document.querySelectorAll('[data-wishlist-id]').forEach((button) => {
    button.classList.toggle('active', wishlist.has(String(button.dataset.wishlistId)));
  });
}

/* --------------------------------------------------------------------------
   0. REAL NETWORK LOADING & SKELETON RENDERER
   -------------------------------------------------------------------------- */
async function fetchAndRenderProducts() {
  const grid = document.getElementById('marketProductsGrid');
  if (!grid) return;

  setHtml(grid, Array(4).fill(0).map(() => `
    <div class="product-card skeleton-card">
      <div class="skeleton-img"></div>
      <div class="product-details">
        <div class="skeleton-text short"></div>
        <div class="skeleton-text long"></div>
        <div class="skeleton-text medium"></div>
      </div>
    </div>
  `).join(''));

  try {
    const pageSize = 100;
    const allProducts = [];
    for (let offset = 0; ; offset += pageSize) {
      const page = await request(`/marketplace/products?limit=${pageSize}&offset=${offset}`);
      allProducts.push(...page);
      if (page.length < pageSize) break;
    }
    products = allProducts;
    grid.dataset.originalOrderCaptured = 'false';
    renderCategoryFilters(products);
    renderProductCards(products);
    if (currentSort !== 'featured') {
      sortProducts(currentSort);
    }
  } catch (err) {
    const errorMsg = err instanceof ApiError ? err.message : 'Could not load products. Please check your network connection.';
    setHtml(grid, `
      <div style="grid-column: 1 / -1; text-align: center; padding: 48px 16px; background: #ffffff; border-radius: 18px; border: 1px solid #e2e8f0;">
        <span class="material-symbols-outlined" style="font-size: 48px; color: #ff4d4d; margin-bottom: 12px;">cloud_off</span>
        <h3 style="font-family: 'Bricolage Grotesque', sans-serif; font-size: 18px; color: #0f172a; margin: 0 0 6px 0;">Unable to connect to Marketplace API</h3>
        <p style="font-size: 13px; color: #64748b; margin: 0 0 16px 0;">${esc(errorMsg)}</p>
        <button type="button" class="filter-pill-btn active" onclick="fetchAndRenderProducts()" style="padding: 10px 20px;">
          <span class="material-symbols-outlined icon">refresh</span> Try Again
        </button>
      </div>
    `);
    showToast(errorMsg, 'error');
  }
}

function renderCategoryFilters(items) {
  const quickFilters = document.getElementById('categoryQuickFilters');
  const dropdownMenu = document.getElementById('categoryDropdownMenu');
  if (!quickFilters || !dropdownMenu) return;

  const categoriesBySlug = new Map();
  items.forEach((product) => {
    const slug = String(product.category || '');
    if (!slug) return;
    const category = categoriesBySlug.get(slug) || {
      slug,
      label: product.category_label || slug,
      count: 0,
    };
    category.count += 1;
    categoriesBySlug.set(slug, category);
  });

  const categories = [...categoriesBySlug.values()]
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const quickCategories = categories.slice(0, 3);
  dropdownCategoryKeys = new Set(categories.map((category) => category.slug));

  setHtml(quickFilters, quickCategories.map((category) => `
    <button type="button" class="filter-pill-btn" data-category-filter="${esc(category.slug)}"
      onclick="filterCategory('${esc(category.slug)}', this)" aria-pressed="false">
      ${esc(category.label)}
    </button>
  `).join(''));
  setHtml(dropdownMenu, categories.map((category) => `
    <button type="button" class="dropdown-item" data-category-filter="${esc(category.slug)}"
      onclick="selectDropdownCategory('${esc(category.slug)}', this)"
      role="menuitem" aria-pressed="false">
      <span class="material-symbols-outlined icon" aria-hidden="true">category</span> ${esc(category.label)}
    </button>
  `).join(''));
  updateCategoryFilterState();
}

function renderProductCards(list) {
  const grid = document.getElementById('marketProductsGrid');
  if (!grid) return;

  if (!list || list.length === 0) {
    setHtml(grid, `
      <div style="grid-column: 1 / -1; text-align: center; padding: 48px 16px; background: #ffffff; border-radius: 18px; border: 1px solid #e2e8f0;">
        <span class="material-symbols-outlined" style="font-size: 48px; color: #94a3b8; margin-bottom: 12px;">storefront</span>
        <h3 style="font-family: 'Bricolage Grotesque', sans-serif; font-size: 18px; color: #0f172a; margin: 0 0 6px 0;">No products found</h3>
      </div>
    `);
    const count = document.getElementById('productCount');
    if (count) count.textContent = '0';
    return;
  }

  setHtml(grid, list.map((p, idx) => {
    const imgs = getProductImages(p);
    const primaryImg = imgs[0] || '';
    const videos = getProductVideos(p);
    const isInStock = p.in_stock ?? (Number(p.stock) > 0);
    return `
      <article class="product-card" data-category="${esc(p.category)}" data-price="${Number(p.price)}" data-verified="${p.is_verified ? 'true' : 'false'}" data-in-stock="${isInStock ? 'true' : 'false'}" data-original-index="${idx}">
        <div class="product-img-wrapper">
          <button type="button" class="product-card-media-btn" onclick="showProductDetails('${esc(p.id)}')" aria-label="View details for ${esc(p.title)}">
            ${primaryImg ? `<img src="${esc(primaryImg)}" alt="${esc(p.title)}" loading="lazy">` : '<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;color:#94a3b8;"><span class="material-symbols-outlined" style="font-size:36px;">image</span></div>'}
          </button>
          ${videos.length ? '<span class="product-video-tag">Video</span>' : ''}
          <button type="button" class="product-fav-btn ${wishlist.has(String(p.id)) ? 'active' : ''}" data-wishlist-id="${esc(p.id)}" onclick="toggleWishlist(this)" aria-label="Toggle ${esc(p.title)} in wishlist">
            <span class="material-symbols-outlined" aria-hidden="true">favorite</span>
          </button>
          ${p.is_verified ? `<div class="seller-badge-tag"><span class="material-symbols-outlined" style="font-size: 11px;" aria-hidden="true">verified</span> ${esc(p.seller_name)}</div>` : ''}
        </div>
        <div class="product-details">
          <span class="product-meta-sub">${esc(p.category_label || p.category)}</span>
          <button type="button" class="product-name product-title-btn" onclick="showProductDetails('${esc(p.id)}')">${esc(p.title)}</button>
          ${p.rating ? `<div class="product-rating-row">
            <span class="material-symbols-outlined" style="font-size: 13px;" aria-hidden="true">star</span> ${esc(p.rating)} <span class="review-count">(${Number(p.review_count || 0)})</span>
          </div>` : ''}
          <div class="product-bottom-row">
            <div class="product-price-block">
              <span class="product-price">₦${Number(p.price).toLocaleString()}</span>
            </div>
            <button type="button" class="add-cart-btn" data-add-to-cart data-id="${Number(p.id)}" data-title="${esc(p.title)}" data-price="${Number(p.price)}" data-seller="${esc(p.seller_name)}" data-category="${esc(p.category_label || p.category)}" data-image="${esc(primaryImg)}" ${isInStock ? '' : 'disabled title="Out of stock"'} aria-label="${hasOptions(p) ? `Choose options for ${esc(p.title)}` : `Add ${esc(p.title)} to cart`}" ${hasOptions(p) ? 'title="Choose options"' : ''}>
              <span class="material-symbols-outlined" style="font-size: 16px;" aria-hidden="true">add_shopping_cart</span>
            </button>
          </div>
        </div>
      </article>
    `;
  }).join(''));

  grid.dataset.originalOrderCaptured = 'true';
  filterMarketProducts();
  renderWishlist();
}

/* --------------------------------------------------------------------------
   FILTERS, CARTS, & UI ENGINE
   -------------------------------------------------------------------------- */
function filterCategory(cat, btn) {
  currentCategory = cat;
  updateCategoryFilterState(btn);
  filterMarketProducts();
}

function updateCategoryFilterState(selectedButton) {
  const toolbar = document.getElementById('marketCategoryFilters');
  if (!toolbar) return;

  toolbar.querySelectorAll('[data-category-filter]').forEach((button) => {
    const active = button.dataset.categoryFilter === currentCategory;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });

  const dropdownToggle = document.getElementById('categoryDropdownToggle');
  dropdownToggle?.classList.toggle('active', dropdownCategoryKeys.has(currentCategory));
  if (selectedButton?.matches('.dropdown-item')) {
    selectedButton.closest('.filter-dropdown-wrapper')?.classList.remove('active');
  }
}

function toggleVerifiedOnly(btn) {
  onlyVerified = !onlyVerified;
  btn.classList.toggle('active', onlyVerified);
  filterMarketProducts();
}

function filterMarketProducts() {
  const search = (document.getElementById('marketSearchInput')?.value || '').trim().toLowerCase();
  const cards = document.querySelectorAll('#marketProductsGrid .product-card:not(.skeleton-card)');
  let count = 0;

  cards.forEach((card) => {
    const title = (card.querySelector('.product-name')?.textContent || '').toLowerCase();
    const categoryLabel = (card.querySelector('.product-meta-sub')?.textContent || '').toLowerCase();
    const cardCategory = (card.dataset.category || '').toLowerCase();
    const isVerified = card.dataset.verified === 'true';

    const matchesSearch = !search || title.includes(search) || categoryLabel.includes(search) || cardCategory.includes(search);
    const matchesCategory = (currentCategory === 'all' || card.dataset.category === currentCategory);
    const matchesVerified = (!onlyVerified || isVerified);

    if (matchesSearch && matchesCategory && matchesVerified) {
      card.style.display = 'flex';
      if (card.dataset.inStock === 'true') count++;
    } else {
      card.style.display = 'none';
    }
  });

  const countEl = document.getElementById('productCount');
  if (countEl) countEl.textContent = String(count);
}

function addToCart(id, name, price, seller, imageOverride = '', options = null) {
  const product = products.find((item) => String(item.id) === String(id));
  if (hasOptions(product) && !options) {
    // A shirt needs a size before it can go in the cart: open its page so the buyer can choose.
    showToast(`Choose your ${product.attributes.map((a) => a.name.toLowerCase()).join(' and ')} for ${name}.`, 'info');
    showProductDetails(id);
    return false;
  }
  const maxQty = maxQtyFor(product);
  const isInStock = product ? (product.in_stock ?? Number(product.stock) > 0) : true;
  if (!isInStock || qtyOfProduct(id) >= maxQty) {
    showToast(!isInStock ? `${name} is out of stock.` : `Only ${maxQty} of ${name} are in stock.`, 'info');
    return false;
  }
  const resolvedImage = imageOverride || getProductImages(product)[0] || '';
  addItem({
    id: Number(id),
    title: name,
    price: Number(price),
    sellerId: seller,
    category: product?.category_label || product?.category || '',
    image: resolvedImage,
    options: options || {},
  });
  showToast(`${name} added to cart!`, 'success');
  return true;
}

cartSubscribe((items) => {
  checkoutKey = null;
  const badge = document.getElementById('cartCountBadge');
  const mobileBadge = document.getElementById('mobileCartBadge');
  const totalCount = items.reduce((sum, i) => sum + i.qty, 0);
  if (badge) badge.textContent = String(totalCount);
  if (mobileBadge) mobileBadge.textContent = String(totalCount);
  renderCart();
});

function toggleWishlist(btn) {
  const id = String(btn.dataset.wishlistId || '');
  if (!id) return;
  if (wishlist.has(id)) wishlist.delete(id);
  else wishlist.add(id);
  localStorage.setItem('kapita.market.wishlist', JSON.stringify([...wishlist]));
  syncWishlistButtons();
  renderWishlist();
}

function toggleCategoryDropdown(e) {
  e.stopPropagation();
  const menu = document.getElementById('categoryDropdownMenu');
  const wrapper = e.currentTarget.parentElement;
  const isShown = menu.classList.contains('show');

  document.querySelectorAll('.category-dropdown-menu').forEach((m) => m.classList.remove('show'));
  document.querySelectorAll('.filter-dropdown-wrapper').forEach((w) => w.classList.remove('active'));

  if (!isShown) {
    menu.classList.add('show');
    wrapper.classList.add('active');
  }
  e.currentTarget.setAttribute('aria-expanded', String(!isShown));
}

function selectDropdownCategory(catKey, itemEl) {
  const menu = document.getElementById('categoryDropdownMenu');
  const wrapper = itemEl.closest('.filter-dropdown-wrapper');
  menu?.classList.remove('show');
  wrapper?.classList.remove('active');
  document.getElementById('categoryDropdownToggle')?.setAttribute('aria-expanded', 'false');
  filterCategory(catKey, itemEl);
}

function toggleHeaderNavMenu(e) {
  e.stopPropagation();
  const menu = document.getElementById('headerNavDropdownMenu');
  const wrapper = e.currentTarget.parentElement;
  const isShown = menu.classList.contains('show');
  menu.classList.toggle('show', !isShown);
  wrapper.classList.toggle('active', !isShown);
}

/* Browser history: every view change is a history entry, so the phone/browser Back button and the page's own back arrow
   return to the page the buyer came from (product page -> product list) instead of leaving the marketplace. */
function viewUrl(viewKey) {
  const hash = viewKey === 'productDetail' && selectedProduct ? `#product/${selectedProduct.id}` : viewKey === 'browse' ? '' : `#${viewKey}`;
  return `${window.location.pathname}${window.location.search}${hash}`;
}

function recordView(viewKey) {
  if (viewKey === currentView && viewKey !== 'productDetail') return; // same view again: nothing to go back to
  try {
    historyIndex += 1;
    window.history.pushState({ marketView: viewKey, productId: viewKey === 'productDetail' ? selectedProduct?.id : null, index: historyIndex }, '', viewUrl(viewKey));
  } catch {
    historyIndex -= 1; // history unavailable (sandboxed frame): the page still works, back just falls back to the list
  }
}

/** The page's back arrow: one step back inside the marketplace; the home page only from the product list itself. */
function marketBack() {
  if (currentView === 'browse') {
    window.location.href = 'index.html';
  } else if (historyIndex > 0) {
    window.history.back();
  } else {
    switchMarketView('browse', null, { fromHistory: true }); // opened straight on a product/cart link: go to the list
    try { window.history.replaceState({ marketView: 'browse', index: 0 }, '', viewUrl('browse')); } catch { /* ignore */ }
  }
}

function handlePopState(e) {
  const hash = window.location.hash;
  const state = e.state;
  const view = state?.marketView
    || (hash.startsWith('#product/') ? 'productDetail' : VIEW_HASHES.has(hash.slice(1)) ? hash.slice(1) : (hash === '' ? 'browse' : null));
  if (!view) return; // an in-page anchor such as the skip link: not one of our views
  historyIndex = state?.index || 0;
  if (view === 'productDetail') {
    const id = state?.productId ?? hash.split('/')[1];
    if (id) showProductDetails(id, { fromHistory: true });
  } else {
    switchMarketView(view, null, { fromHistory: true });
  }
}

function switchMarketView(viewKey, btn, { fromHistory = false } = {}) {
  if (viewKey === 'checkout' && getItems().length === 0) {
    showToast('Add at least one product before checkout.', 'info');
    return;
  }
  document.querySelectorAll('.market-view-pane').forEach((pane) => { pane.style.display = 'none'; });

  if (btn) {
    document.querySelectorAll('.market-nav-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
  } else {
    document.querySelectorAll('.market-nav-btn').forEach((b) => {
      if (b.getAttribute('onclick') && b.getAttribute('onclick').includes(`'${viewKey}'`)) {
        b.classList.add('active');
      } else {
        b.classList.remove('active');
      }
    });
  }

  const target = document.getElementById(`view${viewKey.charAt(0).toUpperCase() + viewKey.slice(1)}`);
  if (target) target.style.display = 'block';
  if (viewKey === 'cart') renderCart();
  if (viewKey === 'checkout') {
    renderCheckoutSummary();
    hydrateMarketplaceBalance();
  }
  if (viewKey === 'orders') loadOrders();
  if (viewKey === 'wishlist') renderWishlist();

  if (!fromHistory) recordView(viewKey);
  currentView = viewKey;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function toggleSortDropdown(e) {
  e.stopPropagation();
  const menu = document.getElementById('sortDropdownMenu');
  const wrapper = e.currentTarget.parentElement;
  const isShown = menu.classList.contains('show');

  const catMenu = document.getElementById('categoryDropdownMenu');
  if (catMenu) {
    catMenu.classList.remove('show');
    if (catMenu.parentElement) catMenu.parentElement.classList.remove('active');
  }

  menu.classList.toggle('show', !isShown);
  wrapper.classList.toggle('active', !isShown);
}

function sortProducts(sortKey) {
  currentSort = sortKey;
  const grid = document.getElementById('marketProductsGrid');
  if (!grid) return;

  const cards = Array.from(grid.querySelectorAll('.product-card:not(.skeleton-card)'));
  if (grid.dataset.originalOrderCaptured !== 'true') {
    cards.forEach((card, i) => { card.dataset.originalIndex = i; });
    grid.dataset.originalOrderCaptured = 'true';
  }

  const getRating = (card) => {
    const row = card.querySelector('.product-rating-row');
    const match = row && row.textContent.match(/(\d+(?:\.\d+)?)/);
    return match ? parseFloat(match[1]) : 0;
  };

  const sorted = cards.slice().sort((a, b) => {
    switch (sortKey) {
      case 'price-low':
        return Number(a.dataset.price) - Number(b.dataset.price);
      case 'price-high':
        return Number(b.dataset.price) - Number(a.dataset.price);
      case 'rating':
        return getRating(b) - getRating(a);
      case 'featured':
      default:
        return Number(a.dataset.originalIndex) - Number(b.dataset.originalIndex);
    }
  });

  sorted.forEach((card) => grid.appendChild(card));
}

function selectSortOption(sortKey, sortText, itemEl) {
  const labelEl = document.getElementById('currentSortLabel');
  if (labelEl) labelEl.textContent = sortText;

  document.querySelectorAll('#sortDropdownMenu .dropdown-item').forEach((el) => el.classList.remove('active'));
  itemEl.classList.add('active');

  const menu = document.getElementById('sortDropdownMenu');
  menu.classList.remove('show');
  if (menu.parentElement) menu.parentElement.classList.remove('active');

  sortProducts(sortKey);
}

document.addEventListener('click', () => {
  const catMenu = document.getElementById('categoryDropdownMenu');
  if (catMenu) {
    catMenu.classList.remove('show');
    if (catMenu.parentElement) catMenu.parentElement.classList.remove('active');
  }

  const headerMenu = document.getElementById('headerNavDropdownMenu');
  if (headerMenu) {
    headerMenu.classList.remove('show');
    if (headerMenu.parentElement) headerMenu.parentElement.classList.remove('active');
  }

  const sortMenu = document.getElementById('sortDropdownMenu');
  if (sortMenu) {
    sortMenu.classList.remove('show');
    if (sortMenu.parentElement) sortMenu.parentElement.classList.remove('active');
  }
});

function updateCartQty(key, delta) {
  const item = getItems().find((entry) => String(entry.key) === String(key));
  if (!item) return;
  const product = products.find((entry) => String(entry.id) === String(item.id));
  const maxQty = maxQtyFor(product);
  if (delta > 0 && qtyOfProduct(item.id) + delta > maxQty) {
    showToast(`Only ${maxQty} of ${item.title} can be ordered at once.`, 'info');
    return;
  }
  if (item.qty + delta < 1) removeCartItem(item.key);
  else setQty(item.key, item.qty + delta);
}

function removeItem(key) {
  removeCartItem(key);
}

function formatMoney(amount) {
  return `₦${Number(amount || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function renderCart() {
  const container = document.getElementById('cartItems');
  if (!container) return;
  const items = getItems();
  const empty = document.getElementById('cartEmptyState');
  const proceed = document.getElementById('proceedCheckout');
  if (empty) empty.hidden = items.length > 0;
  if (proceed) proceed.disabled = items.length === 0;
  setHtml(container, items.length ? items.map((item, index) => `
    <article class="seller-cart-card">
      <div class="seller-card-header">
        <div class="seller-info">
          <span class="material-symbols-outlined seller-icon" aria-hidden="true">storefront</span>
          <span class="seller-name">${esc(item.sellerId)}</span>
        </div>
      </div>
      <div class="cart-item-row" id="cart-item-${index}" data-line-key="${esc(item.key)}">
        ${item.image ? `<button type="button" class="product-card-media-btn" style="width:72px;height:72px;border-radius:12px;overflow:hidden;flex-shrink:0;" onclick="showProductDetails('${Number(item.id)}')" aria-label="View ${esc(item.title)}"><img src="${esc(item.image)}" class="cart-item-img" alt="${esc(item.title)}"></button>` : ''}
        <div class="cart-item-details">
          <span class="cart-item-category">${esc(item.category)}</span>
          <h3 class="cart-item-title">${esc(item.title)}</h3>
          ${optionsLabel(item.options) ? `<p class="cart-item-options">${esc(optionsLabel(item.options))}</p>` : ''}
          <div class="cart-item-price-mobile">${formatMoney(item.price)}</div>
        </div>
        <div class="cart-item-price-desktop">${formatMoney(item.price)}</div>
        <div class="cart-qty-control">
          <button type="button" class="cart-qty-btn" data-cart-action="dec" aria-label="Decrease quantity">-</button>
          <label class="sr-only" for="qtyInput${index}">Quantity for ${esc(item.title)} ${esc(optionsLabel(item.options))}</label>
          <input type="number" id="qtyInput${index}" value="${Number(item.qty)}" class="cart-qty-input" min="1" readonly>
          <button type="button" class="cart-qty-btn" data-cart-action="inc" aria-label="Increase quantity">+</button>
        </div>
        <button type="button" class="cart-remove-btn" data-cart-action="remove" aria-label="Remove ${esc(item.title)} ${esc(optionsLabel(item.options))}">
          <span class="material-symbols-outlined" aria-hidden="true">delete</span>
        </button>
      </div>
    </article>
  `).join('') : '');

  const total = getTotal();
  const count = items.reduce((sum, item) => sum + item.qty, 0);
  document.getElementById('cartItemCount').textContent = String(count);
  document.getElementById('cartSubtotal').textContent = formatMoney(total);
  document.getElementById('cartTotal').textContent = formatMoney(total);
  renderCheckoutSummary();
}

function renderCheckoutSummary() {
  const itemsContainer = document.getElementById('checkoutItems');
  if (!itemsContainer) return;
  const items = getItems();
  setHtml(itemsContainer, items.map((item) => `
    <div class="mini-item">
      ${item.image ? `<img src="${esc(item.image)}" alt="${esc(item.title)}">` : ''}
      <div class="mini-item-info">
        <h4>${esc(item.title)}</h4>
        ${optionsLabel(item.options) ? `<span>${esc(optionsLabel(item.options))}</span>` : ''}
        <span>Qty: ${Number(item.qty)} · ${formatMoney(item.price * item.qty)}</span>
      </div>
    </div>
  `).join(''));
  const total = getTotal();
  document.getElementById('checkoutSubtotal').textContent = formatMoney(total);
  document.getElementById('checkoutTotal').textContent = formatMoney(total);
  const submit = document.querySelector('#viewCheckout .checkout-submit-btn');
  if (submit) submit.disabled = items.length === 0;
  if (submit && !submit.disabled) {
    setHtml(submit, `Confirm &amp; Pay ${formatMoney(total)} <span class="material-symbols-outlined" aria-hidden="true">lock</span>`);
  }
}

async function estimateMarketplaceDelivery() {
  const form = document.getElementById('checkoutDelivery');
  const button = document.getElementById('estimateMarketplaceDelivery');
  const output = document.getElementById('marketDeliveryEstimate');
  if (!form || !button || !output) return;
  const addressFields = ['deliveryAddress', 'deliveryCity', 'deliveryState'].map((id) => document.getElementById(id));
  if (addressFields.some((field) => !field?.reportValidity())) return;

  button.disabled = true;
  output.textContent = 'Calculating road distance with OSRM…';
  try {
    const result = await authorizedRequest('/marketplace/delivery-estimate', {
      method: 'POST',
      body: {
        product_ids: [...new Set(getItems().map((item) => Number(item.id)))],
        address: addressFields[0].value,
        city: addressFields[1].value,
        state: addressFields[2].value,
      },
    });
    const routeLines = result.estimates.map((estimate) =>
      `${estimate.seller_name}: ${Number(estimate.distance_km).toFixed(1)} km, about ${Number(estimate.drive_minutes)} min driving`);
    output.textContent = `${routeLines.join(' · ')}. ${result.message} Driving time is a route estimate, not a delivery-time guarantee.`;
  } catch (err) {
    output.textContent = err instanceof ApiError ? err.message : 'Could not estimate the delivery route.';
  } finally {
    button.disabled = false;
  }
}

async function hydrateMarketplaceBalance() {
  const balance = document.getElementById('checkoutWalletBalance');
  const headerBalance = document.getElementById('marketWalletBalance');
  try {
    await refreshBalance();
    if (balance) balance.textContent = getBalanceDisplay();
    if (headerBalance) headerBalance.textContent = getBalanceDisplay();
  } catch (err) {
    if (balance) balance.textContent = 'Unavailable';
    if (headerBalance) headerBalance.textContent = 'Unavailable';
    showToast(err instanceof ApiError ? err.message : 'Could not load your wallet balance.', 'error');
  }
}

function changeMainImage(src, thumbEl) {
  const image = document.getElementById('pdpMainImage');
  if (image && src) image.src = src;
  document.querySelectorAll('.pdp-thumb').forEach((t) => t.classList.remove('active'));
  if (thumbEl) thumbEl.classList.add('active');
}

function updatePdpQty(delta) {
  const input = document.getElementById('pdpQtyInput');
  if (!input) return;
  let current = parseInt(input.value, 10) || 1;
  current = Math.max(1, Math.min(Number(input.max) || Infinity, current + delta));
  input.value = String(current);
}

async function showProductDetails(productId, { fromHistory = false } = {}) {
  try {
    selectedProduct = await request(`/marketplace/products/${encodeURIComponent(productId)}`);
  } catch (err) {
    const cached = products.find((p) => String(p.id) === String(productId));
    if (cached) {
      selectedProduct = cached;
    } else {
      showToast(err instanceof ApiError ? err.message : 'Could not load this product.', 'error');
      return;
    }
  }
  selectedOptions = {};
  renderProductDetail();
  switchMarketView('productDetail', null, { fromHistory });
}

function renderProductDetail() {
  const container = document.getElementById('productDetailContent');
  if (!container || !selectedProduct) return;
  const product = selectedProduct;
  const images = getProductImages(product);
  const videos = getProductVideos(product);
  const primaryImage = images[0] || '';
  const isInStock = product.in_stock ?? (Number(product.stock) > 0);
  const maxQty = Math.min(Number(product.stock) || 50, 50);
  const attributes = Array.isArray(product.attributes) ? product.attributes : [];
  const chart = product.size_chart || null;
  const sizeAttribute = attributes.find((attr) => /size/i.test(attr.name)) || null;

  setHtml(container, `
    <div class="pdp-breadcrumbs" aria-label="Breadcrumb">
      <span onclick="switchMarketView('browse')">Browse</span>
      <span class="material-symbols-outlined icon" aria-hidden="true">chevron_right</span>
      <span>${esc(product.category_label || product.category)}</span>
      <span class="material-symbols-outlined icon" aria-hidden="true">chevron_right</span>
      <span class="active">${esc(product.title)}</span>
    </div>
    <div class="pdp-main-grid">
      <div class="pdp-gallery-card">
        <div class="pdp-main-img-wrapper">
          ${primaryImage ? `<img id="pdpMainImage" src="${esc(primaryImage)}" alt="${esc(product.title)}">` : '<div class="pdp-main-img-placeholder" style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;color:#94a3b8;"><span class="material-symbols-outlined" style="font-size:48px;">image</span></div>'}
          ${images.length > 1 ? `<span class="pdp-media-count-badge"><span class="material-symbols-outlined" style="font-size:14px;" aria-hidden="true">photo_library</span> ${images.length} photos</span>` : ''}
          <button type="button" class="pdp-fav-btn ${wishlist.has(String(product.id)) ? 'active' : ''}" data-wishlist-id="${esc(product.id)}" onclick="toggleWishlist(this)" aria-label="Toggle wishlist">
            <span class="material-symbols-outlined" aria-hidden="true">favorite</span>
          </button>
        </div>
        ${images.length > 1 ? `
          <div class="pdp-thumbnails-row" role="list" aria-label="Product gallery thumbnails">
            ${images.map((url, idx) => `
              <img src="${esc(url)}" alt="${esc(product.title)} view ${idx + 1}" class="pdp-thumb ${idx === 0 ? 'active' : ''}" onclick="changeMainImage('${esc(url)}', this)">
            `).join('')}
          </div>
        ` : ''}
        ${videos.length ? `
          <div style="margin-top:14px;display:flex;flex-direction:column;gap:10px;">
            ${videos.map((url, index) => `<video src="${esc(url)}" controls playsinline preload="metadata" aria-label="${esc(product.title)} video ${index + 1}" style="width:100%;max-height:360px;border-radius:12px;object-fit:contain;background:#111;"></video>`).join('')}
          </div>
        ` : ''}
      </div>
      <div class="pdp-buy-card">
        <div class="pdp-seller-pill"><strong>${esc(product.seller_name)}</strong>${product.is_verified ? ' · Verified seller' : ''}</div>
        <h1 class="pdp-title">${esc(product.title)}</h1>
        ${product.rating ? `
          <div class="pdp-rating-row">
            <span class="stars"><span class="material-symbols-outlined star-filled" aria-hidden="true">star</span></span>
            <span class="rating-val">${esc(product.rating)}</span>
            <span class="review-count">(${Number(product.review_count || 0)} reviews)</span>
          </div>
        ` : ''}
        <p class="pdp-description">${esc(product.short_description || product.description || '')}</p>
        <div class="pdp-price-box"><div class="pdp-current-price">${formatMoney(product.price)}</div></div>
        <p class="stock-badge ${isInStock ? 'in-stock' : 'out-of-stock'}">${isInStock ? `${Number(product.stock ?? maxQty)} in stock` : 'Out of stock'}</p>
        ${attributes.length ? `
          <div class="pdp-options" id="pdpOptions">
            ${attributes.map((attr) => `
              <fieldset class="pdp-option-group" data-attr="${esc(attr.name)}">
                <legend>${esc(attr.name)}<span class="pdp-option-chosen" aria-live="polite"></span></legend>
                ${chart && attr === sizeAttribute ? '<button type="button" class="pdp-sizechart-link" data-open-sizechart><span class="material-symbols-outlined" aria-hidden="true">straighten</span> Size chart</button>' : ''}
                <div class="pdp-option-values">
                  ${attr.values.map((value) => `<button type="button" class="pdp-option-btn" data-attr="${esc(attr.name)}" data-value="${esc(value)}" aria-pressed="false">${esc(value)}</button>`).join('')}
                </div>
              </fieldset>
            `).join('')}
          </div>
        ` : ''}
        ${chart && !sizeAttribute ? '<button type="button" class="pdp-sizechart-link standalone" data-open-sizechart><span class="material-symbols-outlined" aria-hidden="true">straighten</span> Size chart</button>' : ''}
        <div class="pdp-action-row">
          <div class="cart-qty-control pdp-qty">
            <button type="button" class="cart-qty-btn" onclick="updatePdpQty(-1)" aria-label="Decrease quantity">-</button>
            <label for="pdpQtyInput" class="sr-only">Product quantity</label>
            <input type="number" id="pdpQtyInput" value="1" class="cart-qty-input" min="1" max="${maxQty}" readonly>
            <button type="button" class="cart-qty-btn" onclick="updatePdpQty(1)" aria-label="Increase quantity">+</button>
          </div>
          <button type="button" class="pdp-add-cart-btn" onclick="buyNowPdp(false)" ${isInStock ? '' : 'disabled'}>Add to Cart</button>
          <button type="button" class="pdp-buy-now-btn" onclick="buyNowPdp(true)" ${isInStock ? '' : 'disabled'}>Buy Now</button>
        </div>
        <p class="cart-subtitle">Order payments are held in escrow until delivery is confirmed.</p>
      </div>
    </div>
    <div class="pdp-details-section">
      <div class="pdp-tabs-header" role="tablist" aria-label="Product details tabs">
        <button type="button" role="tab" aria-selected="true" class="pdp-tab-btn active" onclick="switchPdpTab('overview', this)">Overview</button>
        <button type="button" role="tab" aria-selected="false" class="pdp-tab-btn" onclick="switchPdpTab('specs', this)">Details</button>
        ${chart ? `<button type="button" role="tab" aria-selected="false" class="pdp-tab-btn" onclick="switchPdpTab('sizechart', this)">Size chart</button>` : ''}
      </div>
      <div id="pdpTabOverview" class="pdp-tab-content pdp-tab-panel">
        <p style="margin:0;">${esc(product.description || product.short_description || 'Verified listing on theKapita Marketplace.')}</p>
      </div>
      ${chart ? `<div id="pdpTabSizechart" class="pdp-tab-content pdp-tab-panel" style="display:none;"><h3 class="sizechart-title">${esc(chart.name)}</h3>${sizeChartTable(chart)}</div>` : ''}
      <div id="pdpTabSpecs" class="pdp-tab-content pdp-tab-panel" style="display:none;">
        <div class="specs-grid">
          <div class="spec-row"><span>Seller</span><strong>${esc(product.seller_name || '—')}</strong></div>
          <div class="spec-row"><span>Category</span><strong>${esc(product.category_label || product.category || '—')}</strong></div>
          <div class="spec-row"><span>Photos</span><strong>${images.length}</strong></div>
          <div class="spec-row"><span>Escrow Protection</span><strong>theKapita Pay Escrow</strong></div>
        </div>
      </div>
    </div>
  `);
}

function buyNowPdp(goToCheckout = false) {
  if (!selectedProduct) return;
  const missing = (selectedProduct.attributes || []).filter((attr) => !selectedOptions[attr.name]);
  document.querySelectorAll('.pdp-option-group').forEach((group) => {
    group.classList.toggle('needs-choice', missing.some((attr) => attr.name === group.dataset.attr));
  });
  if (missing.length) {
    showToast(`Choose your ${missing.map((attr) => attr.name.toLowerCase()).join(' and ')} first.`, 'info');
    document.querySelector('.pdp-option-group.needs-choice .pdp-option-btn')?.focus();
    return;
  }
  const options = { ...selectedOptions };
  const stock = maxQtyFor(selectedProduct);
  const quantity = Math.min(stock, Math.max(1, Number(document.getElementById('pdpQtyInput')?.value) || 1));
  const key = lineKey(selectedProduct.id, options);
  const existing = getItems().find((item) => item.key === key);
  const quantityToAdd = Math.min(quantity, Math.max(0, stock - qtyOfProduct(selectedProduct.id))); // sizes share one stock
  if (!quantityToAdd) {
    showToast(`Only ${stock} of ${selectedProduct.title} are in stock.`, 'info');
    return;
  }
  const primaryImage = getProductImages(selectedProduct)[0] || '';
  if (!addToCart(selectedProduct.id, selectedProduct.title, selectedProduct.price, selectedProduct.seller_name, primaryImage, options)) return;
  if (quantityToAdd > 1) setQty(key, (existing?.qty || 0) + quantityToAdd);
  if (goToCheckout) switchMarketView('checkout');
}

/** Choose a value of one attribute on the product page. Choosing the chosen one again clears it. */
function chooseOption(btn) {
  const { attr, value } = btn.dataset;
  if (selectedOptions[attr] === value) delete selectedOptions[attr];
  else selectedOptions[attr] = value;
  const group = btn.closest('.pdp-option-group');
  group.classList.remove('needs-choice');
  group.querySelectorAll('.pdp-option-btn').forEach((b) => {
    const on = selectedOptions[attr] === b.dataset.value;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  const label = group.querySelector('.pdp-option-chosen');
  if (label) label.textContent = selectedOptions[attr] ? `: ${selectedOptions[attr]}` : '';
}

let sizeChartReturnFocus = null;

function closeSizeChart() {
  document.getElementById('sizeChartModal')?.remove();
  document.removeEventListener('keydown', onSizeChartKey);
  sizeChartReturnFocus?.focus?.();
}

function onSizeChartKey(e) {
  if (e.key === 'Escape') closeSizeChart();
}

function openSizeChart() {
  const chart = selectedProduct?.size_chart;
  if (!chart) return;
  closeSizeChart();
  sizeChartReturnFocus = document.activeElement;
  const modal = document.createElement('div');
  modal.id = 'sizeChartModal';
  modal.className = 'sizechart-backdrop';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'sizeChartTitle');
  setHtml(modal, `
    <div class="sizechart-dialog">
      <div class="sizechart-head">
        <h2 id="sizeChartTitle" class="sizechart-title">Size chart: ${esc(chart.name)}</h2>
        <button type="button" class="sizechart-close" aria-label="Close size chart"><span class="material-symbols-outlined" aria-hidden="true">close</span></button>
      </div>
      ${sizeChartTable(chart)}
    </div>
  `);
  modal.addEventListener('click', (e) => {
    if (e.target === modal || e.target.closest('.sizechart-close')) closeSizeChart();
  });
  document.body.appendChild(modal);
  document.addEventListener('keydown', onSizeChartKey);
  modal.querySelector('.sizechart-close').focus();
}

function switchPdpTab(tabKey, btnEl) {
  document.querySelectorAll('.pdp-tab-btn').forEach((b) => {
    b.classList.remove('active');
    b.setAttribute('aria-selected', 'false');
  });
  document.querySelectorAll('.pdp-tab-content').forEach((c) => { c.style.display = 'none'; });

  btnEl.classList.add('active');
  btnEl.setAttribute('aria-selected', 'true');
  const target = document.getElementById(`pdpTab${tabKey.charAt(0).toUpperCase() + tabKey.slice(1)}`);
  if (target) target.style.display = 'block';
}

function renderWishlist() {
  const root = document.querySelector('#viewWishlist .wishlist-container');
  if (!root) return;
  const saved = products.filter((product) => wishlist.has(String(product.id)));
  setHtml(root, `
    <div class="wishlist-header-row">
      <div>
        <h2 class="cart-title" id="wishlist-heading">Saved Wishlist</h2>
        <p class="cart-subtitle">Saved in this browser. Wishlist sync is not available yet.</p>
      </div>
      <button type="button" class="cart-clear-btn" onclick="clearWishlist()" ${saved.length ? '' : 'disabled'}>
        <span class="material-symbols-outlined" aria-hidden="true">delete_sweep</span> Clear Wishlist
      </button>
    </div>
    ${saved.length ? saved.map((product) => {
      const primaryImg = getProductImages(product)[0] || '';
      const isInStock = product.in_stock ?? (Number(product.stock) > 0);
      return `
        <article class="seller-cart-card">
          <div class="cart-item-row">
            ${primaryImg ? `<button type="button" class="product-card-media-btn" style="width:72px;height:72px;border-radius:12px;overflow:hidden;flex-shrink:0;" onclick="showProductDetails('${Number(product.id)}')" aria-label="View ${esc(product.title)}"><img src="${esc(primaryImg)}" class="cart-item-img" alt="${esc(product.title)}"></button>` : ''}
            <div class="cart-item-details">
              <span class="cart-item-category">${esc(product.category_label || product.category)}</span>
              <h3 class="cart-item-title"><button type="button" class="product-title-btn" onclick="showProductDetails('${Number(product.id)}')">${esc(product.title)}</button></h3>
              <div class="cart-item-price-mobile">${formatMoney(product.price)}</div>
            </div>
            <div class="cart-item-price-desktop">${formatMoney(product.price)}</div>
            <button type="button" class="wishlist-move-cart-btn" data-add-to-cart data-id="${Number(product.id)}" data-title="${esc(product.title)}" data-price="${Number(product.price)}" data-seller="${esc(product.seller_name)}" data-image="${esc(primaryImg)}" ${isInStock ? '' : 'disabled'}>
              <span class="material-symbols-outlined" aria-hidden="true">shopping_cart</span> Add to Cart
            </button>
            <button type="button" class="cart-remove-btn" data-wishlist-id="${Number(product.id)}" onclick="removeFromWishlist('${Number(product.id)}')" aria-label="Remove ${esc(product.title)} from wishlist">
              <span class="material-symbols-outlined" aria-hidden="true">delete</span>
            </button>
          </div>
        </article>
      `;
    }).join('') : '<p class="cart-subtitle">Your wishlist is empty. Use the heart on a product to save it here.</p>'}
  `);
}

function removeFromWishlist(productId) {
  wishlist.delete(String(productId));
  localStorage.setItem('kapita.market.wishlist', JSON.stringify([...wishlist]));
  syncWishlistButtons();
  renderWishlist();
}

function clearWishlist() {
  wishlist.clear();
  localStorage.removeItem('kapita.market.wishlist');
  syncWishlistButtons();
  renderWishlist();
}

async function loadOrders() {
  const root = document.querySelector('#viewOrders .orders-container');
  if (!root) return;
  setHtml(root, '<h2 class="cart-title">My Orders &amp; Tracking</h2><p class="cart-subtitle">Loading your orders…</p>');
  try {
    const orders = await authorizedRequest('/marketplace/orders');
    setHtml(root, `
      <div class="orders-header-row">
        <div><h2 class="cart-title">My Orders &amp; Tracking</h2><p class="cart-subtitle">Orders placed using your wallet on theKapita Pay.</p></div>
      </div>
      ${orders.length ? orders.map((order) => `
        <article class="order-card">
          <div class="order-card-header">
            <div class="order-meta-left">
              <span class="order-id">Order ${esc(order.reference)}</span>
              <span class="order-date">${esc(new Date(order.created_at).toLocaleString())}</span>
            </div>
            <div class="order-status-badge">${esc(order.status_label)}</div>
          </div>
          <div class="order-items-list">
            ${order.items.map((item) => `
              <div class="order-item-row">
                <div class="order-item-info">
                  <h3>${esc(item.name)}</h3>
                  ${optionsLabel(item.options) ? `<p>${esc(optionsLabel(item.options))}</p>` : ''}
                  <p>Qty: ${Number(item.qty)}</p>
                  <div class="order-item-price">${formatMoney(item.unit_price)}</div>
                </div>
              </div>
            `).join('')}
          </div>
          <div class="order-card-footer">
            <div class="escrow-status-pill">${esc(order.status_label)}</div>
            <div class="order-total-block">
              <span>${esc(order.delivery_option_label)} delivery · Total:</span>
              <strong>${formatMoney(order.total)}</strong>
            </div>
          </div>
          ${['in_escrow', 'shipped'].includes(order.status) ? `
            <div style="padding: 0 20px 16px; display: flex; gap: 8px; flex-wrap: wrap;">
              <button type="button" class="order-action-btn-sub" onclick="confirmOrder('${esc(order.reference)}')">Confirm delivery</button>
              ${order.status === 'in_escrow' ? `<button type="button" class="order-action-btn-sub" onclick="cancelOrder('${esc(order.reference)}')">Cancel order</button>` : ''}
            </div>
          ` : ''}
        </article>
      `).join('') : '<p class="cart-subtitle">You have no marketplace orders yet.</p>'}
    `);
  } catch (err) {
    setHtml(root, `<p class="cart-subtitle">${isUnauthorized(err) ? 'Sign in to view your marketplace orders.' : esc(err instanceof ApiError ? err.message : 'Could not load orders.')}</p>
      <button type="button" class="filter-pill-btn" onclick="loadOrders()">Try again</button>`);
  }
}

function isUnauthorized(err) {
  return err instanceof ApiError && err.status === 401;
}

async function confirmOrder(reference) {
  try {
    await authorizedRequest(`/marketplace/orders/${encodeURIComponent(reference)}/confirm`, { method: 'POST' });
    showToast('Delivery confirmed. Funds released to the seller.', 'success');
    loadOrders();
  } catch (err) {
    showToast(err instanceof ApiError ? err.message : 'Could not confirm delivery.', 'error');
  }
}

async function cancelOrder(reference) {
  try {
    await authorizedRequest(`/marketplace/orders/${encodeURIComponent(reference)}/cancel`, { method: 'POST' });
    showToast('Order cancelled and wallet refunded.', 'success');
    loadOrders();
  } catch (err) {
    showToast(err instanceof ApiError ? err.message : 'Could not cancel this order.', 'error');
  }
}

function clearCart() {
  if (!confirm('Remove all items from your cart?')) return;
  clearCartState();
}

async function placeOrder() {
  const items = getItems();
  const btn = document.querySelector('#viewCheckout .checkout-submit-btn');
  const deliveryForm = document.getElementById('checkoutDelivery');

  if (items.length === 0) {
    showToast('Your cart is empty.', 'error');
    return;
  }
  if (!deliveryForm?.reportValidity()) {
    return;
  }

  if (btn) {
    btn.disabled = true;
    setHtml(btn, `<span class="btn-spinner"></span> Placing Order...`);
  }

  try {
    checkoutKey ||= crypto.randomUUID();
    const delivery = Object.fromEntries(new FormData(deliveryForm).entries());
    await withPin((pinHeaders) => authorizedRequest('/marketplace/orders', {
      method: 'POST',
      body: { items: items.map((i) => ({ id: Number(i.id), qty: i.qty, options: i.options || {} })), delivery },
      headers: { 'Idempotency-Key': checkoutKey, ...pinHeaders },
    }));
    checkoutKey = null;

    showToast('Order placed successfully! Funds secured in escrow.', 'success');

    clearCartState();
    await fetchAndRenderProducts();
    switchMarketView('orders');
  } catch (err) {
    const msg = err instanceof ApiError ? err.message : 'Order creation failed. Check network connection.';
    showToast(msg, 'error');
  } finally {
    renderCheckoutSummary();
  }
}

function openAIProductAssistant() {
  filterMarketProducts();
}

document.addEventListener('DOMContentLoaded', () => {
  const handleAddToCart = (e) => {
    const btn = e.target.closest('[data-add-to-cart]');
    if (btn && !btn.disabled) {
      addToCart(btn.dataset.id, btn.dataset.title, btn.dataset.price, btn.dataset.seller, btn.dataset.image || '');
    }
  };
  document.getElementById('marketProductsGrid')?.addEventListener('click', handleAddToCart);
  document.getElementById('estimateMarketplaceDelivery')?.addEventListener('click', estimateMarketplaceDelivery);
  ['deliveryAddress', 'deliveryCity', 'deliveryState'].forEach((id) => {
    document.getElementById(id)?.addEventListener('input', () => {
      const output = document.getElementById('marketDeliveryEstimate');
      if (output) output.textContent = 'Address changed. Recalculate the route estimate if needed.';
    });
  });
  document.getElementById('viewWishlist')?.addEventListener('click', handleAddToCart);
  const detailContainer = document.querySelector('#viewProductDetail .product-detail-container');
  if (detailContainer) {
    detailContainer.id = 'productDetailContent';
    detailContainer.replaceChildren();
  }
  detailContainer?.addEventListener('click', (e) => {
    const option = e.target.closest('.pdp-option-btn');
    if (option) chooseOption(option);
    else if (e.target.closest('[data-open-sizechart]')) openSizeChart();
  });
  document.getElementById('cartItems')?.addEventListener('click', (e) => {
    const action = e.target.closest('[data-cart-action]');
    const key = action?.closest('[data-line-key]')?.dataset.lineKey;
    if (!action || key === undefined) return;
    if (action.dataset.cartAction === 'remove') removeItem(key);
    else updateCartQty(key, action.dataset.cartAction === 'inc' ? 1 : -1);
  });
  window.addEventListener('popstate', handlePopState);
  document.querySelector('.header-back-action[role="button"]')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      marketBack();
    }
  });
  window.history.replaceState({ marketView: 'browse', index: 0 }, '', window.location.href);
  renderCart();
  renderWishlist();
  if (isAuthenticated()) hydrateMarketplaceBalance();
  fetchAndRenderProducts();
  // A link straight to a product (#product/12) or to the cart/orders/wishlist opens that view.
  const hash = window.location.hash;
  if (hash.startsWith('#product/')) showProductDetails(hash.split('/')[1], { fromHistory: true });
  else if (VIEW_HASHES.has(hash.slice(1))) switchMarketView(hash.slice(1), null, { fromHistory: true });
});

// Window Bridge Bindings
window.fetchAndRenderProducts = fetchAndRenderProducts;
window.filterCategory = filterCategory;
window.toggleVerifiedOnly = toggleVerifiedOnly;
window.addToCart = addToCart;
window.toggleWishlist = toggleWishlist;
window.toggleCategoryDropdown = toggleCategoryDropdown;
window.selectDropdownCategory = selectDropdownCategory;
window.toggleHeaderNavMenu = toggleHeaderNavMenu;
window.switchMarketView = switchMarketView;
window.toggleSortDropdown = toggleSortDropdown;
window.selectSortOption = selectSortOption;
window.updateCartQty = updateCartQty;
window.removeItem = removeItem;
window.changeMainImage = changeMainImage;
window.updatePdpQty = updatePdpQty;
window.showProductDetails = showProductDetails;
window.buyNowPdp = buyNowPdp;
window.marketBack = marketBack;
window.openSizeChart = openSizeChart;
window.switchPdpTab = switchPdpTab;
window.removeFromWishlist = removeFromWishlist;
window.clearWishlist = clearWishlist;
window.clearCart = clearCart;
window.placeOrder = placeOrder;
window.confirmOrder = confirmOrder;
window.cancelOrder = cancelOrder;
window.loadOrders = loadOrders;
window.openAIProductAssistant = openAIProductAssistant;