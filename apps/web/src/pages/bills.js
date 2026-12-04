/* ==========================================
   THEKAPITA BILLS & PAYMENTS ENGINE (LIVE API + ACCESSIBILITY)
   ========================================== */

import { refreshBalance } from '../state/ledger.js';
import { isAuthenticated } from '../state/session.js';
import { ApiError } from '../api/client.js';
import { showBillReceipt } from '../ui/receipt.js';
import { showToast } from './app.js';
import {
  billKindForCategory, fetchSavedBillBeneficiaries, LIVE_KINDS, openLiveBillModal,
  renderBillHistory, renderSavedBillBeneficiaries, watchPayment,
} from './billsLive.js';
import { openSplitHub } from './splitBills.js';

// Global State
let isOnline = navigator.onLine;
let lastFailedOperation = null;
let pendingSplitRef = null;

function notify(message, type = 'info', duration) {
  if (typeof showToast === 'function') {
    showToast(message, type, duration);
  } else if (typeof window.showToast === 'function') {
    window.showToast(message, type, duration);
  }
}

function setFieldInvalid(el, invalid) {
  if (!el) return;
  el.classList.toggle('is-invalid', Boolean(invalid));
  el.setAttribute('aria-invalid', invalid ? 'true' : 'false');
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
  const selects = root.querySelectorAll('select:not([data-enhanced="true"])');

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
      if (!labelEl.id) labelEl.id = `bills-label-${select.id}`;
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
  const modalContent = document.getElementById('billModalContent');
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

document.addEventListener('DOMContentLoaded', () => {
  observeModalSelects();
  enhanceStyledSelects(document);
  initNetworkListeners();
  fetchLiveWalletBalance();
  fetchLivePaymentHistory();
  document.getElementById('repeatFrequentBill')?.addEventListener('click', (event) => {
    const { kind, account, provider, service, itemName, itemCode, billerCode } = event.currentTarget.dataset;
    if (kind) {
      openBillModal(
        kind, account || '', provider || '', service || '', itemName || '', itemCode || '', billerCode || '',
      );
    }
  });

  const params = new URLSearchParams(window.location.search);
  const pay = params.get('pay');
  const billBeneficiaryId = params.get('billBeneficiary');
  if (billBeneficiaryId) {
    void openSavedBillAccount(billBeneficiaryId);
  } else if (pay && LIVE_KINDS.has(pay)) {
    openBillModal(pay);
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
    announceAccessibilityMessage('Internet connection restored.');
    if (lastFailedOperation) retryLastOperation();
  });

  window.addEventListener('offline', () => {
    isOnline = false;
    toggleNetworkBanner(true, 'Network disconnected. Working in offline fallback mode.');
    announceAccessibilityMessage('Network disconnected.');
  });
}

function toggleNetworkBanner(show, text = '') {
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
    console.warn('[Kapita Pay] Could not refresh wallet balance:', error);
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
  if (btn) btn.setAttribute('aria-expanded', String(!isExpanded));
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
  document.querySelectorAll('.bills-view-pane').forEach((pane) => {
    pane.style.display = 'none';
  });

  document.querySelectorAll('.market-nav-btn').forEach((b) => {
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
function openBillModal(
  serviceType,
  defaultAccount = '',
  defaultProvider = '',
  defaultService = '',
  defaultItem = '',
  defaultItemCode = '',
  defaultBillerCode = '',
) {
  closeAllCustomSelects();
  const modal = document.getElementById('billActionModal');
  const title = document.getElementById('billModalTitle');
  const subtitle = document.getElementById('billModalSubtitle');
  const content = document.getElementById('billModalContent');
  if (!modal || !content) return;

  hideErrorNotice();

  if (serviceType === 'split') {
    openSplitHub({ modal, title, subtitle, content }, { onChange: fetchLiveWalletBalance, reference: pendingSplitRef });
    pendingSplitRef = null;
    enhanceStyledSelects(content);
    return;
  }

  if (LIVE_KINDS.has(serviceType)) {
    openLiveBillModal(
      serviceType,
      {
        account: defaultAccount,
        provider: defaultProvider,
        service: defaultService,
        item: defaultItem,
        itemCode: defaultItemCode,
        billerCode: defaultBillerCode,
      },
      { modal, title, subtitle, content },
      {
        onPaid: handlePaid,
        onBeneficiarySaved: () => renderSavedBillBeneficiaries(openBillModal),
      },
    );
    enhanceStyledSelects(content);
    return;
  }

  if (serviceType === 'travel') {
    title.textContent = 'Airlines, Travels & Logistics';
    subtitle.textContent = 'Pay for flights, bus bookings & shipping';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Travel & Logistics')" novalidate>
        <div class="form-group">
          <label for="travelBookingType">Booking Type</label>
          <select id="travelBookingType" name="bookingType" class="form-control">
            <option value="flight">Airline / Flight</option>
            <option value="bus">Bus Transit</option>
            <option value="shipping">Shipping Line Payment</option>
          </select>
        </div>
        <div class="form-group">
          <label for="travelBookingRef">Booking Reference (PNR) / Tracking ID</label>
          <input type="text" id="travelBookingRef" name="reference" placeholder="e.g. XYZ123" class="form-control" required />
        </div>
        <div class="form-group">
          <label for="travelAmount">Amount (₦)</label>
          <input type="number" id="travelAmount" name="amount" placeholder="0.00" min="1" step="0.01" inputmode="decimal" class="form-control amount-input-lg" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Confirm Booking Payment</button>
      </form>
    `;
  } else if (serviceType === 'government') {
    title.textContent = 'Government Taxes, Levies & Remita';
    subtitle.textContent = 'Settle FIRS, LIRS, VISA fees & eBillsPay';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Government Taxes')" novalidate>
        <div class="form-group">
          <label for="govAgency">Biller / Agency</label>
          <select id="govAgency" name="agency" class="form-control">
            <option value="remita">Remita (RRR)</option>
            <option value="ebillspay">NIBSS eBillsPay</option>
            <option value="visa">VISA Fee Payment</option>
            <option value="paydirect">PAYDIRECT</option>
          </select>
        </div>
        <div class="form-group">
          <label for="govRrr">RRR / Reference Number</label>
          <input type="text" id="govRrr" name="rrr" placeholder="Enter Reference Code" class="form-control" required />
        </div>
        <div class="form-group">
          <label for="govAmount">Amount (₦)</label>
          <input type="number" id="govAmount" name="amount" placeholder="0.00" min="1" step="0.01" inputmode="decimal" class="form-control amount-input-lg" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Process Payment</button>
      </form>
    `;
  } else if (serviceType === 'school') {
    title.textContent = 'Schools & Professional Bodies';
    subtitle.textContent = 'Pay tuition, alumni dues & professional fees';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'School & Pro Fees')" novalidate>
        <div class="form-group">
          <label for="schoolInstitution">Institution / Body</label>
          <input type="text" id="schoolInstitution" name="institution" placeholder="e.g. UNILAG, ICAN, NBA" class="form-control" required />
        </div>
        <div class="form-group">
          <label for="schoolMatric">Matric / Registration Number</label>
          <input type="text" id="schoolMatric" name="matric" placeholder="Enter Student ID" class="form-control" required />
        </div>
        <div class="form-group">
          <label for="schoolAmount">Amount (₦)</label>
          <input type="number" id="schoolAmount" name="amount" placeholder="0.00" min="1" step="0.01" inputmode="decimal" class="form-control amount-input-lg" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Pay Fees</button>
      </form>
    `;
  } else if (serviceType === 'estate') {
    title.textContent = 'Estates & Associations';
    subtitle.textContent = 'Pay estate resident dues & association levies';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Estate Dues')" novalidate>
        <div class="form-group">
          <label for="estateName">Estate / Association Name</label>
          <input type="text" id="estateName" name="estate" placeholder="Search Estate Name..." class="form-control" required />
        </div>
        <div class="form-group">
          <label for="estateUnit">House / Flat Number</label>
          <input type="text" id="estateUnit" name="unit" placeholder="e.g. Block 4, Flat B" class="form-control" required />
        </div>
        <div class="form-group">
          <label for="estateAmount">Amount (₦)</label>
          <input type="number" id="estateAmount" name="amount" placeholder="0.00" min="1" step="0.01" inputmode="decimal" class="form-control amount-input-lg" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Pay Dues</button>
      </form>
    `;
  } else if (serviceType === 'toll') {
    title.textContent = 'Toll Fees - LCC';
    subtitle.textContent = 'Top-up your eTag balance instantly';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Toll Fees')" novalidate>
        <div class="form-group">
          <label for="tollOperator">Toll Operator</label>
          <select id="tollOperator" name="operator" class="form-control" disabled>
            <option value="lcc" selected>Lekki Concession Company (LCC)</option>
          </select>
        </div>
        <div class="form-group">
          <label for="tollEtag">eTag / Account Number</label>
          <input type="text" id="tollEtag" name="etag" placeholder="Enter LCC eTag" class="form-control" required />
        </div>
        <div class="form-group">
          <label for="tollAmount">Top-up Amount (₦)</label>
          <input type="number" id="tollAmount" name="amount" placeholder="0.00" min="1" step="0.01" inputmode="decimal" class="form-control amount-input-lg" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Top-up eTag</button>
      </form>
    `;
  } else if (serviceType === 'gaming') {
    title.textContent = 'Sports and Gaming';
    subtitle.textContent = 'Fund your betting or gaming wallets safely';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Sports & Gaming')" novalidate>
        <div class="form-group">
          <label for="gamingPlatform">Gaming Platform</label>
          <select id="gamingPlatform" name="platform" class="form-control">
            <option value="bet9ja">Bet9ja</option>
            <option value="sportybet">SportyBet</option>
            <option value="nairabet">Nairabet</option>
            <option value="1xbet">1xBet</option>
          </select>
        </div>
        <div class="form-group">
          <label for="gamingUserId">User ID / Account Number</label>
          <input type="text" id="gamingUserId" name="userId" placeholder="Enter Platform User ID" class="form-control" required />
        </div>
        <div class="form-group">
          <label for="gamingAmount">Deposit Amount (₦)</label>
          <input type="number" id="gamingAmount" name="amount" placeholder="0.00" min="1" step="0.01" inputmode="decimal" class="form-control amount-input-lg" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Fund Wallet</button>
      </form>
    `;
  } else if (serviceType === 'religious') {
    title.textContent = 'Religious Institutions & NGO';
    subtitle.textContent = 'Seamlessly send tithes, offerings, and donations';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Religious & NGO')" novalidate>
        <div class="form-group">
          <label for="religiousOrg">Institution / NGO Name</label>
          <input type="text" id="religiousOrg" name="organization" placeholder="Search Church, Mosque or NGO..." class="form-control" required />
        </div>
        <div class="form-group">
          <label for="religiousGivingType">Giving Type</label>
          <select id="religiousGivingType" name="givingType" class="form-control">
            <option value="tithe">Tithe</option>
            <option value="offering">Offering</option>
            <option value="zakat">Zakat</option>
            <option value="donation">Charity Donation</option>
          </select>
        </div>
        <div class="form-group">
          <label for="religiousAmount">Amount (₦)</label>
          <input type="number" id="religiousAmount" name="amount" placeholder="0.00" min="1" step="0.01" inputmode="decimal" class="form-control amount-input-lg" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Complete Donation</button>
      </form>
    `;
  } else if (serviceType === 'insurance') {
    title.textContent = 'Insurance & HMO';
    subtitle.textContent = 'Pay for life, vehicle & health insurance policies';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Insurance & HMO')" novalidate>
        <div class="form-group">
          <label for="insuranceProvider">Insurance Provider</label>
          <input type="text" id="insuranceProvider" name="provider" placeholder="e.g. Leadway, AXA Mansard, Reliance HMO" class="form-control" required />
        </div>
        <div class="form-group">
          <label for="insurancePolicyId">Policy Number / Enrollee ID</label>
          <input type="text" id="insurancePolicyId" name="policyId" placeholder="Enter Policy ID" class="form-control" required />
        </div>
        <div class="form-group">
          <label for="insuranceAmount">Premium Amount (₦)</label>
          <input type="number" id="insuranceAmount" name="amount" placeholder="0.00" min="1" step="0.01" inputmode="decimal" class="form-control amount-input-lg" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Pay Premium</button>
      </form>
    `;
  } else if (serviceType === 'investments') {
    title.textContent = 'Capital Market & Investments';
    subtitle.textContent = 'Fund your investment portfolios & trading accounts';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Investments')" novalidate>
        <div class="form-group">
          <label for="investmentBroker">Investment Platform / Broker</label>
          <input type="text" id="investmentBroker" name="broker" placeholder="e.g. Bamboo, Trove, ARM" class="form-control" required />
        </div>
        <div class="form-group">
          <label for="investmentAccountId">Account ID / CSCS Number</label>
          <input type="text" id="investmentAccountId" name="accountId" placeholder="Enter Account ID" class="form-control" required />
        </div>
        <div class="form-group">
          <label for="investmentAmount">Amount (₦)</label>
          <input type="number" id="investmentAmount" name="amount" placeholder="0.00" min="1" step="0.01" inputmode="decimal" class="form-control amount-input-lg" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Fund Account</button>
      </form>
    `;
  } else if (serviceType === 'distributors') {
    title.textContent = 'Distributors & Agent Payments';
    subtitle.textContent = 'Settle bulk purchases and agency fees';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Distributors')" novalidate>
        <div class="form-group">
          <label for="distributorCompany">Company / Principal</label>
          <input type="text" id="distributorCompany" name="company" placeholder="e.g. FMCG Corp, Brewery" class="form-control" required />
        </div>
        <div class="form-group">
          <label for="distributorAgentId">Agent / Distributor ID</label>
          <input type="text" id="distributorAgentId" name="agentId" placeholder="Enter Agent ID" class="form-control" required />
        </div>
        <div class="form-group">
          <label for="distributorAmount">Amount (₦)</label>
          <input type="number" id="distributorAmount" name="amount" placeholder="0.00" min="1" step="0.01" inputmode="decimal" class="form-control amount-input-lg" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Process Payment</button>
      </form>
    `;
  } else if (serviceType === 'financial') {
    title.textContent = 'Financial Institutions';
    subtitle.textContent = 'Loan repayments and microfinance deposits';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Financial Institutions')" novalidate>
        <div class="form-group">
          <label for="financialInstitution">Institution Name</label>
          <input type="text" id="financialInstitution" name="institution" placeholder="e.g. LAPO, Renmoney, Mutual Trust" class="form-control" required />
        </div>
        <div class="form-group">
          <label for="financialAccountNo">Loan / Account Number</label>
          <input type="text" id="financialAccountNo" name="accountNo" placeholder="Enter Account Number" class="form-control" required />
        </div>
        <div class="form-group">
          <label for="financialAmount">Amount (₦)</label>
          <input type="number" id="financialAmount" name="amount" placeholder="0.00" min="1" step="0.01" inputmode="decimal" class="form-control amount-input-lg" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Make Payment</button>
      </form>
    `;
  } else if (serviceType === 'infotech') {
    title.textContent = 'Infotechs & Other Services';
    subtitle.textContent = 'Pay for tech services, hosting, and cloud tools';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Infotechs')" novalidate>
        <div class="form-group">
          <label for="infotechProvider">Service Provider</label>
          <input type="text" id="infotechProvider" name="provider" placeholder="e.g. Web Host, SaaS Platform" class="form-control" required />
        </div>
        <div class="form-group">
          <label for="infotechInvoice">Invoice / Reference Number</label>
          <input type="text" id="infotechInvoice" name="invoice" placeholder="Enter Reference" class="form-control" required />
        </div>
        <div class="form-group">
          <label for="infotechAmount">Amount (₦)</label>
          <input type="number" id="infotechAmount" name="amount" placeholder="0.00" min="1" step="0.01" inputmode="decimal" class="form-control amount-input-lg" required />
        </div>
        <button type="submit" class="btn-primary w-full" id="btnSubmitBill">Pay Invoice</button>
      </form>
    `;
  } else {
    title.textContent = 'Pay Utility Bill';
    subtitle.textContent = 'Secure single-tap payment';
    content.innerHTML = `
      <form onsubmit="handleBillSubmit(event, 'Utility Bill')" novalidate>
        <div class="form-group">
          <label for="genericAccount">Account / Smartcard / Account Reference</label>
          <input type="text" id="genericAccount" name="account" value="${escapeHtml(defaultAccount)}" placeholder="Enter ID number" class="form-control" required />
        </div>
        <div class="form-group">
          <label for="genericAmount">Amount (₦)</label>
          <input type="number" id="genericAmount" name="amount" value="5000" min="1" step="0.01" inputmode="decimal" class="form-control amount-input-lg" required />
        </div>
        <button type="submit" class="btn-primary w-full" style="margin-top: 12px;" id="btnSubmitBill">
          <span>Process Payment</span>
        </button>
      </form>
    `;
  }

  enhanceStyledSelects(content);
  modal.classList.add('active');
  const firstInput = content.querySelector('input:not([type="hidden"]), .kapita-select-trigger:not(:disabled), select:not(:disabled)');
  if (firstInput) firstInput.focus();
}

function closeBillModal(e) {
  if (e && e.target !== e.currentTarget) return;
  closeAllCustomSelects();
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
  } else {
    announceAccessibilityMessage(`${label} is processing.`);
    showSuccessAlert(`${label} is processing. You have been charged \u20A6${Number(payment.total).toLocaleString()}. If it cannot be completed, you will be refunded automatically.`);
    watchPayment(payment.reference, document.getElementById('billHistoryContainer'), (settledPayment) => {
      fetchLiveWalletBalance();
      if (settledPayment.status === 'successful') showBillReceipt(settledPayment);
    });
  }
}

function validateBillForm(form) {
  if (!form) return true;
  const fields = Array.from(form.querySelectorAll('input:not([type="hidden"]), select'));
  fields.forEach((el) => setFieldInvalid(el, false));

  for (const el of fields) {
    if (el.disabled) continue;
    if (el.hasAttribute('required') && !String(el.value || '').trim()) {
      setFieldInvalid(el, true);
      el.focus();
      notify('Please complete all required fields.', 'error');
      return false;
    }
    if (el.type === 'number') {
      const val = Number(el.value);
      const min = el.hasAttribute('min') ? Number(el.getAttribute('min')) : 0.01;
      if (Number.isNaN(val) || val < min) {
        setFieldInvalid(el, true);
        el.focus();
        notify(`Enter a valid amount of at least ₦${min.toLocaleString('en-NG')}.`, 'error');
        return false;
      }
    }
  }
  return true;
}

// Categories that are not connected to a payment provider yet. Never pretend a payment happened.
function handleBillSubmit(event, serviceName) {
  event?.preventDefault();
  const form = event?.target;
  if (!validateBillForm(form)) return;
  closeBillModal();
  showErrorNotice(`${serviceName} payments are not available yet. No money has been taken from your wallet.`);
  notify(`${serviceName} payments are not available yet.`, 'info');
  announceAccessibilityMessage(`${serviceName} payments are not available yet.`);
}

function toggleAutopayState(checkbox, title) {
  const status = checkbox.checked ? 're-enabled' : 'paused';
  notify(`Auto-Pay ${status} for ${title}.`, 'info');
  announceAccessibilityMessage(`Auto-Pay ${status} for ${title}`);
}

function copyTokenText(text, btn) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(() => {
      const originalText = btn.textContent;
      btn.textContent = 'Copied!';
      notify('Meter token copied to clipboard.', 'success');
      announceAccessibilityMessage('Meter token copied to clipboard.');
      setTimeout(() => { btn.textContent = originalText; }, 2000);
    }).catch(() => {
      notify('Could not copy token to clipboard.', 'error');
    });
  }
}

