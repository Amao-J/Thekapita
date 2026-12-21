import { request, ApiError } from '../api/client.js';
import { authorizedRequest, getCurrentUser, isAuthenticated } from '../state/session.js';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { getReadNotificationIds, saveReadNotificationIds } from '../state/notificationRead.js';
import { uploadPhoto } from '../ui/image.js';

const NOTIFICATION_READ_KEY = 'kapita.notifications.haven.read.v1';

// Global Modal Functions
function openModal(id) {
  if ((id === 'vendorDashboardModal' || id === 'addPropertyModal') && !requireSignIn()) return;
  document.getElementById(id).classList.add("active");
  if (id === 'vendorDashboardModal') loadMyProperties();
}

function closeModal(id) {
  document.getElementById(id).classList.remove("active");
  if (id === 'detailModal') {
    stopAutoRotate();
    document.getElementById("modalPropVideo")?.pause();
  }
}

function requireSignIn() {
  if (isAuthenticated()) return true;
  alert("Please sign in to continue.");
  window.location.href = "auth.html";
  return false;
}

// Dashboard Tab Switcher
function switchDashTab(tabId, btnElement) {
  document.querySelectorAll('.dash-tab-content').forEach(tab => tab.classList.remove('active'));
  document.querySelectorAll('.dash-tab').forEach(btn => btn.classList.remove('active'));
  document.getElementById(tabId).classList.add('active');
  btnElement.classList.add('active');
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function setHtml(element, markup) {
  element.innerHTML = markup;
}

// =====================================
// BACKEND DATA LAYER  (/api/haven/*)
// =====================================
const FALLBACK_IMG = "https://images.unsplash.com/photo-1600585154340-be6161a56a0c?auto=format&fit=crop&w=1200&q=80";
const PAGE_SIZE = 100;

let propertiesDataset = [];
let myProperties = [];

function extractGalleryImages(p) {
  const candidates = [];
  if (Array.isArray(p.images)) {
    for (const entry of p.images) {
      if (typeof entry === "string" && entry.trim()) candidates.push(entry.trim());
      else if (entry && typeof entry.url === "string" && entry.url.trim()) candidates.push(entry.url.trim());
    }
  }
  if (typeof p.image_url === "string" && p.image_url.trim()) {
    candidates.unshift(p.image_url.trim());
  }
  const unique = [...new Set(candidates)];
  return unique.length ? unique : [FALLBACK_IMG];
}

function formatPrice(p) {
  const base = `₦${Number(p.price).toLocaleString()}`;
  return p.price_period === "year" ? `${base} / yr` : p.price_period === "night" ? `${base} / night` : base;
}

function formatSpecs(p) {
  const parts = [];
  if (p.bedrooms) parts.push(`${p.bedrooms} Bed${p.bedrooms === 1 ? "" : "s"}`);
  if (p.bathrooms) parts.push(`${p.bathrooms} Bath${p.bathrooms === 1 ? "" : "s"}`);
  if (p.parking) parts.push(`${p.parking} Parking`);
  if (p.area_sqm) parts.push(`${p.area_sqm} sqm`);
  return parts.length ? parts.join(" • ") : p.category_label;
}

// url -> small copy, so lists and thumbnail strips don't download full-size originals
function thumbFor(p, images) {
  const map = new Map();
  for (const e of Array.isArray(p.images) ? p.images : []) {
    if (e && e.url && e.thumb_url) map.set(String(e.url).trim(), e.thumb_url);
  }
  if (p.image_url && p.thumb_url) map.set(String(p.image_url).trim(), p.thumb_url);
  return images.map((u) => map.get(u) || u);
}

function toView(p) {
  const images = extractGalleryImages(p);
  const thumbs = thumbFor(p, images);
  return {
    id: p.id,
    title: p.title,
    intent: p.intent,
    price: formatPrice(p),
    numericPrice: p.price,
    location: p.city,
    address: p.address,
    specs: formatSpecs(p),
    beds: p.bedrooms,
    baths: p.bathrooms,
    titleDoc: p.title_doc_label,
    titleVerified: p.title_verified,
    agentVerified: p.agent_verified,
    featured: p.featured,
    img: images[0],
    thumb: thumbs[0],
    images,
    thumbs,
    contactPhone: p.contact_phone || "", // only on a listing's detail, and only when signed in
    rawImages: (p.images || []).map((i) => ({ id: i.id ?? null, url: i.url })),
    photoCount: p.image_count ?? images.length, // lists carry only the cover + a count; the full gallery loads when a listing opens
    videoUrl: p.video_url,
    bookmarked: p.bookmarked,
    vendorOwned: p.is_mine,
    status: p.status,
    statusLabel: p.status_label,
    desc: p.description || "No description provided.",
    rawDesc: p.description,
  };
}

const api = (path, opts) => (isAuthenticated() ? authorizedRequest(path, opts) : request(path, opts));

function errorMessage(err, fallback) {
  return err instanceof ApiError && err.message ? err.message : fallback;
}

async function loadProperties() {
  const grid = document.getElementById("propertyGrid");
  document.getElementById("propertyCountTag").textContent = "Loading listings...";
  setHtml(grid, `<div style="grid-column: 1 / -1; text-align: center; padding: 50px 20px; color: #64748b;">Loading properties…</div>`);
  try {
    const all = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = await api(`${ENDPOINTS.haven.properties}?limit=${PAGE_SIZE}&offset=${offset}`);
      all.push(...page);
      if (page.length < PAGE_SIZE) break;
    }
    propertiesDataset = all.map(toView);
  } catch (err) {
    propertiesDataset = [];
    document.getElementById("propertyCountTag").textContent = "Listings unavailable";
    setHtml(grid, `<div style="grid-column: 1 / -1; text-align: center; padding: 50px 20px; color: #64748b;">
      <p>${esc(errorMessage(err, "Could not load properties."))}</p>
      <button class="btn-card-primary" onclick="loadProperties()">Try again</button></div>`);
    updateBookmarkCount();
    return;
  }
  updateBookmarkCount();
  filterProperties();
}

