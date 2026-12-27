/* ==========================================
   THEKAPITA BILLS & PAYMENTS ENGINE (LIVE API + ACCESSIBILITY)
   ========================================== */

import { refreshBalance } from '../state/ledger.js';
import { authorizedRequest, isAuthenticated } from '../state/session.js';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { ApiError } from '../api/client.js';
import { showBillReceipt } from '../ui/receipt.js';
import {
  billKindForCategory, fetchSavedBillBeneficiaries, LIVE_KINDS, openLiveBillModal,
  renderBillHistory, renderSavedBillBeneficiaries, watchPayment,
} from './billsLive.js';
import { openSplitHub } from './splitBills.js';
import { renderScheduledBills } from './scheduledBills.js';

// Global State
let isOnline = navigator.onLine;
let lastFailedOperation = null;
let pendingSplitRef = null;

document.addEventListener('DOMContentLoaded', () => {
  initNetworkListeners();
  fetchLiveWalletBalance();
  fetchLivePaymentHistory();
  void renderScheduledBills();
  if (new URLSearchParams(window.location.search).get('tab') === 'autopay') {
    switchBillsTab('autopay', document.getElementById('btnTabAutopay'));
  }
  document.getElementById('repeatFrequentBill')?.addEventListener('click', (event) => {
    const { kind, account, provider, service, itemName, itemCode, billerCode } = event.currentTarget.dataset;
    if (kind) openBillModal(
      kind, account || '', provider || '', service || '', itemName || '', itemCode || '', billerCode || '',
    );
  });
  // Arrive from the wallet's Quick Utilities with ?pay=airtime|utilities|cable|internet.
  const params = new URLSearchParams(window.location.search);
  const pay = params.get('pay');
  const billBeneficiaryId = params.get('billBeneficiary');
  if (billBeneficiaryId) {
    void openSavedBillAccount(billBeneficiaryId);
  } else if (pay && LIVE_KINDS.has(pay)) {
    openBillModal(pay);
  }
  // Arrive from a receipt email (or a push) with ?receipt=KB-... to see that payment's receipt.
  const receiptRef = params.get('receipt');
  if (receiptRef && /^[\w-]{3,40}$/.test(receiptRef)) {
    if (!isAuthenticated()) {
      window.location.href = `auth.html?next=${encodeURIComponent(`bills.html?receipt=${receiptRef}`)}`;
    } else {
      void openReceiptFromLink(receiptRef);
    }
  }
  const splitRef = params.get('split');
  if (splitRef && /^[\w-]{3,40}$/.test(splitRef)) {
    if (!isAuthenticated()) {
      window.location.href = `auth.html?next=${encodeURIComponent(`bills.html?split=${splitRef}`)}`;
    } else {
      pendingSplitRef = splitRef;
      openBillModal('split');
    }
  }
});

async function openReceiptFromLink(reference) {
  // Drop ?receipt= so a refresh does not pop the receipt up again.
  const rest = new URLSearchParams(window.location.search);
  rest.delete('receipt');
  window.history.replaceState({}, '', `${window.location.pathname}${rest.toString() ? `?${rest}` : ''}`);
  try {
    showBillReceipt(await authorizedRequest(ENDPOINTS.bills.payment(reference)));
  } catch (err) {
    showErrorNotice(err instanceof ApiError && err.status === 404
      ? 'We could not find that receipt on your account. Make sure you are signed in with the account that made the payment.'
      : 'Could not load this receipt. Please try again.');
  }
}

async function openSavedBillAccount(beneficiaryId) {
  if (!/^\d+$/.test(beneficiaryId)) {
    showErrorNotice('This saved bill account link is invalid.');
    return;
  }
  try {
    const beneficiaries = await fetchSavedBillBeneficiaries();
    const beneficiary = beneficiaries.find((item) => String(item.id) === beneficiaryId);
    if (!beneficiary) {
      showErrorNotice('Saved bill account not found. It may have been removed.');
      return;
    }
    const destination = billKindForCategory(beneficiary.category);
    if (!destination) {
      showErrorNotice('This saved account’s bill category is not available.');
      return;
    }
    openBillModal(
      destination.kind, beneficiary.customer_id, beneficiary.biller_name, destination.service,
      beneficiary.item_name, beneficiary.item_code, beneficiary.biller_code,
    );
  } catch (err) {
    showErrorNotice(err instanceof ApiError ? err.message : 'Could not load this saved bill account.');
  }
}

