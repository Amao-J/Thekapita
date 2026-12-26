/* ==========================================
   THEKAPITA PAY WALLET INTERACTION ENGINE
   ========================================== */
import { refreshBalance, getBalance, getBalanceDisplay, verifyFunding, sendMoney, lookupRecipient, loadTransactions, loadWalletAnalytics } from '../state/ledger.js';
import { isAuthenticated, getCurrentUser, hydrateProfile, authorizedRequest } from '../state/session.js';
import { formatCurrency } from '@thekapita/shared/currency';
import { renderKapitaQr } from '../ui/kapitaQr.js';
import { showTransferReceipt, exportReceipt } from '../ui/receipt.js';
import { BrowserQRCodeReader } from '@zxing/browser';
import { ApiError, newIdempotencyKey } from '../api/client.js';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { showToast } from './app.js';
import { renderWithdrawFlow } from './withdraw.js';
import { startTopup, validateTopupAmount, topupLimitsHint, TOPUP_MIN, TOPUP_MAX } from '../ui/topup.js';
import { billKindForCategory, fetchSavedBillBeneficiaries } from './billsLive.js';

// Gate the page: if no token, redirect to auth
if (!isAuthenticated()) {
  window.location.href = 'auth.html';
}

let isWalletBalanceMasked = false;
let activeCategoryFilter = 'all';
let currentSearchQuery = '';
let qrScannerControls = null;
let qrReader = null;
let recipientsData = [];
let transactions = [];
let currentTxReceipt = null;
let txFilter = 'all';

function notify(message, type = 'info', duration) {
  if (typeof showToast === 'function') {
    showToast(message, type, duration);
  } else if (typeof window.showToast === 'function') {
    window.showToast(message, type, duration);
  }
}

function setFieldInvalid(input, invalid) {
  if (!input) return;
  input.classList.toggle('is-invalid', Boolean(invalid));
  input.setAttribute('aria-invalid', invalid ? 'true' : 'false');
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeJs(str) {
  return String(str ?? '').replace(/'/g, "\\'");
}

/* --------------------------------------------------------------------------
   STYLED SELECT / CUSTOM OPEN DROPDOWN ENGINE
   -------------------------------------------------------------------------- */
function closeAllCustomSelects(exceptWrapper = null) {
  document.querySelectorAll('.kapita-custom-select.open').forEach((el) => {
    if (el === exceptWrapper) return;
    el.classList.remove('open');
    el.querySelector('.kapita-select-trigger')?.setAttribute('aria-expanded', 'false');
    el.querySelectorAll('.kapita-select-option.focused').forEach((opt) => opt.classList.remove('focused'));
  });
}

function enhanceStyledSelects(root = document) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  const selects = root.querySelectorAll('select.form-control:not([data-enhanced="true"]), select:not([data-enhanced="true"])');

  selects.forEach((select) => {
    if (!select.parentNode) return;
    select.setAttribute('data-enhanced', 'true');
    if (!select.classList.contains('form-control')) {
      select.classList.add('form-control');
    }
    select.classList.add('kapita-select-native', 'kapita-select-hidden');

    const wrapper = document.createElement('div');
    wrapper.className = 'kapita-custom-select';

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'kapita-select-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    if (select.disabled) trigger.disabled = true;

    const labelEl = select.id ? document.querySelector(`label[for="${select.id}"]`) : null;
    if (labelEl) {
      if (!labelEl.id) labelEl.id = `kapita-label-${select.id}`;
      trigger.setAttribute('aria-labelledby', labelEl.id);
    }

    const valueText = document.createElement('span');
    valueText.className = 'kapita-select-value';

    const chevron = document.createElement('span');
    chevron.className = 'material-symbols-outlined kapita-select-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.textContent = 'expand_more';

    trigger.append(valueText, chevron);

    const listbox = document.createElement('ul');
    listbox.className = 'kapita-select-listbox';
    listbox.setAttribute('role', 'listbox');

    const optionEls = Array.from(select.options).map((opt, idx) => {
      const li = document.createElement('li');
      li.className = 'kapita-select-option';
      li.setAttribute('role', 'option');
      li.dataset.value = opt.value;
      li.dataset.index = String(idx);
      li.setAttribute('aria-selected', opt.selected ? 'true' : 'false');
      li.textContent = opt.textContent;

      if (opt.selected) valueText.textContent = opt.textContent;

      li.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (opt.disabled) return;
        select.value = opt.value;
        select.selectedIndex = idx;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        syncFromSelect();
        closeAllCustomSelects();
        trigger.focus();
      });

      listbox.appendChild(li);
      return li;
    });

    if (!valueText.textContent && select.options[0]) {
      valueText.textContent = select.options[0].textContent;
    }

    const syncFromSelect = () => {
      const current = select.options[select.selectedIndex];
      if (current) valueText.textContent = current.textContent;
      optionEls.forEach((li, idx) => {
        const isSelected = idx === select.selectedIndex || li.dataset.value === select.value;
        li.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      });
    };

    const focusOptionAt = (index) => {
      const clamped = Math.min(Math.max(index, 0), optionEls.length - 1);
      optionEls.forEach((li) => li.classList.remove('focused'));
      const target = optionEls[clamped];
      if (target) {
        target.classList.add('focused');
        target.scrollIntoView({ block: 'nearest' });
      }
      return clamped;
    };

    select.addEventListener('change', syncFromSelect);

    trigger.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (trigger.disabled) return;
      const willOpen = !wrapper.classList.contains('open');
      closeAllCustomSelects(willOpen ? wrapper : null);
      if (willOpen) {
        wrapper.classList.add('open');
        trigger.setAttribute('aria-expanded', 'true');
        focusOptionAt(Math.max(select.selectedIndex, 0));
      }
    });

    trigger.addEventListener('keydown', (e) => {
      const isOpen = wrapper.classList.contains('open');
      if (e.key === 'Escape' && isOpen) {
        e.preventDefault();
        closeAllCustomSelects();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!isOpen) {
          closeAllCustomSelects(wrapper);
          wrapper.classList.add('open');
          trigger.setAttribute('aria-expanded', 'true');
        }
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        const nextIdx = Math.min(
          Math.max((select.selectedIndex >= 0 ? select.selectedIndex : 0) + delta, 0),
          select.options.length - 1,
        );
        select.selectedIndex = nextIdx;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        syncFromSelect();
        focusOptionAt(nextIdx);
      } else if (e.key === 'Enter' && isOpen) {
        e.preventDefault();
        closeAllCustomSelects();
      }
    });

    select.parentNode.insertBefore(wrapper, select);
    wrapper.append(trigger, listbox, select);
  });
}