async function loadMyProperties() {
  if (!isAuthenticated()) return;
  try {
    myProperties = (await authorizedRequest(ENDPOINTS.haven.mine)).map(toView);
  } catch (err) {
    alert(errorMessage(err, "Could not load your properties."));
    return;
  }
  renderDashboardListings();
}

let activeIntent = "all";
let currentEditPropId = null;
let showingOnlyBookmarks = false;
let activePillFilter = null;

// Hybrid Gallery & Single-Image 360 State
let galleryImages = [FALLBACK_IMG];
let galleryThumbs = [FALLBACK_IMG];
let galleryIndex = 0;
let currentPanX = -30;
let currentZoom = 1;
let autoRotateInterval = null;

document.addEventListener("DOMContentLoaded", () => {
  loadProperties();
  if (isAuthenticated()) loadMyProperties();
});

// =====================================
// VENDOR DASHBOARD LISTINGS CONTROLLER
// =====================================
function renderDashboardListings() {
  const container = document.getElementById("dashboardListingsContainer");
  setHtml(container, "");

  document.getElementById("dashTotalListings").textContent = myProperties.filter(p => p.status === "approved").length;

  if (myProperties.length === 0) {
    setHtml(container, `<div style="padding: 24px; text-align: center; color: #64748b; font-size: 13px;">You have not listed any property yet.</div>`);
    return;
  }

  myProperties.forEach(prop => {
    const row = document.createElement("div");
    row.className = "listing-row";
    const live = prop.status === "approved";
    const label = live ? (prop.titleVerified ? "Live & Verified" : "Live") : prop.status === "pending" ? "Pending Audit" : prop.statusLabel;

    setHtml(row, `
      <div class="listing-row-info">
        <img src="${esc(prop.img)}" alt="Prop" class="listing-row-img">
        <div>
          <strong style="font-size: 13px; display: block;">${esc(prop.title)}</strong>
          <span style="font-size: 11px; color: #64748b;">${esc(prop.price)} • ${esc(prop.location)}</span>
        </div>
      </div>
      <div style="display: flex; gap: 12px; align-items: center;">
        <span class="listing-row-status ${live ? 'status-active' : 'status-pending'}">${esc(label)}</span>
        <button onclick="openPhotosModal(${Number(prop.id)})" style="background: none; border: none; cursor: pointer; color: #64748b;" title="Manage photos (${Number(prop.photoCount)})">
          <span class="material-symbols-outlined" style="font-size: 18px;">photo_library</span>
        </button>
        <button onclick="openEditPropertyModal(${Number(prop.id)})" style="background: none; border: none; cursor: pointer; color: #64748b;" title="Edit Property">
          <span class="material-symbols-outlined" style="font-size: 18px;">edit</span>
        </button>
        <button onclick="handleArchiveProperty(${Number(prop.id)})" style="background: none; border: none; cursor: pointer; color: #64748b;" title="Remove Listing">
          <span class="material-symbols-outlined" style="font-size: 18px;">delete</span>
        </button>
      </div>
    `);
    container.appendChild(row);
  });
}

// =====================================
// PHOTO MANAGER
// =====================================
let photosPropId = null;