/* 1. Network & Offline Listeners */
function initNetworkListeners() {
  window.addEventListener('online', () => {
    isOnline = true;
    toggleNetworkBanner(false);
    announceAccessibilityMessage("Internet connection restored.");
    if (lastFailedOperation) retryLastOperation();
  });

  window.addEventListener('offline', () => {
    isOnline = false;
    toggleNetworkBanner(true, "Network disconnected. Working in offline fallback mode.");
    announceAccessibilityMessage("Network disconnected.");
  });
}

function toggleNetworkBanner(show, text = "") {
  const banner = document.getElementById('networkAlertBanner');
  const alertText = document.getElementById('networkAlertText');
  if (!banner) return;

  if (show) {
    if (alertText) alertText.textContent = text;
    banner.style.display = 'flex';
  } else {
    banner.style.display = 'none';
  }
}

function announceAccessibilityMessage(msg) {
  const announcer = document.getElementById('ariaLiveAnnouncer');
  if (announcer) announcer.textContent = msg;
}

/* 2. Live Backend API Integration (Wallet & Transactions) */
async function fetchLiveWalletBalance() {
  try {
    const { balance } = await refreshBalance();
    if (balance != null) updateWalletBalanceDisplay(Number(balance));
  } catch (error) {
    console.warn('[theKapita Pay] Could not refresh wallet balance:', error);
  }
}

