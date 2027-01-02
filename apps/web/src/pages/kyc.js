import { ApiError } from '../api/client.js';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { authorizedRequest, hydrateProfile, isAuthenticated } from '../state/session.js';
import { safeNext } from '../ui/kycGate.js';
import { $ } from '../ui/dom.js';

const next = safeNext(new URLSearchParams(window.location.search).get('next') || '');
const PANELS = ['kycLoading', 'kycStart', 'kycCode', 'kycDone'];
let status = null;

function show(id) {
  PANELS.forEach((p) => { $(p).hidden = p !== id; });
}

function message(box, text, warn = false) {
  box.textContent = text;
  box.classList.toggle('warn', warn);
  box.hidden = !text;
}

function niceDate(iso) {
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-NG', { day: 'numeric', month: 'long', year: 'numeric' });
}

const type = () => document.querySelector('input[name="kycType"]:checked').value;

function showAccount(account) {
  $('kycAccount').hidden = !account;
  $('kycCopy').hidden = !account;
  if (!account) return;
  $('kycBank').textContent = account.bank_name || 'Safe Haven MFB';
  $('kycAcctNo').textContent = account.account_number;
  $('kycAcctName').textContent = account.account_name || '';
}

function showDone(account, justNow) {
  show('kycDone');
  $('kycDoneText').textContent = account
    ? 'Money sent to this account number is added to your wallet automatically.'
    : (justNow ? 'Your identity is confirmed. Your own account number will appear here once it is ready.' : 'Your identity is already confirmed.');
  showAccount(account);
  $('kycLater').hidden = true;
  message($('kycNotice'), '');
}

function errorText(err, fallback) {
  return err instanceof ApiError && err.message ? err.message : fallback;
}

async function load() {
  if (!isAuthenticated()) {
    window.location.replace(`auth.html?next=${encodeURIComponent('kyc.html')}`);
    return;
  }
  $('kycBack').href = next;
  try {
    status = await authorizedRequest(ENDPOINTS.kyc.account);
  } catch (err) {
    show('kycStart');
    message($('kycNotice'), errorText(err, 'Could not reach theKapita. Check your connection and try again.'), true);
    return;
  }
  if (status.verified || status.kyc_tier >= 2) return showDone(status.account, false);
  if (!status.required) {
    message($('kycNotice'), 'Identity verification is not needed right now.');
    $('kycStart').hidden = true;
    $('kycLoading').hidden = true;
    return;
  }
  show('kycStart');
  if (status.blocked) {
    message($('kycNotice'), 'Top-ups, withdrawals and bill payments are paused until you verify.', true);
  } else {
    const when = status.deadline ? `Please verify by ${niceDate(status.deadline)}.` : 'Please verify soon.';
    message($('kycNotice'), `${when} After that, top-ups, withdrawals and bill payments need a verified account.`);
    $('kycLater').hidden = false;
  }
}

document.querySelectorAll('input[name="kycType"]').forEach((radio) => {
  radio.addEventListener('change', () => {
    const label = type().toUpperCase();
    $('kycNumberLabel').textContent = `Your ${label} (11 digits)`;
    $('kycNumber').value = '';
    $('kycStartError').textContent = '';
  });
});

$('kycNumber').addEventListener('input', (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 11); });
$('kycOtp').addEventListener('input', (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 8); });

$('kycStartForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const error = $('kycStartError');
  const number = $('kycNumber').value.trim();
  error.textContent = '';
  if (!/^\d{11}$/.test(number)) {
    error.textContent = `A ${type().toUpperCase()} has 11 digits.`;
    return;
  }
  const button = $('kycStartBtn');
  button.disabled = true;
  button.textContent = 'Sending code\u2026';
  try {
    await authorizedRequest(ENDPOINTS.kyc.start, { method: 'POST', body: { type: type(), number }, timeout: 30000 });
    $('kycCodeHint').textContent = `We sent a code to the phone registered with your ${type().toUpperCase()}.`;
    $('kycOtp').value = '';
    show('kycCode');
    $('kycOtp').focus();
  } catch (err) {
    error.textContent = errorText(err, 'Could not send the code. Please try again.');
  } finally {
    button.disabled = false;
    button.textContent = 'Send code';
  }
});

$('kycRetry').addEventListener('click', () => show('kycStart'));

$('kycCodeForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const error = $('kycCodeError');
  const otp = $('kycOtp').value.trim();
  error.textContent = '';
  if (!/^\d{4,8}$/.test(otp)) {
    error.textContent = 'Enter the code you received.';
    return;
  }
  const button = $('kycCodeBtn');
  button.disabled = true;
  button.textContent = 'Verifying\u2026';
  try {
    const result = await authorizedRequest(ENDPOINTS.kyc.confirm, {
      method: 'POST', body: { type: type(), number: $('kycNumber').value.trim(), otp }, timeout: 45000,
    });
    $('kycNumber').value = '';   // the number is not kept on the page
    await hydrateProfile().catch(() => {});   // clears the reminder banner everywhere
    showDone(result.account, true);
  } catch (err) {
    error.textContent = errorText(err, 'Could not verify. Please try again.');
    if (err instanceof ApiError && err.status === 409) show('kycStart');   // the code expired: start again
  } finally {
    button.disabled = false;
    button.textContent = 'Verify';
  }
});

$('kycCopy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('kycAcctNo').textContent);
    $('kycCopy').textContent = 'Copied';
  } catch {
    $('kycCopy').textContent = $('kycAcctNo').textContent;
  }
});
$('kycContinue').addEventListener('click', () => window.location.assign(next));
$('kycLater').addEventListener('click', () => window.location.assign(next));

load();