function setPhotosStatus(text) { document.getElementById("photosStatus").textContent = text; }

function renderPhotosGrid() {
  const prop = myProperties.find((p) => p.id === photosPropId);
  const grid = document.getElementById("photosGrid");
  if (!prop) return;
  const real = prop.rawImages;
  document.getElementById("photosModalHint").textContent = `${prop.photoCount} of ${MAX_PHOTOS} photos. The first is the cover.`;
  grid.replaceChildren(...real.map((photo, i) => {
    const cell = document.createElement("div");
    cell.style.cssText = "position:relative;";
    const img = document.createElement("img");
    img.src = photo.url;
    img.alt = `Photo ${i + 1}`;
    img.style.cssText = "width:100%;aspect-ratio:1;object-fit:cover;border-radius:10px;";
    cell.appendChild(img);
    if (photo.id !== null) {
      const del = document.createElement("button");
      del.type = "button";
      del.textContent = "✕";
      del.setAttribute("aria-label", `Remove photo ${i + 1}`);
      del.style.cssText = "position:absolute;top:4px;right:4px;border:none;border-radius:50%;width:26px;height:26px;cursor:pointer;background:rgba(0,0,0,.65);color:#fff;";
      del.onclick = () => handlePhotoDelete(photo.id);
      cell.appendChild(del);
    }
    return cell;
  }));
  document.getElementById("photosAdd").disabled = prop.photoCount >= MAX_PHOTOS;
}

async function openPhotosModal(id) {
  photosPropId = id;
  setPhotosStatus("");
  closeModal("vendorDashboardModal");
  openModal("photosModal");
  renderPhotosGrid();
}

async function handlePhotosAdd(input) {
  const prop = myProperties.find((p) => p.id === photosPropId);
  const files = [...input.files].slice(0, Math.max(0, MAX_PHOTOS - prop.photoCount));
  input.value = "";
  if (!files.length) return;
  const failed = await uploadListingPhotos(photosPropId, files, (n, total) => setPhotosStatus(`Uploading photo ${n} of ${total}...`));
  await loadMyProperties();
  renderPhotosGrid();
  setPhotosStatus(failed ? `${failed} photo${failed === 1 ? "" : "s"} could not be uploaded. Try again.` : "Photos added.");
}

async function handlePhotoDelete(imageId) {
  if (!confirm("Remove this photo?")) return;
  try {
    await authorizedRequest(ENDPOINTS.haven.photo(photosPropId, imageId), { method: "DELETE" });
  } catch (err) {
    setPhotosStatus(errorMessage(err, "Could not remove the photo."));
    return;
  }
  await loadMyProperties();
  renderPhotosGrid();
  setPhotosStatus("Photo removed.");
}

// =====================================
// EDIT PROPERTY LOGIC
// =====================================
function openEditPropertyModal(id) {
  const prop = myProperties.find(p => p.id === id);
  if (!prop) return;
  currentEditPropId = id;

  document.getElementById("editPropTitle").value = prop.title;
  document.getElementById("editPropIntent").value = prop.intent;
  document.getElementById("editPropPrice").value = prop.numericPrice;
  document.getElementById("editPropLocation").value = prop.location;
  document.getElementById("editPropDesc").value = prop.rawDesc || "";
  document.getElementById("editPropBeds").value = prop.beds || "";
  document.getElementById("editPropBaths").value = prop.baths || "";

  closeModal("vendorDashboardModal");
  openModal("editPropertyModal");
}

async function handleEditProperty(e) {
  e.preventDefault();
  const prop = myProperties.find(p => p.id === currentEditPropId);
  if (!prop) return;

  const submit = e.target.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    await authorizedRequest(ENDPOINTS.haven.property(prop.id), {
      method: "PATCH",
      body: {
        title: document.getElementById("editPropTitle").value.trim(),
        intent: document.getElementById("editPropIntent").value,
        price: document.getElementById("editPropPrice").value,
        city: document.getElementById("editPropLocation").value.trim(),
        description: document.getElementById("editPropDesc").value,
        bedrooms: Number(document.getElementById("editPropBeds").value || 0),
        bathrooms: Number(document.getElementById("editPropBaths").value || 0),
      },
    });
  } catch (err) {
    alert(errorMessage(err, "Could not update the property."));
    return;
  } finally {
    submit.disabled = false;
  }

  await Promise.all([loadProperties(), loadMyProperties()]);
  closeModal("editPropertyModal");
  openModal("vendorDashboardModal");
  alert("Property updated successfully.");
}