function showSuccessAlert(msg) {
  notify(msg, 'info', 6000);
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
function filterBillServices() {
  const input = document.getElementById('billSearchInput');
  const grid = document.getElementById('billsCategoryGrid');
  if (!input || !grid) return;

  const filter = input.value.toLowerCase().trim();
  const cards = Array.from(grid.getElementsByClassName('bill-service-card'));
  let visibleCount = 0;

  cards.forEach((card) => {
    const titleEl = card.querySelector('h3');
    const descEl = card.querySelector('p');
    const title = (titleEl?.textContent || '').toLowerCase();
    const description = (descEl?.textContent || '').toLowerCase();

    if (!filter || title.includes(filter) || description.includes(filter)) {
      card.style.setProperty('display', 'flex', 'important');
      visibleCount++;
    } else {
      card.style.setProperty('display', 'none', 'important');
    }
  });

  let emptyEl = document.getElementById('billsFilterEmpty');
  if (visibleCount === 0) {
    if (!emptyEl) {
      emptyEl = document.createElement('p');
      emptyEl.id = 'billsFilterEmpty';
      emptyEl.className = 'bill-beneficiary-message';
      emptyEl.style.padding = '12px 4px';
      grid.parentNode?.insertBefore(emptyEl, grid.nextSibling);
    }
    emptyEl.textContent = `No services matching "${input.value.trim()}".`;
  } else if (emptyEl) {
    emptyEl.remove();
  }

  announceAccessibilityMessage(`Showing ${visibleCount} matching services.`);
}

// The page's inline onclick/onsubmit handlers look these up on window (this file is an ES module).
Object.assign(window, {
  closeBillModal,
  copyTokenText,
  filterBillServices,
  handleBillSubmit,
  openBillModal,
  retryLastOperation,
  switchBillsTab,
  toggleAutopayState,
  toggleHeaderNavMenu,
});