function observeModalSelects() {
  const modalContent = document.getElementById('walletModalContent');
  if (!modalContent || typeof MutationObserver === 'undefined') return;
  const observer = new MutationObserver(() => {
    enhanceStyledSelects(modalContent);
  });
  observer.observe(modalContent, { childList: true, subtree: true });
}

document.addEventListener('click', (e) => {
  if (!e.target.closest('.kapita-custom-select')) {
    closeAllCustomSelects();
  }
});

/* --------------------------------------------------------------------------
0. LIVE HYDRATION ENGINE & SKELETON RENDERERS
   -------------------------------------------------------------------------- */

async function hydrateBalance() {
  const balanceEl = document.getElementById('mainWalletBalance');
  if (!balanceEl) return;

  balanceEl.innerHTML = `<span class="balance-spinner">Loading...</span>`;

  try {
    await refreshBalance();
    if (!isWalletBalanceMasked) {
      balanceEl.textContent = getBalanceDisplay();
    }
    renderWalletLimits();
  } catch {
    balanceEl.textContent = 'Unavailable';
    notify('Could not load live wallet balance from backend.', 'error');
  }
}

function renderWalletLimits() {
  const balance = getBalance();
  const daily = document.getElementById('dailyTransferLimit');
  const monthly = document.getElementById('monthlyTransferLimit');
  if (daily) daily.textContent = formatCurrency(balance.dailyLimit ?? 0);
  if (monthly) monthly.textContent = formatCurrency(balance.monthlyLimit ?? 0);
  const paymentBalance = document.getElementById('walletPaymentBalance');
  if (paymentBalance) paymentBalance.textContent = getBalanceDisplay();
}

const naira = (n) => `₦${Number(n || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const CHANNEL_STYLE = {
  orders: ['eats', 'fastfood'],
  bills: ['bills', 'receipt_long'],
  rides: ['ride', 'directions_car'],
  transfers: ['market', 'swap_horiz'],
  withdrawals: ['bills', 'account_balance'],
};

function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function renderAnalytics(data) {
  const inflow = Number(data.current_month_inflow) || 0;
  const outflow = Number(data.current_month_outflow) || 0;
  setText('walletAnalyticsInflow', naira(inflow));
  setText('walletAnalyticsOutflow', naira(outflow));
  setText('walletAnalyticsNet', `${inflow - outflow < 0 ? '-' : ''}${naira(Math.abs(inflow - outflow))}`);
  setText('overviewWalletInflow', naira(inflow));
  setText('overviewWalletOutflow', naira(outflow));

  const total = inflow + outflow;
  const inPct = total > 0 ? (inflow / total) * 100 : 50;
  const barIn = document.getElementById('overviewBarIn');
  const barOut = document.getElementById('overviewBarOut');
  if (barIn) barIn.style.width = `${inPct}%`;
  if (barOut) barOut.style.width = `${100 - inPct}%`;

  const chart = document.getElementById('walletAnalyticsChart');
  if (chart) {
    const months = data.months || [];
    const peak = Math.max(1, ...months.flatMap((m) => [Number(m.inflow) || 0, Number(m.outflow) || 0]));
    const bar = (cls, value, label) => {
      const el = document.createElement('div');
      el.className = `bar ${cls}`;
      el.style.height = `${Math.max(((Number(value) || 0) / peak) * 100, Number(value) > 0 ? 2 : 0)}%`;
      el.title = `${label}: ${naira(value)}`;
      return el;
    };
    chart.replaceChildren(...months.map((m, index) => {
      const group = document.createElement('div');
      group.className = `bar-group${index === months.length - 1 ? ' active' : ''}`;
      const wrap = document.createElement('div');
      wrap.className = 'bar-wrapper';
      wrap.append(bar('inflow', m.inflow, 'Inflow'), bar('outflow', m.outflow, 'Outflow'));
      const label = document.createElement('span');
      label.className = 'bar-label';
      const [year, month] = m.month.split('-').map(Number);
      label.textContent = new Date(year, month - 1, 1).toLocaleString('en-US', { month: 'short' });
      group.append(wrap, label);
      return group;
    }));
  }

  const grid = document.getElementById('walletAnalyticsChannels');
  if (grid) {
    const channels = data.channels || [];
    const spend = channels.reduce((sum, c) => sum + Number(c.amount), 0);
    if (!channels.length) {
      const empty = document.createElement('p');
      empty.className = 'tab-subtitle';
      empty.textContent = 'No spending yet this month.';
      grid.replaceChildren(empty);
    } else {
      grid.replaceChildren(...channels.map((c) => {
        const [cls, icon] = CHANNEL_STYLE[c.key] || ['bills', 'payments'];
        const card = document.createElement('div');
        card.className = 'channel-card';
        const info = document.createElement('div');
        info.className = 'channel-info';
        const iconBox = document.createElement('div');
        iconBox.className = `channel-icon ${cls}`;
        const glyph = document.createElement('span');
        glyph.className = 'material-symbols-outlined';
        glyph.setAttribute('aria-hidden', 'true');
        glyph.textContent = icon;
        iconBox.append(glyph);
        const text = document.createElement('div');
        const name = document.createElement('strong');
        name.textContent = c.label;
        const share = document.createElement('p');
        share.textContent = `${spend > 0 ? Math.round((Number(c.amount) / spend) * 100) : 0}% of this month's spend`;
        text.append(name, share);
        info.append(iconBox, text);
        const amount = document.createElement('span');
        amount.className = 'channel-amount';
        amount.textContent = naira(c.amount);
        card.append(info, amount);
        return card;
      }));
    }
  }
}

async function hydrateWalletAnalytics() {
  try {
    renderAnalytics(await loadWalletAnalytics());
  } catch (err) {
    console.error('Could not load wallet analytics:', err);
    for (const id of ['walletAnalyticsInflow', 'walletAnalyticsOutflow', 'walletAnalyticsNet', 'overviewWalletInflow', 'overviewWalletOutflow']) {
      setText(id, 'Unavailable');
    }
  }
}

/* --------------------------------------------------------------------------
1. TAB NAVIGATION & HERO CARD CONTROLS
   -------------------------------------------------------------------------- */