async function handleArchiveProperty(id) {
  const prop = myProperties.find(p => p.id === id);
  if (!prop || !confirm(`Remove '${prop.title}' from Haven? This cannot be undone from here.`)) return;
  try {
    await authorizedRequest(ENDPOINTS.haven.property(id), { method: "DELETE" });
  } catch (err) {
    alert(errorMessage(err, "Could not remove the property."));
    return;
  }
  await Promise.all([loadProperties(), loadMyProperties()]);
}

// =====================================
// ADD NEW PROPERTY LOGIC
// =====================================
const MAX_PHOTOS = 10;

function handleNewPhotosChange(input) {
  const files = [...input.files];
  const box = document.getElementById("newPropPhotoPreview");
  if (files.length > MAX_PHOTOS) {
    alert(`You can add up to ${MAX_PHOTOS} photos. Only the first ${MAX_PHOTOS} will be used.`);
  }
  box.replaceChildren(...files.slice(0, MAX_PHOTOS).map((file, i) => {
    const img = document.createElement("img");
    img.src = URL.createObjectURL(file);
    img.alt = `Photo ${i + 1}`;
    img.style.cssText = `width:64px;height:64px;object-fit:cover;border-radius:8px;${i === 0 ? "outline:2px solid #00a86b;" : ""}`;
    img.onload = () => URL.revokeObjectURL(img.src);
    return img;
  }));
}

/** Uploads files to a listing one by one. Returns how many failed (the listing itself already exists). */
async function uploadListingPhotos(propertyId, files, onProgress) {
  let failed = 0;
  for (let i = 0; i < files.length; i += 1) {
    onProgress?.(i + 1, files.length);
    try {
      await uploadPhoto(files[i], {
        issue: (spec) => authorizedRequest(ENDPOINTS.haven.photoUploadUrl(propertyId), { method: "POST", body: spec }),
        confirm: (key) => authorizedRequest(ENDPOINTS.haven.photos(propertyId), { method: "POST", body: { key } }),
      });
    } catch (err) {
      failed += 1;
      console.warn("Photo upload failed", err);
    }
  }
  return failed;
}

async function handleAddProperty(e) {
  e.preventDefault();
  const form = e.target;
  const submit = form.querySelector('[type="submit"]');
  const value = (id) => document.getElementById(id).value;

  const photos = [...document.getElementById("newPropPhotos").files].slice(0, MAX_PHOTOS);
  submit.disabled = true;
  let created;
  try {
    created = await authorizedRequest(ENDPOINTS.haven.properties, {
      method: "POST",
      body: {
        title: value("newPropTitle").trim(),
        category: value("newPropCategory"),
        intent: value("newPropIntent"),
        price: value("newPropPrice"),
        negotiable: document.getElementById("priceNegotiable").checked,
        address: value("newPropAddress").trim(),
        city: value("newPropLocation").trim(),
        bedrooms: Number(value("newPropBeds") || 0),
        bathrooms: Number(value("newPropBaths") || 0),
        description: value("newPropDesc"),
        title_doc: value("newPropDocType"),
      },
    });
  } catch (err) {
    alert(errorMessage(err, "Could not submit the property."));
    return;
  }

  let failedPhotos = 0;
  try {
    failedPhotos = await uploadListingPhotos(created.id, photos, (n, total) => { submit.textContent = `Uploading photo ${n} of ${total}...`; });
  } finally {
    submit.disabled = false;
    submit.textContent = "Submit Listing for Title Audit & Publication";
  }

  form.reset();
  document.getElementById("newPropPhotoPreview").replaceChildren();
  await Promise.all([loadProperties(), loadMyProperties()]);
  closeModal("addPropertyModal");
  switchDashTab('dashListings', document.querySelectorAll('.dash-tab')[1]);
  openModal("vendorDashboardModal");

  const photoNote = failedPhotos ? ` ${failedPhotos} photo${failedPhotos === 1 ? "" : "s"} could not be uploaded: add ${failedPhotos === 1 ? "it" : "them"} from the Photos button on your listing.` : "";
  alert((created.status === "approved"
    ? `Property '${created.title}' is now live.`
    : `Property '${created.title}' submitted successfully. It is currently under Title Verification and will go live shortly.`) + photoNote);
}

