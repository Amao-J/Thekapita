/* ==========================================
   PROFILE CONTROLLER & TAB SWITCHING
   ========================================== */
import { refreshBalance, getBalanceDisplay } from '../state/ledger.js';
import { isAuthenticated, hydrateProfile, updateProfile, closeAccount, getCurrentUser, logout } from '../state/session.js';
import { ApiError } from '../api/client.js';
import { startTopup, topupLimitsHint, validateTopupAmount, TOPUP_MAX, TOPUP_MIN } from '../ui/topup.js';
import { renderWithdrawFlow } from './withdraw.js';
import { getSecurityStatus } from '../state/security.js';
import { openPinSetup, openPinChange, openPinReset } from '../ui/pinPad.js';

if (!isAuthenticated()) {
  window.location.href = 'auth.html';
}

async function hydrateBalance() {
  const balanceEl = document.getElementById('walletBalance');
  if (!balanceEl) return;
  try {
    await refreshBalance();
    if (!isBalanceMasked) balanceEl.textContent = getBalanceDisplay();
  } catch (err) {
    balanceEl.textContent = 'Unavailable';
    console.error('Could not load wallet balance:', err);
  }
}

// One place that paints the signed-in user into every data-profile-field on the page.
function paintIdentity(user) {
  if (!user) return;
  const fields = { fullName: user.full_name, kapitaId: user.kapita_id, email: user.email, phone: user.phone, handle: user.handle ? `@${user.handle}` : '' };
  for (const [key, value] of Object.entries(fields)) {
    document.querySelectorAll(`[data-profile-field="${key}"]`).forEach((el) => {
      el.textContent = value || '—';
    });
  }
  const bioEl = document.querySelector('.bio-text');
  if (bioEl) bioEl.textContent = user.bio || '';
}

async function hydrateIdentity() {
  try {
    paintIdentity(getCurrentUser()); // instant, from the stored session
    paintIdentity(await hydrateProfile());
  } catch (err) {
    console.error('Could not load profile:', err);
  }
}

document.addEventListener('DOMContentLoaded', () => {
  hydrateBalance();
  hydrateIdentity();
});


function switchTab(tabId, btnElement) {
  const panes = document.querySelectorAll('.tab-pane');
  panes.forEach(pane => pane.classList.remove('active'));

  const buttons = document.querySelectorAll('.tab-btn');
  buttons.forEach(btn => btn.classList.remove('active'));

  const selectedPane = document.getElementById(tabId);
  if (selectedPane) selectedPane.classList.add('active');
  if (btnElement) btnElement.classList.add('active');
}

/* Modal Dialog Controls */
function openQrModal() {
  const modal = document.getElementById('qrModal');
  if (modal) modal.classList.add('active');
}

function closeQrModal(event) {
  if (event && event.target !== event.currentTarget) return;
  const modal = document.getElementById('qrModal');
  if (modal) modal.classList.remove('active');
}

/* Balance Masking Toggle */
let isBalanceMasked = false;

function toggleBalanceVisibility() {
  const balanceEl = document.getElementById('walletBalance');
  const toggleBtn = document.querySelector('.eye-toggle');
  if (!balanceEl || !toggleBtn) return;

  isBalanceMasked = !isBalanceMasked;
  balanceEl.textContent = isBalanceMasked ? '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022' : getBalanceDisplay();
  const icon = document.getElementById('balanceEyeIcon');
  if (icon) icon.textContent = isBalanceMasked ? 'visibility_off' : 'visibility';
  toggleBtn.setAttribute('aria-pressed', String(isBalanceMasked));
  toggleBtn.setAttribute('aria-label', isBalanceMasked ? 'Show balance' : 'Hide balance');
}

/* ---- Wallet actions: Top up and Withdraw open dialogs right here on the profile page ---- */
const toast = (message, type = 'info') => (window.showToast ? window.showToast(message, type) : window.alert(message));

function setModalOpen(id, open) {
  const modal = document.getElementById(id);
  if (!modal) return null;
  modal.classList.toggle('active', open);
  modal.setAttribute('aria-hidden', String(!open));
  return modal;
}