function switchWalletTab(tabName, btnElement) {
  document.querySelectorAll('.w-tab-pane').forEach((pane) => {
    pane.classList.remove('active');
    pane.setAttribute('hidden', '');
  });

  document.querySelectorAll('.w-tab-btn').forEach((btn) => {
    btn.classList.remove('active');
    btn.setAttribute('aria-selected', 'false');
    btn.setAttribute('tabindex', '-1');
  });

  const targetPaneId = `walletTab${tabName.charAt(0).toUpperCase() + tabName.slice(1)}`;
  const activePane = document.getElementById(targetPaneId);

  if (activePane) {
    activePane.classList.add('active');
    activePane.removeAttribute('hidden');
  }

  const activeBtn = btnElement || document.querySelector(`.w-tab-btn[onclick*="'${tabName}'"]`);
  if (activeBtn) {
    activeBtn.classList.add('active');
    activeBtn.setAttribute('aria-selected', 'true');
    activeBtn.setAttribute('tabindex', '0');
  }

  const heroWrapper = document.getElementById('heroCardWrapper');
  if (heroWrapper) {
    heroWrapper.style.display = tabName === 'overview' ? 'block' : 'none';
  }

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function toggleWalletBalance() {
  const balanceEl = document.getElementById('mainWalletBalance');
  const eyeIcon = document.getElementById('balanceEyeIcon');
  if (!balanceEl) return;

  if (isWalletBalanceMasked) {
    balanceEl.textContent = getBalanceDisplay();
    isWalletBalanceMasked = false;
    if (eyeIcon) eyeIcon.textContent = 'visibility';
  } else {
    balanceEl.textContent = '••••••••';
    isWalletBalanceMasked = true;
    if (eyeIcon) eyeIcon.textContent = 'visibility_off';
  }
}

/* --------------------------------------------------------------------------
2. MODAL ENGINE (FUNDING, SENDING, RECEIVING, WITHDRAWING, BENEFICIARY)
   -------------------------------------------------------------------------- */

function openWalletModal(actionType, recipientId = '') {
  closeAllCustomSelects();
  const modal = document.getElementById('walletActionModal');
  const title = document.getElementById('walletModalTitle');
  const subtitle = document.getElementById('walletModalSubtitle');
  const content = document.getElementById('walletModalContent');
  if (!modal || !content) return;

  if (actionType === 'add') {
    title.textContent = 'Add Money to Wallet';
    subtitle.textContent = 'Fund your wallet via Card, Bank Transfer, or USSD';
    content.innerHTML = `
      <div class="pending-ledger-notice">
        <span class="material-symbols-outlined notice-icon" aria-hidden="true">info</span>
        <div>
          <strong>Backend Ledger Integration Active:</strong>
          <p>Top-ups are submitted as <em>Pending Verification</em> until final bank ledger settlement clears.</p>
        </div>
      </div>
      <form class="wallet-modal-form" id="fundingForm" onsubmit="executeFunding(event)" novalidate>
        <div class="form-group">
          <label for="fundAmount">Amount (₦)</label>
          <input type="number" id="fundAmount" name="amount" placeholder="0.00" class="form-control" min="${TOPUP_MIN}" max="${TOPUP_MAX}" step="0.01" inputmode="decimal" required />
          <small class="form-hint">${topupLimitsHint()}</small>
        </div>
        <div class="wallet-quick-amounts" aria-label="Quick amounts">
          <button type="button" class="btn-sm" onclick="setQuickAmount(5000)">₦5,000</button>
          <button type="button" class="btn-sm" onclick="setQuickAmount(10000)">₦10,000</button>
          <button type="button" class="btn-sm" onclick="setQuickAmount(20000)">₦20,000</button>
        </div>
        <div class="form-group">
          <label for="fundChannel">Payment Method</label>
          <select class="form-control" id="fundChannel" name="channel">
            <option value="bank_transfer">Bank transfer</option>
            <option value="card">Debit card</option>
          </select>
        </div>
        <button type="submit" class="btn-primary w-full" id="fundSubmitBtn">Continue to Pay</button>
      </form>
    `;
  } else if (actionType === 'beneficiary') {
    title.textContent = 'Add Beneficiary';
    subtitle.textContent = 'Save a recipient on theKapita for future transfers';
    content.innerHTML = `
      <form class="wallet-modal-form" id="beneficiaryForm" onsubmit="saveBeneficiary(event)" novalidate>
        <div class="form-group">
          <label for="beneficiaryName">Beneficiary name</label>
          <input type="text" id="beneficiaryName" name="name" class="form-control" placeholder="Enter a name to recognize them" maxlength="80" autocomplete="name" required />
        </div>
        <div class="form-group">
          <label for="beneficiaryRecipient">theKapita ID or handle</label>
          <input type="text" id="beneficiaryRecipient" name="recipient" class="form-control" placeholder="KPT-123ABC or @handle" autocomplete="off" required />
          <p class="wallet-form-help">We’ll verify the account and save this ID or handle for future transfers. No amount is needed.</p>
        </div>
        <button type="submit" class="btn-primary w-full" id="saveBeneficiaryBtn">
          <span class="material-symbols-outlined" aria-hidden="true">person_add</span>
          Save Beneficiary
        </button>
      </form>
    `;
  } else if (actionType === 'send') {
    title.textContent = 'Send Money';
    const { transferFee, freeTransfersPerDay } = getBalance();
    const feeAmount = transferFee == null ? null : Number(transferFee);
    const feeLabel = feeAmount == null
      ? 'a service fee'
      : feeAmount === 0 ? 'no fee' : `a ₦${feeAmount.toLocaleString('en-NG')} fee`;
    const freeCountLabel = freeTransfersPerDay == null ? 'your daily free-transfer allowance' : `your first ${freeTransfersPerDay} transfers each day`;
    subtitle.textContent = `${freeCountLabel} are free; ${feeLabel} applies afterward.`;
    const feeDescription = feeAmount == null
      ? 'Any applicable service fee is added to your debit.'
      : feeAmount === 0 ? 'No fee is currently added after the free-transfer allowance.'
        : `A ₦${feeAmount.toLocaleString('en-NG')} fee is added to your debit after the free-transfer allowance.`;
    content.innerHTML = `
      <div class="pending-ledger-notice">
        <div>
          <strong>Daily transfer fees</strong>
          <p>${feeDescription} The recipient gets the full amount you enter.</p>
        </div>
      </div>
      <form class="wallet-modal-form" id="sendMoneyForm" onsubmit="executeSend(event)" novalidate>
        <div class="form-group">
          <label for="sendRecipient">Recipient</label>
          <input type="text" id="sendRecipient" name="recipient" placeholder="theKapita ID, @handle, or email" class="form-control" autocomplete="off" required aria-describedby="sendRecipientCheck" oninput="scheduleRecipientCheck()" onblur="checkRecipient()" />
          <p id="sendRecipientCheck" class="recipient-check" role="status" aria-live="polite"></p>
        </div>
        <div class="form-group">
          <label for="sendAmount">Amount (₦)</label>
          <input type="number" id="sendAmount" name="amount" placeholder="0.00" class="form-control" min="0.01" step="0.01" inputmode="decimal" required />
        </div>
        <div class="form-group">
          <label for="sendNote">Note <span class="wallet-form-optional">Optional</span></label>
          <input type="text" id="sendNote" name="note" placeholder="What’s this transfer for?" class="form-control" maxlength="160" />
        </div>
        <button type="submit" class="btn-primary w-full" id="reviewSendBtn">Review transfer</button>
      </form>
      <div id="sendConfirm" class="send-confirm" hidden aria-live="polite"></div>
    `;
    resetSendFlow();
  } else if (actionType === 'receive') {
    title.textContent = 'Receive Money';
    subtitle.textContent = 'Scan a QR code or share your universal ID from theKapita';
    content.innerHTML = `
      <div class="text-center">
        <div style="background: #ffffff; padding: 16px; border-radius: 20px; width: 180px; margin: 0 auto 16px; border: 1px solid #e5e7eb; box-shadow: 0 10px 25px rgba(0,0,0,0.05);">
          <canvas class="qr-svg" data-kapita-qr aria-label="theKapita ID QR code"></canvas>
        </div>
        <h4>${escapeHtml(getCurrentUser()?.full_name)}</h4>
        <p style="font-size: 13px; color: #666; margin-bottom: 16px;">${escapeHtml(getCurrentUser()?.handle ? '@' + getCurrentUser().handle + ' • ' : '')}${escapeHtml(getCurrentUser()?.kapita_id)}</p>
        <button type="button" class="btn-secondary w-full" onclick="copyMyKapitaId()">Copy theKapita ID Tag</button>
      </div>
    `;
    const qrCanvas = content.querySelector('[data-kapita-qr]');
    const user = getCurrentUser();
    if (user?.kapita_id) {
      renderKapitaQr(qrCanvas, user.kapita_id).catch(() => {
        notify('Could not create the QR code for your theKapita ID.', 'error');
      });
    } else {
      hydrateProfile()
        .then((profile) => renderKapitaQr(qrCanvas, profile?.kapita_id))
        .catch(() => {
          notify('Could not load your theKapita ID.', 'error');
        });
    }
  } else if (actionType === 'withdraw') {
    title.textContent = 'Withdraw Funds';
    subtitle.textContent = 'Send money to your own bank account (1.5% fee + bank transfer fee)';
    content.replaceChildren();
    renderWithdrawFlow(content, {
      onChange: () => {
        hydrateBalance();
        hydrateTransactions();
        hydrateWalletAnalytics();
      },
      onClose: closeWalletModal,
    });
  } else if (actionType === 'scan') {
    title.textContent = 'Scan & Pay QR';
    subtitle.textContent = 'Scan an ID from theKapita to start a transfer';
    content.innerHTML = `
      <div style="text-align: center;">
        <video id="kapitaQrVideo" playsinline style="width: 100%; aspect-ratio: 4 / 3; object-fit: cover; border-radius: 12px; background: #111;"></video>
        <p id="kapitaQrStatus" role="status" aria-live="polite" style="margin: 12px 0 0;">Starting camera...</p>
      </div>
      <button type="button" class="btn-secondary w-full" style="margin-top: 16px;" onclick="closeWalletModal()">Cancel</button>
    `;
  }

  enhanceStyledSelects(content);
  modal.classList.add('active');
  modal.removeAttribute('aria-hidden');

  if (actionType === 'send' && recipientId) {
    const recipientInput = content.querySelector('#sendRecipient');
    if (recipientInput) {
      recipientInput.value = recipientId;
      checkRecipient(); // show whose account it is straight away (scanned QR / saved recipient)
      content.querySelector('#sendAmount')?.focus();
    }
  }
  if (actionType === 'scan') startKapitaQrScanner();
}

function closeWalletModal(e) {
  if (e && e.target !== e.currentTarget) return;
  closeAllCustomSelects();
  qrScannerControls?.stop();
  qrScannerControls = null;
  const modal = document.getElementById('walletActionModal');
  if (modal) {
    modal.classList.remove('active');
    modal.setAttribute('aria-hidden', 'true');
  }
}

async function startKapitaQrScanner() {
  const video = document.getElementById('kapitaQrVideo');
  const status = document.getElementById('kapitaQrStatus');
  if (!video || !status) return;

  qrReader ||= new BrowserQRCodeReader();
  try {
    qrScannerControls = await qrReader.decodeFromVideoDevice(undefined, video, (result, _error, controls) => {
      if (!result) return;

      const recipientId = result.getText().trim();
      if (!/^KPT-[A-F0-9]{6}$/i.test(recipientId)) {
        status.textContent = "This isn't a valid ID from theKapita. Keep scanning or cancel.";
        return;
      }

      controls.stop();
      qrScannerControls = null;
      closeWalletModal();
      openWalletModal('send', recipientId);
    });
  } catch (error) {
    status.textContent = error.name === 'NotAllowedError'
      ? 'Camera access is blocked. Allow camera access in your browser and try again.'
      : 'Could not start the camera. Use a secure connection and check that a camera is available.';
  }
}

/* --------------------------------------------------------------------------
3. TRANSACTION DETAIL VIEWER
   -------------------------------------------------------------------------- */

function viewTxDetail(txId, fallbackRecipient, fallbackType, fallbackAmount, fallbackDate) {
  const tx = transactions.find((t) => t.id === txId);
  const modal = document.getElementById('txDetailModal');
  if (!modal) return;
  const set = (id, text) => {
    const el = document.getElementById(id);
    if (el && text != null) el.textContent = text;
  };
  if (tx) {
    set('txDetailAmount', formatCurrency(tx.amount));
    set('txDetailRecipient', tx.counterparty);
    set('txDetailType', tx.status === 'pending' ? 'Wallet funding pending' : tx.kind === 'credit' ? 'Money received' : 'Money sent');
    set('txDetailDate', formatTxDate(tx.created_at));
    set('txDetailRef', tx.id);
  } else {
    set('txDetailAmount', fallbackAmount ? `₦${fallbackAmount}` : '—');
    set('txDetailRecipient', fallbackRecipient || '—');
    set('txDetailType', fallbackType || 'Transaction');
    set('txDetailDate', fallbackDate || '—');
    set('txDetailRef', txId || '—');
  }
  currentTxReceipt = tx
    ? {
        title: tx.status === 'pending' ? 'Payment pending' : tx.status === 'failed' ? 'Payment failed' : tx.kind === 'credit' ? 'Money received' : 'Transfer successful',
        amount: tx.amount,
        rows: [
          [tx.kind === 'credit' ? 'From' : 'To', tx.counterparty || '—'],
          ['Date', formatTxDate(tx.created_at)],
          ['Reference', tx.id],
          ['Status', tx.status === 'success' ? 'Successful' : tx.status === 'pending' ? 'Pending' : 'Failed'],
          ['Payment method', 'theKapita Pay Wallet'],
        ],
      }
    : {
        title: fallbackType || 'Transaction',
        amount: Number(String(fallbackAmount || 0).replace(/,/g, '')) || 0,
        rows: [['To', fallbackRecipient || '—'], ['Date', fallbackDate || '—'], ['Reference', txId || '—'], ['Payment method', 'theKapita Pay Wallet']],
      };
  modal.classList.add('active');
  modal.removeAttribute('aria-hidden');
}

/** Download (PDF) or share (image) the receipt of the transaction open in the detail sheet. Balance is never included. */
async function exportTxReceipt(format) {
  if (!currentTxReceipt) return;
  try {
    const { title, amount, rows } = currentTxReceipt;
    const result = await exportReceipt(title, amount, rows, format);
    if (result === 'saved') notify(format === 'pdf' ? 'Receipt PDF saved.' : 'Receipt image saved.', 'success');
  } catch {
    notify('Could not create the receipt. Please try again.', 'error');
  }
}

function closeTxModal(e) {
  if (e && e.target !== e.currentTarget) return;
  const modal = document.getElementById('txDetailModal');
  if (modal) {
    modal.classList.remove('active');
    modal.setAttribute('aria-hidden', 'true');
  }
}

function setQuickAmount(val) {
  const input = document.getElementById('fundAmount');
  if (!input) return;
  input.value = val;
  setFieldInvalid(input, false);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/* --------------------------------------------------------------------------
4. LIVE API EXECUTIONS (FUND, SEND, BENEFICIARY)
   -------------------------------------------------------------------------- */

async function executeFunding(event) {
  event?.preventDefault();
  const amountInput = document.getElementById('fundAmount');
  const channelSelect = document.getElementById('fundChannel');
  const submitBtn = document.getElementById('fundSubmitBtn');
  const rawVal = amountInput?.value?.trim();
  const amount = rawVal ? Number(rawVal) : NaN;

  const invalid = Number.isNaN(amount) ? 'Enter a valid top-up amount.' : validateTopupAmount(amount);
  if (invalid) {
    setFieldInvalid(amountInput, true);
    amountInput?.focus();
    notify(invalid, 'error');
    return;
  }
  setFieldInvalid(amountInput, false);

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = `<span class="btn-spinner"></span> Processing Request...`;
  }

  try {
    notify('Redirecting you to secure checkout…', 'info');
    const { redirected } = await startTopup(amount, channelSelect?.value ?? 'bank_transfer');
    if (redirected) return;

    notify('Funding request recorded. Funds will appear after provider confirmation.', 'info');
    closeWalletModal();
    const balanceEl = document.getElementById('mainWalletBalance');
    if (balanceEl && !isWalletBalanceMasked) {
      balanceEl.textContent = getBalanceDisplay();
    }
    hydrateTransactions();
  } catch (err) {
    const errorMsg = err instanceof ApiError ? err.message : 'Could not complete top-up request. Check server connection.';
    notify(errorMsg, 'error');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Continue to Pay';
    }
  }
}