// Filter & Render Property Grid
function renderProperties(items) {
  const grid = document.getElementById("propertyGrid");
  setHtml(grid, "");
  document.getElementById("propertyCountTag").textContent = `${items.length} Listings Found`;

  if (items.length === 0) {
    setHtml(grid, `
      <div style="grid-column: 1 / -1; text-align: center; padding: 50px 20px; color: #64748b;">
        <span class="material-symbols-outlined" style="font-size: 48px; margin-bottom: 8px;">home_work</span>
        <p>No verified properties found matching your search parameters.</p>
      </div>
    `);
    return;
  }

  items.forEach(item => {
    const card = document.createElement("div");
    card.className = `property-card ${item.featured ? 'featured' : ''}`;
    const pillLabel = item.photoCount > 1 ? `${item.photoCount} Photos` : "View Gallery";

    setHtml(card, `
      ${item.featured ? '<span class="featured-badge">FEATURED</span>' : ''}
      <button class="btn-card-bookmark ${item.bookmarked ? 'bookmarked' : ''}" onclick="event.stopPropagation(); toggleBookmark(${item.id})">
        <span class="material-symbols-outlined" style="font-size: 18px;">bookmark</span>
      </button>
      <div class="property-img-wrapper" onclick="openDetailModal(${item.id})">
        ${item.videoUrl
          ? `<video src="${esc(item.videoUrl)}" class="property-img" controls playsinline preload="metadata" onclick="event.stopPropagation()" aria-label="${esc(item.title)} video"></video>`
          : `<img src="${esc(item.thumb || item.img)}" class="property-img" alt="${esc(item.title)}" loading="lazy" decoding="async">`}
        <div class="virtual-tour-pill">
          <span class="material-symbols-outlined" style="font-size: 14px;">photo_library</span>
          <span>${esc(pillLabel)}</span>
        </div>
      </div>
      <div class="property-info-body">
        <div class="property-price">${esc(item.price)}</div>
        <div class="property-title">${esc(item.title)}</div>
        <div class="property-location">
          <span class="material-symbols-outlined" style="font-size: 14px;">location_on</span>
          <span>${esc(item.location)}</span>
        </div>
        <div class="property-specs-row">
          <span class="spec-item">
            <span class="material-symbols-outlined" style="font-size: 16px;">bed</span>
            ${esc(item.specs)}
          </span>
        </div>
        <div class="badges-row">
          <span class="badge-title-verified">
            <span class="material-symbols-outlined" style="font-size: 12px;">verified</span>
            ${esc(item.titleVerified ? item.titleDoc : `${item.titleDoc} (audit pending)`)}
          </span>
          ${item.agentVerified ? '<span class="badge-agent-verified"><span class="material-symbols-outlined" style="font-size: 12px;">badge</span>Verified Agent</span>' : ''}
        </div>
        <div class="card-footer-actions">
          <button class="btn-card-primary" onclick="openDetailModal(${item.id})">Inspect & View</button>
          <button class="btn-card-secondary" onclick="openScheduleModal(${item.id})">Book Viewing</button>
        </div>
      </div>
    `);
    grid.appendChild(card);
  });
}

function filterProperties() {
  const query = document.getElementById("propertySearchInput").value.toLowerCase();
  const maxBudget = Number(document.getElementById("budgetSearchInput").value);

  const filtered = propertiesDataset.filter(p => {
    const matchesIntent = (activeIntent === "all") || (p.intent === activeIntent);
    const matchesSearch = p.title.toLowerCase().includes(query) ||
                          p.location.toLowerCase().includes(query) ||
                          p.titleDoc.toLowerCase().includes(query);
    const matchesBudget = !maxBudget || p.numericPrice <= maxBudget;
    const matchesBookmark = !showingOnlyBookmarks || p.bookmarked;

    let matchesPill = true;
    if (activePillFilter) {
      matchesPill = p.titleDoc.toLowerCase().includes(activePillFilter.toLowerCase()) ||
                    p.title.toLowerCase().includes(activePillFilter.toLowerCase()) ||
                    p.intent.toLowerCase().includes(activePillFilter.toLowerCase());
    }

    return matchesIntent && matchesSearch && matchesBudget && matchesBookmark && matchesPill;
  });

  renderProperties(filtered);
}

function setIntent(intent, btn) {
  activeIntent = intent;
  document.querySelectorAll(".intent-btn").forEach(b => b.classList.remove("active"));
  btn.classList.add("active");
  filterProperties();
}

function togglePillFilter(btn, keyword) {
  if (activePillFilter === keyword) {
    activePillFilter = null;
    btn.classList.remove("active");
  } else {
    document.querySelectorAll(".pill-btn").forEach(b => b.classList.remove("active"));
    activePillFilter = keyword;
    btn.classList.add("active");
  }
  filterProperties();
}

async function toggleBookmark(id) {
  const item = propertiesDataset.find(p => p.id === id);
  if (!item || !requireSignIn()) return;
  const next = !item.bookmarked;
  item.bookmarked = next;
  updateBookmarkCount();
  filterProperties();
  try {
    await authorizedRequest(ENDPOINTS.haven.bookmark(id), { method: next ? "POST" : "DELETE" });
  } catch (err) {
    item.bookmarked = !next;
    updateBookmarkCount();
    filterProperties();
    alert(errorMessage(err, "Could not update your saved properties."));
  }
}