function openTopupModal() {
  const amount = document.getElementById('topupAmount');
  const hint = document.getElementById('topupHint');
  document.getElementById('topupForm')?.reset();
  if (amount) {
    amount.min = String(TOPUP_MIN);
    amount.max = String(TOPUP_MAX);
    amount.removeAttribute('aria-invalid');
  }
  if (hint) hint.textContent = topupLimitsHint();
  setModalOpen('topupModal', true);
  amount?.focus();
}

function closeTopupModal(event) {
  if (event && event.target !== event.currentTarget) return; // a click inside the card must not close it
  setModalOpen('topupModal', false);
}

async function submitTopup(event) {
  event.preventDefault();
  const amountInput = document.getElementById('topupAmount');
  const channel = document.getElementById('topupChannel')?.value || 'bank_transfer';
  const submit = document.getElementById('topupSubmit');
  const amount = Number(amountInput?.value?.trim());
  const invalid = !amountInput?.value?.trim() ? 'Enter the amount you want to add.' : validateTopupAmount(amount);
  if (invalid) {
    amountInput?.setAttribute('aria-invalid', 'true');
    amountInput?.focus();
    toast(invalid, 'error');
    return;
  }
  amountInput.removeAttribute('aria-invalid');

  submit.disabled = true;
  submit.textContent = 'Opening checkout\u2026';
  try {
    const { redirected, bankTransfer } = await startTopup(amount, channel);
    if (bankTransfer) { closeTopupModal(); submit.disabled = false; submit.textContent = 'Continue to pay'; return; }
    if (redirected) return; // off to Flutterwave; the wallet page confirms the payment when you come back
    toast('Top-up request recorded. Your balance updates once the payment is confirmed.', 'info');
    closeTopupModal();
    hydrateBalance();
  } catch (err) {
    toast(err instanceof ApiError ? err.message : 'Could not start your top-up. Check your connection and try again.', 'error');
  }
  submit.disabled = false;
  submit.textContent = 'Continue to pay';
}

function openWithdrawModal() {
  const content = document.getElementById('withdrawContent');
  if (!content) return;
  setModalOpen('withdrawModal', true);
  content.replaceChildren();
  renderWithdrawFlow(content, { onChange: hydrateBalance, onClose: closeWithdrawModal });
}

function closeWithdrawModal(event) {
  if (event && event.target !== event.currentTarget) return;
  setModalOpen('withdrawModal', false);
  document.getElementById('withdrawContent')?.replaceChildren(); // the next opening starts a fresh form
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  closeTopupModal();
  closeWithdrawModal();
});

/* Clipboard Copy */
function copyKapitaId() {
  const id = getCurrentUser()?.kapita_id;
  if (!id) return;
  navigator.clipboard.writeText(id);
  alert(`theKapita ID (${id}) copied to clipboard!`);
}

function signOut() {
  logout();
  window.location.href = 'auth.html';
}

async function deleteAccount() {
  const confirmed = window.confirm(
    'Close and erase your profile? Your wallet must be empty. Your append-only financial ledger and transaction records will be retained. This cannot be undone.',
  );
  if (!confirmed) return;

  const button = document.querySelector('.danger-btn');
  if (button) button.disabled = true;
  try {
    await closeAccount();
    window.location.href = 'auth.html';
  } catch (err) {
    window.alert(err.message || 'Could not close your account. Please try again.');
  } finally {
    if (button) button.disabled = false;
  }
}

/* ==========================================
   DYNAMIC EDIT MODAL & LIVE DOM UPDATES
   ========================================== */

let currentEditSection = '';

// SECURITY: values read back from the DOM (name, bio, saved preferences)
// must never be interpolated into an HTML string to rebuild an <input>,
// because once any of those values can contain a double-quote or "<", it
// breaks out of the attribute and injects markup. Build the field with real
// DOM APIs instead, so the value always lands in the `value` property, not
// in parsed HTML.
function buildEditField(container, { id, label, type = 'text', value = '', required = true, readOnly = false }) {
  const group = document.createElement('div');
  group.className = 'form-group';
  const labelEl = document.createElement('label');
  labelEl.setAttribute('for', id);
  labelEl.textContent = label;
  const input = document.createElement('input');
  input.type = type;
  input.id = id;
  input.value = value;
  input.className = 'form-control';
  input.required = required;
  input.readOnly = readOnly;
  group.append(labelEl, input);
  container.appendChild(group);
}