// ---- send money: show the account owner's name and ask for a "yes" before any money moves ----
const RECIPIENT_CHECK_DELAY_MS = 450;
let recipientCheck = { query: '', result: null, seq: 0, timer: null };
let pendingTransfer = null;

function resetSendFlow() {
  clearTimeout(recipientCheck.timer);
  recipientCheck = { query: '', result: null, seq: recipientCheck.seq + 1, timer: null };
  pendingTransfer = null;
}

function showRecipientCheck(kind, text) {
  const el = document.getElementById('sendRecipientCheck');
  if (!el) return;
  el.className = `recipient-check${kind ? ` is-${kind}` : ''}`;
  el.textContent = text;
}

/** Looks up whoever owns the ID in the Recipient box (reusing the last answer if it has not changed). */
async function checkRecipient() {
  const input = document.getElementById('sendRecipient');
  if (!input) return null;
  clearTimeout(recipientCheck.timer);
  const query = input.value.trim();
  if (!query) {
    recipientCheck = { query: '', result: null, seq: recipientCheck.seq + 1, timer: null };
    showRecipientCheck('', '');
    return null;
  }
  if (recipientCheck.result && recipientCheck.query === query) {
    showRecipientCheck('ok', `✓ ${recipientCheck.result.full_name} (${recipientCheck.result.kapita_id})`);
    return recipientCheck.result;
  }
  const seq = recipientCheck.seq + 1;
  recipientCheck = { query, result: null, seq, timer: null };
  showRecipientCheck('busy', 'Checking account…');
  try {
    const result = await lookupRecipient(query);
    if (seq !== recipientCheck.seq) return null; // the box changed while we were asking
    recipientCheck = { query, result, seq, timer: null };
    showRecipientCheck('ok', `✓ ${result.full_name} (${result.kapita_id})`);
    return result;
  } catch (err) {
    if (seq !== recipientCheck.seq) return null;
    showRecipientCheck('bad', err instanceof ApiError ? err.message : 'Could not check this account. Try again.');
    return null;
  }
}