function updateBookmarkCount() {
  const count = propertiesDataset.filter(p => p.bookmarked).length;
  document.getElementById("bookmarkCount").textContent = count;
}

function showAllProperties() {
  showingOnlyBookmarks = false;
  document.getElementById("navAllBtn").classList.add("active");
  document.getElementById("navBookmarksBtn").classList.remove("active");
  filterProperties();
}

function showBookmarkedProperties() {
  showingOnlyBookmarks = true;
  document.getElementById("navBookmarksBtn").classList.add("active");
  document.getElementById("navAllBtn").classList.remove("active");
  filterProperties();
}

// AI Search Console
function executeAISearch() {
  const query = document.getElementById("propertySearchInput").value.toLowerCase();
  const banner = document.getElementById("aiParsedBanner");
  const text = document.getElementById("aiParsedText");

  if (!query.trim()) {
    banner.classList.remove("active");
    filterProperties();
    return;
  }

  banner.classList.add("active");
  text.textContent = `AI Intent Parsed: Matching property listings by budget, commute & legal verification for "${query}"`;
  filterProperties();
}

function handleSearchKeyup(e) {
  if (e.key === "Enter") executeAISearch();
  else filterProperties();
}

// Hybrid Viewer: Multi-Image Slider when >1 image, 360 Pan when 1 image
function hasMultipleImages() {
  return galleryImages.length > 1;
}

function syncViewerMode() {
  const container = document.getElementById("virtual360Container");
  const imgEl = document.getElementById("modalPropImg");
  const statusEl = document.getElementById("panStatusText");
  const modeIconEl = document.getElementById("viewerModeIcon");
  const autoBtn = document.getElementById("autoRotateBtn");
  const prevBtn = document.getElementById("viewerPrevBtn");
  const nextBtn = document.getElementById("viewerNextBtn");
  const stripEl = document.getElementById("galleryThumbStrip");

  const multi = hasMultipleImages();
  stopAutoRotate();

  if (container) {
    container.classList.toggle("multi-image-mode", multi);
  }

  if (multi) {
    galleryIndex = Math.max(0, Math.min(galleryIndex, galleryImages.length - 1));
    imgEl.src = galleryImages[galleryIndex];
    imgEl.style.left = "0%";
    imgEl.style.transform = `scale(${currentZoom})`;

    if (modeIconEl) modeIconEl.textContent = "photo_library";
    if (statusEl) statusEl.textContent = `Photo ${galleryIndex + 1} of ${galleryImages.length}`;
    if (autoBtn) autoBtn.disabled = true;
    if (prevBtn) prevBtn.disabled = galleryIndex === 0;
    if (nextBtn) nextBtn.disabled = galleryIndex === galleryImages.length - 1;

    if (stripEl) {
      setHtml(stripEl, galleryImages.map((src, idx) => `
        <button type="button" class="gallery-thumb-btn ${idx === galleryIndex ? 'active' : ''}" onclick="selectPropertyImage(${idx})" aria-label="View image ${idx + 1}">
          <img src="${esc(galleryThumbs[idx] || src)}" alt="Thumbnail ${idx + 1}">
        </button>
      `).join(""));
    }
  } else {
    imgEl.src = galleryImages[0] || FALLBACK_IMG;
    if (modeIconEl) modeIconEl.textContent = "360";
    if (statusEl) statusEl.textContent = "Pan View (Arrows, Zoom, or Auto-Rotate)";
    if (autoBtn) autoBtn.disabled = false;
    if (prevBtn) prevBtn.disabled = false;
    if (nextBtn) nextBtn.disabled = false;
    if (stripEl) setHtml(stripEl, "");
    apply360Transform();
  }
}

function handleViewerPrev() {
  if (hasMultipleImages()) {
    if (galleryIndex > 0) {
      galleryIndex -= 1;
      syncViewerMode();
    }
  } else {
    pan360(25);
  }
}

function handleViewerNext() {
  if (hasMultipleImages()) {
    if (galleryIndex < galleryImages.length - 1) {
      galleryIndex += 1;
      syncViewerMode();
    }
  } else {
    pan360(-25);
  }
}

function selectPropertyImage(idx) {
  if (!hasMultipleImages()) return;
  if (idx >= 0 && idx < galleryImages.length) {
    galleryIndex = idx;
    syncViewerMode();
  }
}