function openEditModal(section) {
  currentEditSection = section;
  const modal = document.getElementById('editModal');
  const container = document.getElementById('dynamicFormFields');
  const title = document.getElementById('editModalTitle');

  if (!modal || !container) return;

  // 1. MAIN PROFILE
  if (section === 'main') {
    title.textContent = 'Edit Main Profile';
    const currentName = document.querySelector('.name-line h2')?.textContent.trim() || '';
    const currentBio = document.querySelector('.bio-text')?.textContent.trim() || '';

    container.innerHTML = '';
    buildEditField(container, { id: 'input1', label: 'Full Name', value: currentName });
    buildEditField(container, { id: 'input2', label: 'Bio / Tagline', value: currentBio, required: false });
  }
  
  // 2. EATS PROFILE
  else if (section === 'eats') {
    title.textContent = 'Edit theKapita Eats Profile';
    const rows = document.querySelectorAll('#serviceProfilesTab .service-profile-card:nth-child(1) .detail-row strong');

    container.innerHTML = '';
    buildEditField(container, { id: 'input1', label: 'Dietary Preference', value: rows[0]?.textContent.trim() || '' });
    buildEditField(container, { id: 'input2', label: 'Favorite Cuisine', value: rows[1]?.textContent.trim() || '' });
  }

  // 3. RIDE PROFILE
  else if (section === 'ride') {
    title.textContent = 'Edit theKapita Ride Profile';
    const rows = document.querySelectorAll('#serviceProfilesTab .service-profile-card:nth-child(2) .detail-row strong');

    container.innerHTML = '';
    buildEditField(container, { id: 'input1', label: 'Preferred Ride', value: rows[0]?.textContent.trim() || '' });
    buildEditField(container, { id: 'input2', label: 'Quiet Mode', value: rows[1]?.textContent.trim() || '' });
  }

  // 4. TALENT / JOBS PROFILE
  else if (section === 'talent') {
    title.textContent = 'Edit theKapita Talent Profile';
    const rows = document.querySelectorAll('#serviceProfilesTab .service-profile-card:nth-child(3) .detail-row strong');

    container.innerHTML = '';
    buildEditField(container, { id: 'input1', label: 'Primary Skill', value: rows[0]?.textContent.trim() || '' });
    buildEditField(container, { id: 'input2', label: 'Experience Level', value: rows[1]?.textContent.trim() || '' });
  }

  // 5. HEALTH PROFILE
  else if (section === 'health') {
    title.textContent = 'Edit theKapita Health Profile';
    const rows = document.querySelectorAll('#serviceProfilesTab .service-profile-card:nth-child(4) .detail-row strong');

    container.innerHTML = '';
    buildEditField(container, { id: 'input1', label: 'Blood Group', value: rows[0]?.textContent.trim() || '' });
    buildEditField(container, { id: 'input2', label: 'Emergency Contact', value: rows[1]?.textContent.trim() || '' });
  }

  // 6. PERSONAL DETAILS
  else if (section === 'personal') {
    title.textContent = 'Update Personal Details';
    const rows = document.querySelectorAll('#securityTab .kapita-card:nth-child(1) .detail-row strong');

    container.innerHTML = '';
    buildEditField(container, { id: 'input1', label: 'Full Name', value: rows[0]?.textContent.replace('✓', '').trim() || '' });
    buildEditField(container, { id: 'input2', label: 'Email Address (cannot be changed here)', type: 'email', value: rows[1]?.textContent.replace('✓', '').trim() || '', readOnly: true });
    buildEditField(container, { id: 'input3', label: 'Phone Number', type: 'tel', value: rows[2]?.textContent.replace('✓', '').trim() || '' });
  }

  modal.classList.add('active');
}

function closeEditModal(event) {
  if (event && event.target !== event.currentTarget) return;
  const modal = document.getElementById('editModal');
  if (modal) modal.classList.remove('active');
}