function scheduleRecipientCheck() {
  clearTimeout(recipientCheck.timer);
  const query = document.getElementById('sendRecipient')?.value.trim() || '';
  if (recipientCheck.query !== query) {
    recipientCheck = { query: '', result: null, seq: recipientCheck.seq + 1, timer: null };
    showRecipientCheck('', '');
  }
  if (query.length < 3) return;
  recipientCheck.timer = setTimeout(checkRecipient, RECIPIENT_CHECK_DELAY_MS);
}

function showSendConfirm() {
  const { recipient, amount } = pendingTransfer;
  const box = document.getElementById('sendConfirm');
  const make = (tag, className, text) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const back = make('button', 'btn-secondary', 'Back');
  back.type = 'button';
  back.onclick = backToSendForm;
  const send = make('button', 'btn-primary', `Send ${formatCurrency(amount)}`);
  send.type = 'button';
  send.id = 'sendSubmitBtn';
  send.onclick = confirmSend;
  box.replaceChildren(
    make('p', 'send-confirm-label', 'You are sending'),
    make('p', 'send-confirm-amount', formatCurrency(amount)),
    make('p', 'send-confirm-label', 'to'),
    make('p', 'send-confirm-name', recipient.full_name),
    make('p', 'send-confirm-id', [recipient.handle ? `@${recipient.handle}` : '', recipient.kapita_id].filter(Boolean).join(' · ')),
    make('p', 'wallet-form-help', 'Check that this is the person you mean. Transfers cannot be undone.'),
    (() => { const row = make('div', 'send-confirm-actions'); row.append(back, send); return row; })(),
  );
  document.getElementById('sendMoneyForm').hidden = true;
  box.hidden = false;
  send.focus();
}