function updateWalletBalanceDisplay(val) {
  const el = document.getElementById('headerWalletBalanceDisplay');
  if (el) {
    el.textContent = `\u20A6${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
}

async function fetchLivePaymentHistory() {
  const container = document.getElementById('billHistoryContainer');
  if (container) await renderBillHistory(container, { onOpenBill: openBillModal });
}

/* 3. Navigation Controls */
function toggleHeaderNavMenu(e) {
  e.stopPropagation();
  const menu = document.getElementById('headerNavDropdownMenu');
  const btn = document.getElementById('headerNavMenuBtn');
  if (!menu) return;

  const isExpanded = menu.classList.contains('show');
  menu.classList.toggle('show', !isExpanded);
  if (btn) btn.setAttribute('aria-expanded', !isExpanded);
}

document.addEventListener('click', () => {
  const menu = document.getElementById('headerNavDropdownMenu');
  const btn = document.getElementById('headerNavMenuBtn');
  if (menu && menu.classList.contains('show')) {
    menu.classList.remove('show');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }
});

function switchBillsTab(tabKey, btnElement) {
  document.querySelectorAll('.bills-view-pane').forEach(pane => pane.style.display = 'none');
  
  document.querySelectorAll('.market-nav-btn').forEach(b => {
    b.classList.remove('active');
    b.setAttribute('aria-selected', 'false');
  });

  if (btnElement) {
    btnElement.classList.add('active');
    btnElement.setAttribute('aria-selected', 'true');
  }

  const targetPane = document.getElementById(`view${tabKey.charAt(0).toUpperCase() + tabKey.slice(1)}`);
  if (targetPane) {
    targetPane.style.display = 'block';
  }

  announceAccessibilityMessage(`Switched to ${tabKey} view`);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* 4. Dynamic Form & Accessibility Pass */
/* 4. Dynamic Form & Accessibility Pass */
function openScheduleBill() {
  openBillModal('airtime');
  const when = document.getElementById('liveWhen');
  if (!when) return;
  when.value = 'monthly';
  when.dispatchEvent(new Event('change'));
}

function handleScheduled() {
  switchBillsTab('autopay', document.getElementById('btnTabAutopay'));
  void renderScheduledBills();
  announceAccessibilityMessage('Payment scheduled.');
}

function openBillModal(serviceType, defaultAccount = '', defaultProvider = '', defaultService = '', defaultItem = '', defaultItemCode = '', defaultBillerCode = '') {
  const modal = document.getElementById('billActionModal');
  const title = document.getElementById('billModalTitle');
  const subtitle = document.getElementById('billModalSubtitle');
  const content = document.getElementById('billModalContent');
  if (!modal || !content) return;

  hideErrorNotice();

  if (serviceType === 'split') {
    openSplitHub({ modal, title, subtitle, content }, { onChange: fetchLiveWalletBalance, reference: pendingSplitRef });
    pendingSplitRef = null;
    return;
  }

  if (LIVE_KINDS.has(serviceType)) {
    openLiveBillModal(serviceType, {
      account: defaultAccount, provider: defaultProvider, service: defaultService, item: defaultItem,
      itemCode: defaultItemCode, billerCode: defaultBillerCode,
    },
      { modal, title, subtitle, content }, {
        onPaid: handlePaid,
        onScheduled: handleScheduled,
        onBeneficiarySaved: () => renderSavedBillBeneficiaries(openBillModal),
      });
    return;
  }

  if (serviceType === 'travel') {
    title.textContent = 'Airlines, Travels & Logistics';
    subtitle.textContent = 'Pay for flights, bus bookings & shipping';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Travel & Logistics')">
        <div class="form-group">
          <label>Booking Type</label>
          <select class="form-control" required>
            <option>Airline / Flight</option><option>Bus Transit</option><option>Shipping Line Payment</option>
          </select>
        </div>
        <div class="form-group">
          <label>Booking Reference (PNR) / Tracking ID</label>
          <input type="text" placeholder="e.g. XYZ123" class="form-control" required />
        </div>
        <div class="form-group">
          <label>Amount (₦)</label>
          <input type="number" class="form-control" style="font-size: 20px; font-weight: 700;" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Confirm Booking Payment</button>
      </form>
    `;
  } else if (serviceType === 'government') {
    title.textContent = 'Government Taxes, Levies & Remita';
    subtitle.textContent = 'Settle FIRS, LIRS, VISA fees & eBillsPay';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Government Taxes')">
        <div class="form-group">
          <label>Biller / Agency</label>
          <select class="form-control" required>
            <option>Remita (RRR)</option><option>NIBSS eBillsPay</option><option>VISA Fee Payment</option><option>PAYDIRECT</option>
          </select>
        </div>
        <div class="form-group">
          <label>RRR / Reference Number</label>
          <input type="text" placeholder="Enter Reference Code" class="form-control" required />
        </div>
        <div class="form-group">
          <label>Amount (₦)</label>
          <input type="number" class="form-control" style="font-size: 20px; font-weight: 700;" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Process Payment</button>
      </form>
    `;
  } else if (serviceType === 'school') {
    title.textContent = 'Schools & Professional Bodies';
    subtitle.textContent = 'Pay tuition, alumni dues & professional fees';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'School & Pro Fees')">
        <div class="form-group">
          <label>Institution / Body</label>
          <input type="text" placeholder="e.g. UNILAG, ICAN, NBA" class="form-control" required />
        </div>
        <div class="form-group">
          <label>Matric / Registration Number</label>
          <input type="text" placeholder="Enter Student ID" class="form-control" required />
        </div>
        <div class="form-group">
          <label>Amount (₦)</label>
          <input type="number" class="form-control" style="font-size: 20px; font-weight: 700;" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Pay Fees</button>
      </form>
    `;
  } else if (serviceType === 'estate') {
    title.textContent = 'Estates & Associations';
    subtitle.textContent = 'Pay estate resident dues & association levies';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Estate Dues')">
        <div class="form-group">
          <label>Estate / Association Name</label>
          <input type="text" placeholder="Search Estate Name..." class="form-control" required />
        </div>
        <div class="form-group">
          <label>House / Flat Number</label>
          <input type="text" placeholder="e.g. Block 4, Flat B" class="form-control" required />
        </div>
        <div class="form-group">
          <label>Amount (₦)</label>
          <input type="number" class="form-control" style="font-size: 20px; font-weight: 700;" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Pay Dues</button>
      </form>
    `;
  } else if (serviceType === 'toll') {
    title.textContent = 'Toll Fees - LCC';
    subtitle.textContent = 'Top-up your eTag balance instantly';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Toll Fees')">
        <div class="form-group">
          <label>Toll Operator</label>
          <select class="form-control" disabled><option>Lekki Concession Company (LCC)</option></select>
        </div>
        <div class="form-group">
          <label>eTag / Account Number</label>
          <input type="text" placeholder="Enter LCC eTag" class="form-control" required />
        </div>
        <div class="form-group">
          <label>Top-up Amount (₦)</label>
          <input type="number" class="form-control" style="font-size: 20px; font-weight: 700;" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Top-up eTag</button>
      </form>
    `;
  } else if (serviceType === 'gaming') {
    title.textContent = 'Sports and Gaming';
    subtitle.textContent = 'Fund your betting or gaming wallets safely';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Sports & Gaming')">
        <div class="form-group">
          <label>Gaming Platform</label>
          <select class="form-control" required>
            <option>Bet9ja</option><option>SportyBet</option><option>Nairabet</option><option>1xBet</option>
          </select>
        </div>
        <div class="form-group">
          <label>User ID / Account Number</label>
          <input type="text" placeholder="Enter Platform User ID" class="form-control" required />
        </div>
        <div class="form-group">
          <label>Deposit Amount (₦)</label>
          <input type="number" class="form-control" style="font-size: 20px; font-weight: 700;" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Fund Wallet</button>
      </form>
    `;
  } else if (serviceType === 'religious') {
    title.textContent = 'Religious Institutions & NGO';
    subtitle.textContent = 'Seamlessly send tithes, offerings, and donations';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Religious & NGO')">
        <div class="form-group">
          <label>Institution / NGO Name</label>
          <input type="text" placeholder="Search Church, Mosque or NGO..." class="form-control" required />
        </div>
        <div class="form-group">
          <label>Giving Type</label>
          <select class="form-control" required>
            <option>Tithe</option><option>Offering</option><option>Zakat</option><option>Charity Donation</option>
          </select>
        </div>
        <div class="form-group">
          <label>Amount (₦)</label>
          <input type="number" class="form-control" style="font-size: 20px; font-weight: 700;" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Complete Donation</button>
      </form>
    `;
  } else if (serviceType === 'insurance') {
    title.textContent = 'Insurance & HMO';
    subtitle.textContent = 'Pay for life, vehicle & health insurance policies';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Insurance & HMO')">
        <div class="form-group">
          <label>Insurance Provider</label>
          <input type="text" placeholder="e.g. Leadway, AXA Mansard, Reliance HMO" class="form-control" required />
        </div>
        <div class="form-group">
          <label>Policy Number / Enrollee ID</label>
          <input type="text" placeholder="Enter Policy ID" class="form-control" required />
        </div>
        <div class="form-group">
          <label>Premium Amount (₦)</label>
          <input type="number" class="form-control" style="font-size: 20px; font-weight: 700;" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Pay Premium</button>
      </form>
    `;
  } else if (serviceType === 'investments') {
    title.textContent = 'Capital Market & Investments';
    subtitle.textContent = 'Fund your investment portfolios & trading accounts';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Investments')">
        <div class="form-group">
          <label>Investment Platform / Broker</label>
          <input type="text" placeholder="e.g. Bamboo, Trove, ARM" class="form-control" required />
        </div>
        <div class="form-group">
          <label>Account ID / CSCS Number</label>
          <input type="text" placeholder="Enter Account ID" class="form-control" required />
        </div>
        <div class="form-group">
          <label>Amount (₦)</label>
          <input type="number" class="form-control" style="font-size: 20px; font-weight: 700;" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Fund Account</button>
      </form>
    `;
  } else if (serviceType === 'distributors') {
    title.textContent = 'Distributors & Agent Payments';
    subtitle.textContent = 'Settle bulk purchases and agency fees';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Distributors')">
        <div class="form-group">
          <label>Company / Principal</label>
          <input type="text" placeholder="e.g. FMCG Corp, Brewery" class="form-control" required />
        </div>
        <div class="form-group">
          <label>Agent / Distributor ID</label>
          <input type="text" placeholder="Enter Agent ID" class="form-control" required />
        </div>
        <div class="form-group">
          <label>Amount (₦)</label>
          <input type="number" class="form-control" style="font-size: 20px; font-weight: 700;" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Process Payment</button>
      </form>
    `;
  } else if (serviceType === 'financial') {
    title.textContent = 'Financial Institutions';
    subtitle.textContent = 'Loan repayments and microfinance deposits';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Financial Institutions')">
        <div class="form-group">
          <label>Institution Name</label>
          <input type="text" placeholder="e.g. LAPO, Renmoney, Mutual Trust" class="form-control" required />
        </div>
        <div class="form-group">
          <label>Loan / Account Number</label>
          <input type="text" placeholder="Enter Account Number" class="form-control" required />
        </div>
        <div class="form-group">
          <label>Amount (₦)</label>
          <input type="number" class="form-control" style="font-size: 20px; font-weight: 700;" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Make Payment</button>
      </form>
    `;
  } else if (serviceType === 'infotech') {
    title.textContent = 'Infotechs & Other Services';
    subtitle.textContent = 'Pay for tech services, hosting, and cloud tools';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Infotechs')">
        <div class="form-group">
          <label>Service Provider</label>
          <input type="text" placeholder="e.g. Web Host, SaaS Platform" class="form-control" required />
        </div>
        <div class="form-group">
          <label>Invoice / Reference Number</label>
          <input type="text" placeholder="Enter Reference" class="form-control" required />
        </div>
        <div class="form-group">
          <label>Amount (₦)</label>
          <input type="number" class="form-control" style="font-size: 20px; font-weight: 700;" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Pay Invoice</button>
      </form>
    `;
  } else {
    // Default Fallback Form
    title.textContent = 'Pay Utility Bill';
    subtitle.textContent = 'Secure single-tap payment';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Utility Bill')">
        <div class="form-group">
          <label for="genericAccount">Account / Smartcard / Account Reference</label>
          <input type="text" id="genericAccount" value="${escapeHtml(defaultAccount)}" placeholder="Enter ID number" class="form-control" required />
        </div>
        <div class="form-group">
          <label for="genericAmount">Amount (₦)</label>
          <input type="number" id="genericAmount" value="5000" class="form-control" style="font-size: 20px; font-weight: 700;" required />
        </div>
        <button type="submit" class="btn-primary w-full" style="margin-top: 12px;" id="btnSubmitBill">
          <span>Process Payment</span>
        </button>
      </form>
    `;
  }


  modal.classList.add('active');
  const firstInput = content.querySelector('input, select');
  if (firstInput) firstInput.focus();
}