async function saveProfileChanges(event) {
  event.preventDefault();

  const val1 = document.getElementById('input1')?.value;
  const val2 = document.getElementById('input2')?.value;
  const val3 = document.getElementById('input3')?.value;

  if (currentEditSection === 'main') {
    const submitButton = event.currentTarget.querySelector('[type="submit"]');
    if (submitButton) submitButton.disabled = true;
    try {
      const user = await updateProfile({ full_name: val1.trim(), bio: val2.trim() });
      paintIdentity(user);
      closeEditModal();
    } catch (err) {
      alert(err.message || 'Could not save your profile. Please try again.');
    } finally {
      if (submitButton) submitButton.disabled = false;
    }
    return;
  }
  else if (currentEditSection === 'personal') {
    const submitButton = event.currentTarget.querySelector('[type="submit"]');
    if (submitButton) submitButton.disabled = true;
    try {
      // Email is read-only until email verification exists; name + phone persist.
      paintIdentity(await updateProfile({ full_name: val1.trim(), phone: val3.trim() }));
      closeEditModal();
    } catch (err) {
      alert(err.message || 'Could not save your details. Please try again.');
    } finally {
      if (submitButton) submitButton.disabled = false;
    }
    return;
  }
  else if (currentEditSection === 'eats') {
    const rows = document.querySelectorAll('#serviceProfilesTab .service-profile-card:nth-child(1) .detail-row strong');
    if (val1 && rows[0]) rows[0].textContent = val1;
    if (val2 && rows[1]) rows[1].textContent = val2;
  }
  else if (currentEditSection === 'ride') {
    const rows = document.querySelectorAll('#serviceProfilesTab .service-profile-card:nth-child(2) .detail-row strong');
    if (val1 && rows[0]) rows[0].textContent = val1;
    if (val2 && rows[1]) rows[1].textContent = val2;
  }
  else if (currentEditSection === 'talent') {
    const rows = document.querySelectorAll('#serviceProfilesTab .service-profile-card:nth-child(3) .detail-row strong');
    if (val1 && rows[0]) rows[0].textContent = val1;
    if (val2 && rows[1]) rows[1].textContent = val2;
  }
  else if (currentEditSection === 'health') {
    const rows = document.querySelectorAll('#serviceProfilesTab .service-profile-card:nth-child(4) .detail-row strong');
    if (val1 && rows[0]) rows[0].textContent = val1;
    if (val2 && rows[1]) rows[1].textContent = val2;
  }

  closeEditModal();
}

/* ---- Payment PIN card ---- */
async function refreshPinStatus() {
  const label = document.getElementById('pinStatus');
  if (!label) return;
  try {
    const s = await getSecurityStatus();
    label.textContent = s.locked_until ? 'Locked for a while after too many wrong tries' : s.pin_set ? 'On' : 'Not set';
    document.getElementById('pinSetBtn').hidden = s.pin_set;
    document.getElementById('pinChangeBtn').hidden = !s.pin_set;
    document.getElementById('pinResetBtn').hidden = !s.pin_set;
  } catch {
    label.textContent = 'Unavailable';
  }
}
refreshPinStatus();

/* ---- Window bridge: profile.html still calls these via inline onclick.
   Same pattern as auth.js/wallet.js — see auth.js for the full explanation.
   openApp() is not bridged here; it's defined in app.js, which is still a
   plain global <script> on this page (not yet converted to a module). */
window.openPinSetupDialog = () => openPinSetup().then(refreshPinStatus);
window.openPinChangeDialog = () => openPinChange().then(refreshPinStatus);
window.openPinResetDialog = () => openPinReset().then(refreshPinStatus);
window.switchTab = switchTab;
window.toggleBalanceVisibility = toggleBalanceVisibility;
window.openEditModal = openEditModal;
window.closeEditModal = closeEditModal;
window.saveProfileChanges = saveProfileChanges;
window.openTopupModal = openTopupModal;
window.closeTopupModal = closeTopupModal;
window.submitTopup = submitTopup;
window.openWithdrawModal = openWithdrawModal;
window.closeWithdrawModal = closeWithdrawModal;
window.openQrModal = openQrModal;
window.closeQrModal = closeQrModal;
window.copyKapitaId = copyKapitaId;
window.signOut = signOut;
window.deleteAccount = deleteAccount;