function backToSendForm() {
  document.getElementById('sendConfirm').hidden = true;
  document.getElementById('sendMoneyForm').hidden = false;
  document.getElementById('sendRecipient')?.focus();
}

async function confirmSend() {
  if (!pendingTransfer) return;
  const { recipient, amount, note, key } = pendingTransfer;
  const sendBtn = document.getElementById('sendSubmitBtn');
  if (sendBtn) {
    sendBtn.disabled = true;
    sendBtn.innerHTML = '<span class="btn-spinner"></span> Transferring...';
  }
  try {
    // Pay the canonical ID that was confirmed, not whatever text was typed. The same key is reused on a retry.
    const result = await sendMoney(recipient.kapita_id, amount, note || undefined, key);
    pendingTransfer = null;
    closeWalletModal();
    showTransferReceipt(result);
    await hydrateBalance();
    await hydrateTransactions();
    await hydrateWalletAnalytics();
  } catch (err) {
    notify(err instanceof ApiError ? err.message : 'Transfer failed. Check your connection and try again.', 'error');
    if (sendBtn) {
      sendBtn.disabled = false;
      sendBtn.textContent = `Send ${formatCurrency(amount)}`;
    }
  }
}

/** Form submit = step 1: check the recipient and show who they are. Money only moves in confirmSend(). */
async function executeSend(event) {
  event?.preventDefault();
  const recipientInput = document.getElementById('sendRecipient');
  const amountInput = document.getElementById('sendAmount');
  const noteInput = document.getElementById('sendNote');
  const reviewBtn = document.getElementById('reviewSendBtn');

  const recipient = recipientInput?.value.trim() || '';
  const rawAmount = amountInput?.value?.trim() || '';
  const amount = rawAmount ? Number(rawAmount) : NaN;
  const note = noteInput?.value.trim() || '';

  setFieldInvalid(recipientInput, false);
  setFieldInvalid(amountInput, false);

  if (!recipient) {
    setFieldInvalid(recipientInput, true);
    recipientInput?.focus();
    notify('Enter your theKapita ID, @handle, or email.', 'error');
    return;
  }

  if (Number.isNaN(amount) || amount <= 0) {
    setFieldInvalid(amountInput, true);
    amountInput?.focus();
    notify('Enter a valid amount greater than zero.', 'error');
    return;
  }

  if (reviewBtn) {
    reviewBtn.disabled = true;
    reviewBtn.textContent = 'Checking account...';
  }
  const found = await checkRecipient();
  if (reviewBtn) {
    reviewBtn.disabled = false;
    reviewBtn.textContent = 'Review transfer';
  }
  if (!found) {
    setFieldInvalid(recipientInput, true);
    recipientInput?.focus();
    notify('We could not find that account. Check the ID and try again.', 'error');
    return;
  }

  // One key per reviewed transfer: pressing Send again after a dropped connection cannot debit twice.
  pendingTransfer = { recipient: found, amount, note, key: newIdempotencyKey() };
  showSendConfirm();
}

async function saveBeneficiary(event) {
  event?.preventDefault();
  const nameInput = document.getElementById('beneficiaryName');
  const recipientInput = document.getElementById('beneficiaryRecipient');
  const submitBtn = document.getElementById('saveBeneficiaryBtn');
  const name = nameInput?.value.trim() || '';
  const recipient = recipientInput?.value.trim() || '';

  setFieldInvalid(nameInput, false);
  setFieldInvalid(recipientInput, false);

  if (!name) {
    setFieldInvalid(nameInput, true);
    nameInput?.focus();
    notify('Enter a beneficiary name.', 'error');
    return;
  }

  if (!recipient) {
    setFieldInvalid(recipientInput, true);
    recipientInput?.focus();
    notify('Enter your theKapita ID or @handle.', 'error');
    return;
  }

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = 'Checking account...';
  }

  try {
    const beneficiary = await authorizedRequest(ENDPOINTS.wallet.beneficiaries, {
      method: 'POST',
      body: { name, recipient },
    });
    notify(`${beneficiary.full_name} saved as a beneficiary.`, 'success');
    closeWalletModal();
    await hydrateBeneficiaries();
  } catch (err) {
    const message = err instanceof ApiError ? err.message : 'Could not save this beneficiary.';
    notify(message, 'error');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = '<span class="material-symbols-outlined" aria-hidden="true">person_add</span> Save Beneficiary';
    }
  }
}

async function removeBeneficiary(beneficiaryId) {
  try {
    await authorizedRequest(`${ENDPOINTS.wallet.beneficiaries}/${beneficiaryId}`, { method: 'DELETE' });
    recipientsData = recipientsData.filter((item) => item.id !== beneficiaryId);
    renderRecipients();
    notify('Beneficiary removed.', 'success');
  } catch (err) {
    const message = err instanceof ApiError ? err.message : 'Could not remove this beneficiary.';
    notify(message, 'error');
  }
}

/* --------------------------------------------------------------------------
5. UTILITIES & RECIPIENT DIRECTORY ENGINE
   -------------------------------------------------------------------------- */

function filterTx(type, btnElement) {
  const scope = btnElement?.closest('.filter-pills');
  scope?.querySelectorAll('.pill').forEach((p) => {
    p.classList.remove('active');
    p.setAttribute('aria-pressed', 'false');
  });
  if (btnElement) {
    btnElement.classList.add('active');
    btnElement.setAttribute('aria-pressed', 'true');
  }
  txFilter = type;
  renderTransactions();
}