let scheduleTargetId = null; // the property the "Book" buttons act on

function openDetailModal(id) {
  const item = propertiesDataset.find(p => p.id === id);
  if (!item) return;
  scheduleTargetId = id;

  document.getElementById("modalPropTitle").textContent = item.title;
  document.getElementById("modalPropLocation").textContent = item.location;
  document.getElementById("modalPropPrice").textContent = item.price;

  const video = document.getElementById("modalPropVideo");
  video.pause();
  if (item.videoUrl) {
    video.src = item.videoUrl;
    video.hidden = false;
  } else {
    video.removeAttribute("src");
    video.hidden = true;
  }

  galleryImages = item.images && item.images.length ? item.images : [item.img || FALLBACK_IMG];
  galleryThumbs = item.images && item.images.length ? item.thumbs : galleryImages;
  galleryIndex = 0;
  currentPanX = -30;
  currentZoom = 1;

  syncViewerMode();
  document.getElementById("modalPropDescription").textContent = item.desc;
  document.getElementById("modalPropTitleBadge").textContent = item.titleDoc;
  renderContact(item);

  openModal("detailModal");
  loadFullGallery(item);
}

// Contact buttons: a number only comes back for signed-in users, so visitors are asked to sign in.
function renderContact(item) {
  const box = document.getElementById("modalPropContact");
  if (!box) return;
  if (item.vendorOwned) { box.hidden = true; return; }
  if (!isAuthenticated()) {
    setHtml(box, '<span class="detail-contact-note">Sign in to call or WhatsApp the agent.</span>');
    box.hidden = false;
    return;
  }
  if (!item.contactPhone) { box.hidden = true; return; }
  const digits = item.contactPhone.replace(/\D/g, "");
  const text = encodeURIComponent(`Hello, I found "${item.title}" (${item.price}) on theKapita and I am interested.`);
  setHtml(box, `
    <a class="btn-contact btn-contact-call" href="tel:${esc(item.contactPhone)}">
      <span class="material-symbols-outlined" style="font-size: 18px;">call</span>Call
    </a>
    <a class="btn-contact btn-contact-wa" href="https://wa.me/${esc(digits)}?text=${text}" target="_blank" rel="noopener noreferrer">
      <span class="material-symbols-outlined" style="font-size: 18px;">chat</span>WhatsApp
    </a>`);
  box.hidden = false;
}

// The list only carries a small cover and no phone number; fetch the whole listing for the one that was just opened.
async function loadFullGallery(item) {
  try {
    const full = toView(await (isAuthenticated() ? authorizedRequest : request)(ENDPOINTS.haven.property(item.id)));
    item.images = full.images;
    item.thumbs = full.thumbs;
    item.contactPhone = full.contactPhone;
    if (scheduleTargetId === item.id) { // still looking at this listing
      renderContact(item);
      if (item.photoCount > 1) {
        galleryImages = full.images;
        galleryThumbs = full.thumbs;
        galleryIndex = 0;
        syncViewerMode();
      }
    }
  } catch {
    // keep showing the cover: a failed gallery fetch should not break the detail view
  }
}

function pan360(offset) {
  currentPanX += offset;
  if (currentPanX > 0) currentPanX = 0;
  if (currentPanX < -60) currentPanX = -60;
  apply360Transform();
}

function zoom360(factor) {
  currentZoom += factor;
  if (currentZoom < 0.8) currentZoom = 0.8;
  if (currentZoom > 1.6) currentZoom = 1.6;
  if (hasMultipleImages()) {
    syncViewerMode();
  } else {
    apply360Transform();
  }
}

function apply360Transform() {
  const img = document.getElementById("modalPropImg");
  if (img && !hasMultipleImages()) {
    img.style.left = `${currentPanX}%`;
    img.style.transform = `scale(${currentZoom})`;
  }
}

function toggleAutoRotate() {
  if (hasMultipleImages()) return;
  if (autoRotateInterval) {
    stopAutoRotate();
  } else {
    const icon = document.getElementById("autoRotateIcon");
    if (icon) icon.style.color = "var(--emerald)";
    autoRotateInterval = setInterval(() => {
      currentPanX -= 1;
      if (currentPanX < -60) currentPanX = 0;
      apply360Transform();
    }, 80);
  }
}

function stopAutoRotate() {
  if (autoRotateInterval) {
    clearInterval(autoRotateInterval);
    autoRotateInterval = null;
    const icon = document.getElementById("autoRotateIcon");
    if (icon) icon.style.color = "#ffffff";
  }
}