function closeBillModal(e) {
  if (e && e.target !== e.currentTarget) return;
  const modal = document.getElementById('billActionModal');
  if (modal) modal.classList.remove('active');
}

/* 5. Payment results (live categories are submitted by billsLive.js) */
function handlePaid(payment) {
  fetchLiveWalletBalance();
  fetchLivePaymentHistory();
  const label = payment.title || 'Payment';
  if (payment.status === 'successful') {
    announceAccessibilityMessage(`${label} payment confirmed.`);
    showBillReceipt(payment);
    if (payment.token_pending) {
      watchPayment(payment.reference, document.getElementById('billHistoryContainer'), showBillReceipt);
    }
  } else {
    announceAccessibilityMessage(`${label} is processing.`);
    showSuccessAlert(`${label} is processing.\nYou have been charged \u20A6${Number(payment.total).toLocaleString()}. If it can't be completed you'll be refunded automatically. We'll update your history shortly.`);
    watchPayment(payment.reference, document.getElementById('billHistoryContainer'), (settledPayment) => {
      fetchLiveWalletBalance();
      if (settledPayment.status === 'successful') showBillReceipt(settledPayment);
    });
  }
}

// Categories that are not connected to a payment provider yet. Never pretend a payment happened.
function handleBillSubmit(event, serviceName) {
  event.preventDefault();
  closeBillModal();
  showErrorNotice(`${serviceName} payments are not available yet. No money has been taken from your wallet.`);
  announceAccessibilityMessage(`${serviceName} payments are not available yet.`);
}