function formatTxDate(iso) {
  return new Date(iso).toLocaleString('en-NG', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function renderTransactions() {
  const list = document.querySelector('.activity-timeline');
  if (!list) return;
  list.replaceChildren();
  const rows = transactions.filter(
    (t) => txFilter === 'all' || (txFilter === 'in' ? t.kind === 'credit' : t.kind === 'debit'),
  );
  if (rows.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'act-time';
    empty.style.padding = '16px';
    empty.textContent = 'No transactions yet.';
    list.appendChild(empty);
    return;
  }
  for (const tx of rows) {
    const credit = tx.kind === 'credit';
    const row = document.createElement('div');
    row.className = `activity-row tx-item ${credit ? 'in' : 'out'}`;
    row.addEventListener('click', () => viewTxDetail(tx.id));

    const iconWrap = document.createElement('div');
    iconWrap.className = 'act-icon-wrapper';
    const icon = document.createElement('span');
    icon.className = 'material-symbols-outlined';
    icon.textContent = credit ? 'south_west' : 'north_east';
    iconWrap.appendChild(icon);

    const details = document.createElement('div');
    details.className = 'act-details';
    const title = document.createElement('p');
    title.className = 'act-title';
    const strong = document.createElement('strong');
    strong.textContent = credit ? 'Received from ' : 'Sent to ';
    title.append(strong, document.createTextNode(tx.counterparty));
    const time = document.createElement('span');
    time.className = 'act-time';
    time.textContent = formatTxDate(tx.created_at);
    details.append(title, time);

    const right = document.createElement('div');
    right.className = 'act-right';
    const amount = document.createElement('span');
    amount.className = `act-amount ${credit ? 'positive' : 'negative'}`;
    amount.textContent = `${credit ? '+' : '-'}${formatCurrency(tx.amount)}`;
    const status = document.createElement('span');
    status.className = `tx-status-pill ${tx.status === 'pending' ? 'pending' : 'success'}`;
    status.textContent = tx.status === 'pending' ? 'Pending' : 'Successful';
    right.append(amount, status);

    row.append(iconWrap, details, right);
    list.appendChild(row);
  }
}

async function hydrateTransactions() {
  const list = document.querySelector('.activity-timeline');
  if (list) {
    const skeleton = document.createElement('div');
    skeleton.className = 'activity-row skeleton-card';
    skeleton.style.cssText = 'height:48px;margin-bottom:8px;background:#f1f5f9;border-radius:8px;';
    list.replaceChildren(skeleton);
  }
  try {
    transactions = await loadTransactions();
  } catch {
    transactions = [];
    notify('Could not load your transactions.', 'error');
  }
  renderTransactions();
}

async function hydrateBeneficiaries() {
  try {
    const beneficiaries = await authorizedRequest(ENDPOINTS.wallet.beneficiaries);
    recipientsData = beneficiaries.map((item) => ({
      ...item,
      avatar: item.full_name.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase(),
    }));
  } catch {
    recipientsData = [];
    notify('Could not load your saved beneficiaries.', 'error');
  }
  renderRecipients();
}

async function hydrateBillBeneficiaries() {
  const container = document.getElementById('walletBillBeneficiaries');
  if (!container) return;
  try {
    const beneficiaries = await fetchSavedBillBeneficiaries();
    renderWalletBillBeneficiaries(container, beneficiaries);
  } catch (err) {
    container.replaceChildren(document.createTextNode(
      err instanceof ApiError ? err.message : 'Could not load saved bill accounts.',
    ));
  }
}

function renderWalletBillBeneficiaries(container, beneficiaries) {
  if (!beneficiaries.length) {
    const empty = document.createElement('p');
    empty.className = 'wallet-bill-beneficiaries-empty';
    empty.textContent = 'No saved bill accounts yet. Save an account while paying a bill.';
    container.replaceChildren(empty);
    return;
  }

  const cards = beneficiaries.map((beneficiary) => {
    const card = document.createElement('article');
    card.className = 'wallet-bill-beneficiary-card';
    const details = document.createElement('div');
    const name = document.createElement('h4');
    name.textContent = beneficiary.name;
    const provider = document.createElement('p');
    provider.textContent = [beneficiary.biller_name, beneficiary.item_name].filter(Boolean).join(' · ');
    const account = document.createElement('span');
    account.textContent = `Account: ${beneficiary.customer_id}`;
    details.append(name, provider, account);

    const payButton = document.createElement('button');
    payButton.type = 'button';
    payButton.className = 'btn-primary wallet-bill-pay-button';
    payButton.textContent = 'Pay';
    payButton.addEventListener('click', () => openSavedBillPay(beneficiary));
    card.append(details, payButton);
    return card;
  });
  container.replaceChildren(...cards);
}

function openSavedBillPay(beneficiary) {
  if (!billKindForCategory(beneficiary.category)) {
    notify('This saved bill category is not available right now.', 'error');
    return;
  }
  window.location.assign(`bills.html?billBeneficiary=${encodeURIComponent(beneficiary.id)}`);
}

function copyMyKapitaId() {
  const id = getCurrentUser()?.kapita_id;
  if (!id) return;
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(id).then(() => notify('theKapita ID copied.', 'success')).catch(() => notify('Could not copy theKapita ID.', 'error'));
  } else {
    notify(`theKapita ID: ${id}`, 'info');
  }
}

const BILL_KINDS = {
  'Airtime & Data': 'airtime',
  Electricity: 'utilities',
  'Cable TV': 'cable',
  Internet: 'internet',
};

function openBillPay(label) {
  const kind = BILL_KINDS[label];
  if (kind) {
    window.location.assign(`bills.html?pay=${kind}`);
    return;
  }
  notify(`${label} payments are not available yet.`, 'info');
}

function initRecipientsEngine() {
  const searchInput = document.querySelector('.recipient-search-box input');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      currentSearchQuery = e.target.value.toLowerCase().trim();
      renderRecipients();
    });
  }

  const filterPills = document.querySelectorAll('#walletTabRecipients .filter-pills .pill');
  filterPills.forEach((pill, idx) => {
    pill.addEventListener('click', function () {
      filterPills.forEach((p) => {
        p.classList.remove('active');
        p.setAttribute('aria-pressed', 'false');
      });
      this.classList.add('active');
      this.setAttribute('aria-pressed', 'true');

      activeCategoryFilter = idx === 0 ? 'all' : 'internal';
      renderRecipients();
    });
  });

  renderRecipients();
}