function openScheduleModal(id) {
  if (id != null) scheduleTargetId = id;
  const item = propertiesDataset.find(p => p.id === scheduleTargetId);
  if (!item) return;
  if (!isAuthenticated()) {
    alert("Please sign in to book a viewing.");
    return;
  }
  if (item.vendorOwned) {
    alert("This is your own listing.");
    return;
  }
  closeModal("detailModal");
  const user = getCurrentUser() || {};
  const set = (id, v) => { const el = document.getElementById(id); if (el && !el.value) el.value = v || ""; };
  set("inspectionName", user.full_name);
  set("inspectionPhone", user.phone);
  const dateInput = document.getElementById("inspectionDate");
  const iso = (d) => d.toISOString().slice(0, 10);
  dateInput.min = iso(new Date());
  dateInput.max = iso(new Date(Date.now() + 60 * 86400000));
  openModal("scheduleModal");
}

async function handleScheduleSubmit(e) {
  e.preventDefault();
  const value = (id) => document.getElementById(id).value;
  const submit = e.target.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    const res = await authorizedRequest(ENDPOINTS.haven.inspection(scheduleTargetId), {
      method: "POST",
      body: {
        date: value("inspectionDate"),
        time_slot: value("inspectionTime"),
        viewing_type: value("viewingTypeSelect"),
        name: value("inspectionName").trim(),
        phone: value("inspectionPhone").trim(),
        note: value("inspectionNote").trim(),
      },
    });
    closeModal("scheduleModal");
    alert(`${res.message}\nReference: ${res.reference}`);
  } catch (err) {
    alert(errorMessage(err, "Could not send your viewing request."));
  } finally {
    submit.disabled = false;
  }
}

function handleValuationCalculate(e) {
  e.preventDefault();
  document.getElementById("valuationResultBox").style.display = "block";
}

function handleLegalCheckSubmit(e) {
  e.preventDefault();
  const fileNo = document.getElementById("titleFileNo").value;
  alert(`Legal search dispatched for Title File '${fileNo}'. Search results will be emailed in 24 hours.`);
  closeModal("legalCheckModal");
}

function triggerEscrowFlow() {
  alert("Redirecting to Escrow-backed secure payment contract generator...");
}

// Notification Helpers
function toggleNotifDropdown() {
  document.getElementById("notifDropdown").classList.toggle("active");
}

function markNotificationRead(id) {
  const dropdown = document.getElementById('notifDropdown');
  const item = document.getElementById(id);
  if (!dropdown || !item || !dropdown.contains(item)) return;
  const ids = getReadNotificationIds(NOTIFICATION_READ_KEY);
  ids.add(item.id);
  saveReadNotificationIds(NOTIFICATION_READ_KEY, ids);
  item.classList.add("read");
  updateNotifBadge();
}

function markAllNotificationsRead() {
  const items = Array.from(document.querySelectorAll("#notifDropdown .notif-item"));
  const ids = getReadNotificationIds(NOTIFICATION_READ_KEY);
  items.forEach((item) => {
    ids.add(item.id);
    item.classList.add("read");
  });
  saveReadNotificationIds(NOTIFICATION_READ_KEY, ids);
  updateNotifBadge();
}

function updateNotifBadge() {
  const unread = document.querySelectorAll("#notifDropdown .notif-item:not(.read)").length;
  const badge = document.getElementById("notifBadge");
  if (badge) {
    badge.textContent = String(unread);
    badge.style.display = unread ? '' : 'none';
  }
  const markAll = document.querySelector("#notifDropdown .notif-header button");
  if (markAll) markAll.hidden = unread === 0;
}

function restoreNotificationReadState() {
  const ids = getReadNotificationIds(NOTIFICATION_READ_KEY);
  document.querySelectorAll("#notifDropdown .notif-item").forEach((item) => {
    item.classList.toggle("read", ids.has(item.id));
  });
  updateNotifBadge();
}

Object.assign(window, {
  closeModal, executeAISearch, handleAddProperty, handleArchiveProperty, handleEditProperty,
  handleLegalCheckSubmit, handleScheduleSubmit, handleSearchKeyup, handleValuationCalculate,
  handleNewPhotosChange, handlePhotoDelete, handlePhotosAdd, openPhotosModal,
  handleViewerNext, handleViewerPrev, loadProperties, markAllNotificationsRead,
  markNotificationRead, openDetailModal, openEditPropertyModal, openModal, openScheduleModal,
  pan360, selectPropertyImage, setIntent, showAllProperties, showBookmarkedProperties,
  switchDashTab, toggleAutoRotate, toggleBookmark, toggleNotifDropdown, togglePillFilter,
  triggerEscrowFlow, zoom360,
});

restoreNotificationReadState();