function toggleAutopayState(checkbox, title) {
  const status = checkbox.checked ? 're-enabled' : 'paused';
  announceAccessibilityMessage(`Auto-Pay ${status} for ${title}`);
}

function copyTokenText(text, btn) {
  navigator.clipboard.writeText(text).then(() => {
    const originalText = btn.textContent;
    btn.textContent = 'Copied!';
    announceAccessibilityMessage("Meter token copied to clipboard.");
    setTimeout(() => { btn.textContent = originalText; }, 2000);
  });
}

function showSuccessAlert(msg) {
  alert(msg);
}

function showErrorNotice(text) {
  const notice = document.getElementById('globalErrorNotice');
  const noticeText = document.getElementById('globalErrorText');
  if (notice && noticeText) {
    noticeText.textContent = text;
    notice.style.display = 'flex';
  }
}

function hideErrorNotice() {
  const notice = document.getElementById('globalErrorNotice');
  if (notice) notice.style.display = 'none';
}

function retryLastOperation() {
  hideErrorNotice();
  fetchLiveWalletBalance();
  fetchLivePaymentHistory();
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/* 6. Search Filter for Services */
/* 6. Search Filter for Services */
function filterBillServices() {
  const input = document.getElementById('billSearchInput');
  const filter = input.value.toLowerCase();
  const grid = document.getElementById('billsCategoryGrid');
  const cards = grid.getElementsByClassName('bill-service-card');

  let visibleCount = 0;

  for (let i = 0; i < cards.length; i++) {
    const title = cards[i].querySelector('h3').textContent.toLowerCase();
    const description = cards[i].querySelector('p').textContent.toLowerCase();
    
    if (title.indexOf(filter) > -1 || description.indexOf(filter) > -1) {
      // Force display to flex with !important
      cards[i].style.setProperty('display', 'flex', 'important');
      visibleCount++;
    } else {
      // Force display to none with !important to override the CSS class
      cards[i].style.setProperty('display', 'none', 'important');
    }
  }

  // Optional: Accessibility announcement for screen readers
  announceAccessibilityMessage(`Showing ${visibleCount} matching services.`);
}

// The page's inline onclick/onsubmit handlers look these up on window (this file is an ES module).
Object.assign(window, {
  closeBillModal, copyTokenText, filterBillServices, handleBillSubmit,
  openBillModal, openScheduleBill, retryLastOperation, switchBillsTab, toggleAutopayState, toggleHeaderNavMenu,
});