function renderRecipients() {
  const gridContainer = document.querySelector('#walletTabRecipients .recipients-grid');
  const railContainer = document.querySelector('.quick-send-rail');
  if (!gridContainer) return;

  const filtered = recipientsData.filter((item) => {
    const matchesCategory = activeCategoryFilter === 'all' || item.type === activeCategoryFilter;
    const matchesSearch =
      item.full_name.toLowerCase().includes(currentSearchQuery) ||
      item.handle.toLowerCase().includes(currentSearchQuery) ||
      item.kapita_id.toLowerCase().includes(currentSearchQuery);

    return matchesCategory && matchesSearch;
  });

  if (filtered.length === 0) {
    gridContainer.innerHTML = `
      <div class="recipient-empty-state">
        <span class="material-symbols-outlined" aria-hidden="true">person_search</span>
        <p>No saved beneficiaries yet.</p>
        <button type="button" class="btn-primary" onclick="openWalletModal('beneficiary')">Add Beneficiary</button>
      </div>
    `;
  } else {
    gridContainer.innerHTML = filtered.map((item) => `
      <article class="recipient-card" id="card-${item.id}">
        <div class="rec-card-top">
          <span class="network-badge internal">
            <span class="material-symbols-outlined" aria-hidden="true">bolt</span>
            theKapita Network
          </span>
        </div>
        <div class="rec-avatar-lg">
          ${item.avatar}
          <span class="badge-dot kapita-dot" aria-hidden="true"></span>
        </div>
        <h3>${escapeHtml(item.full_name)}</h3>
        <p class="handle">${escapeHtml(item.handle)}</p>
        <span class="account-meta">${escapeHtml(item.kapita_id)}</span>
        <div class="rec-card-actions">
          <button type="button" class="btn-primary" onclick="quickSendTo('${escapeJs(item.handle)}')">
            <span class="material-symbols-outlined" aria-hidden="true">send</span>
            Send Money
          </button>
          <button type="button" class="recipient-remove-btn" onclick="removeBeneficiary(${Number(item.id)})" aria-label="Remove ${escapeHtml(item.full_name)}">
            <span class="material-symbols-outlined" aria-hidden="true">delete</span>
          </button>
        </div>
      </article>
    `).join('');
  }

  if (railContainer) {
    railContainer.innerHTML = `
      <button type="button" class="rail-item" onclick="openWalletModal('beneficiary')">
        <div class="rail-avatar add-new-rail">
          <span class="material-symbols-outlined">add</span>
        </div>
        <span>New Payee</span>
      </button>
    ` + recipientsData.map((item) => `
      <button type="button" class="rail-item" onclick="quickSendTo('${escapeJs(item.handle)}')">
        <div class="rail-avatar">
          ${item.avatar}
        </div>
        <span>${escapeHtml(item.full_name.split(' ')[0])}</span>
      </button>
    `).join('');
  }
}

function quickSendTo(handle) {
  openWalletModal('send');
  setTimeout(() => {
    const recipientInput = document.querySelector('#sendRecipient');
    if (recipientInput) {
      recipientInput.value = handle;
      checkRecipient();
      recipientInput.focus();
    }
  }, 50);
}

function updateCardholderName() {
  const user = getCurrentUser();
  const nameEl = document.getElementById('cardHolderNameDisplay');
  if (nameEl && user?.full_name) {
    nameEl.textContent = user.full_name;
  }
}

/** Other pages link here with ?action=send (or receive / scan) to land straight in that dialog. */
function openRequestedAction() {
  const params = new URLSearchParams(window.location.search);
  const action = params.get('action');
  if (!['send', 'receive', 'scan'].includes(action)) return;
  params.delete('action');
  const rest = params.toString();
  window.history.replaceState({}, '', `${window.location.pathname}${rest ? `?${rest}` : ''}`);
  openWalletModal(action);
}

async function handleFundingReturn() {
  const params = new URLSearchParams(window.location.search);
  // Flutterwave returns tx_ref; Monnify returns paymentReference.
  const txRef = params.get('tx_ref') || params.get('paymentReference');
  if (!txRef) return;
  const flwStatus = params.get('status');
  const transactionId = params.get('transaction_id');
  window.history.replaceState({}, '', window.location.pathname);

  if (flwStatus === 'cancelled') {
    notify('Payment cancelled. You have not been charged.', 'info');
    return;
  }
  try {
    const state = await verifyFunding(txRef, transactionId);
    if (state === 'confirmed') notify('Payment received. Your wallet has been funded.', 'success');
    else if (state === 'pending') notify('Your payment is still processing. Your balance will update shortly.', 'info', 6000);
    else notify('We could not confirm this payment. If you were charged, contact support with your reference.', 'error', 8000);
  } catch (err) {
    notify(err instanceof ApiError ? err.message : 'Could not confirm your payment yet.', 'error', 6000);
  }
  hydrateBalance();
  hydrateTransactions();
}

async function recoverPendingTopups() {
  const KEY = 'kapita.topup.recovery';
  try {
    if (Date.now() - Number(sessionStorage.getItem(KEY) || 0) < 120000) return;
    sessionStorage.setItem(KEY, String(Date.now()));
    const topups = await authorizedRequest(`${ENDPOINTS.payments.topups}?limit=10`);
    const open = (Array.isArray(topups) ? topups : []).filter((t) => t.status === 'pending').slice(0, 3);
    let credited = false;
    for (const t of open) {
      try {
        if (await verifyFunding(t.reference, null) === 'confirmed') credited = true;
      } catch {
        // still unsettled
      }
    }
    if (credited) {
      notify('A recent top-up has been confirmed and added to your wallet.', 'success', 6000);
      hydrateBalance();
      hydrateTransactions();
    }
  } catch {
    // recovery is best-effort
  }
}

document.addEventListener('DOMContentLoaded', () => {
  observeModalSelects();
  enhanceStyledSelects(document);
  handleFundingReturn().then(recoverPendingTopups);
  openRequestedAction();
  hydrateWalletAnalytics();
  hydrateBalance();
  hydrateTransactions();
  hydrateBillBeneficiaries();
  hydrateBeneficiaries();
  initRecipientsEngine();
  updateCardholderName();
});

// Window Bridge Bindings
window.switchWalletTab = switchWalletTab;
window.toggleWalletBalance = toggleWalletBalance;
window.openWalletModal = openWalletModal;
window.closeWalletModal = closeWalletModal;
window.viewTxDetail = viewTxDetail;
window.closeTxModal = closeTxModal;
window.exportTxReceipt = exportTxReceipt;
window.setQuickAmount = setQuickAmount;
window.executeFunding = executeFunding;
window.executeSend = executeSend;
window.scheduleRecipientCheck = scheduleRecipientCheck;
window.checkRecipient = checkRecipient;
window.saveBeneficiary = saveBeneficiary;
window.removeBeneficiary = removeBeneficiary;
window.filterTx = filterTx;
window.openBillPay = openBillPay;
window.quickSendTo = quickSendTo;
window.copyMyKapitaId = copyMyKapitaId;