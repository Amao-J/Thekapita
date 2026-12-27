import {
  login, loginWithGoogle, register, isAuthenticated, ensureLegalAccepted,
  requestPasswordReset, verifyResetCode, resetPassword,
} from '../state/session.js';
import { passwordIssues, validateRegisterForm } from '@thekapita/shared/validators';
import { ApiError } from '../api/client.js';

const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID;

// Where to go after signing in: ?next=driver.html returns people to the page that sent them here.
// Only a local HTML file with a restricted optional query is accepted, preventing open redirects.
function afterAuthUrl() {
  const next = new URLSearchParams(window.location.search).get('next') || '';
  return /^[a-z0-9-]+\.html(\?[\w=&.-]*)?$/i.test(next) ? next : 'index.html';
}

if (isAuthenticated()) {
  window.location.href = afterAuthUrl();
}

function showError(el, message) {
  if (!el) return;
  el.textContent = message;
  el.hidden = false;
  el.classList.add('visible-error');
}

function hideError(el) {
  if (!el) return;
  el.hidden = true;
  el.classList.remove('visible-error');
}

function setBusy(form, busy, busyText = 'Please wait...') {
  const btn = form.querySelector('button[type="submit"]');
  if (!btn) return;
  btn.disabled = busy;
  btn.dataset.originalText ??= btn.textContent;
  
  if (busy) {
    btn.innerHTML = `<span class="btn-spinner"></span> ${busyText}`;
  } else {
    btn.textContent = btn.dataset.originalText;
  }
}

function wireSignIn() {
  const form = document.getElementById('signInForm');
  const errorEl = document.getElementById('signInError');
  if (!form) return;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    hideError(errorEl);
    const infoEl = document.getElementById('signInInfo');
    if (infoEl) infoEl.hidden = true;
    const identifier = document.getElementById('signinIdentifier').value.trim();
    const password = document.getElementById('signinPassword').value;

    setBusy(form, true, 'Signing in...');
    try {
      await login(identifier, password);
      await ensureLegalAccepted();
      window.location.href = afterAuthUrl();
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'Could not reach theKapita API server. Check your connection.';
      showError(errorEl, message);
    } finally {
      setBusy(form, false);
    }
  });
}

function wireSignUp() {
  const form = document.getElementById('signUpForm');
  const errorEl = document.getElementById('signUpError');
  if (!form) return;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    hideError(errorEl);

    const fields = {
      fullName: document.getElementById('signupFullName').value.trim(),
      email: document.getElementById('signupEmail').value.trim(),
      phone: document.getElementById('signupPhone').value.trim(),
      password: document.getElementById('signupPassword').value,
      acceptTerms: Boolean(document.getElementById('agreeTerms')?.checked),
    };

    const { valid, errors } = validateRegisterForm(fields);
    if (!valid) {
      showError(errorEl, Object.values(errors)[0]);
      return;
    }

    setBusy(form, true, 'Creating Account...');
    try {
      await register(fields);
      await ensureLegalAccepted();
      window.location.href = afterAuthUrl();
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'Could not reach theKapita API server. Check your connection.';
      showError(errorEl, message);
    } finally {
      setBusy(form, false);
    }
  });
}


const RESEND_SECONDS = 60; // matches the server's resend cooldown

function wireForgotPassword() {
  const form = document.getElementById('forgotForm');
  if (!form) return;
  const $ = (id) => document.getElementById(id);
  const errorEl = $('forgotError');
  const infoEl = $('forgotInfo');
  const copy = {
    request: ['Forgot your password?', "Enter your email or theKapita ID and we'll email you a 6-digit code.", 'Send reset code'],
    code: ['Check your email', 'We sent a 6-digit code to the email on this account. It expires in 10 minutes.', 'Verify code'],
    password: ['Create a new password', 'Use at least 8 characters, including a number.', 'Update password'],
  };
  let step = 'request';
  let resetToken = null;
  let tokenExpiresAt = 0;
  let cooldown = 0;
  let timer = null;

  function setStep(next) {
    step = next;
    form.querySelectorAll('[data-step]').forEach((el) => { el.hidden = el.dataset.step !== next; });
    const [title, help, button] = copy[next];
    $('forgotTitle').textContent = title;
    $('forgotHelp').textContent = help;
    $('forgotSubmit').textContent = button;
    form.querySelector('button[type="submit"]').dataset.originalText = button;
    hideError(errorEl);
    infoEl.hidden = true;
    const focusId = { request: 'forgotIdentifier', code: 'forgotCode', password: 'forgotNewPassword' }[next];
    $(focusId)?.focus();
  }

  function renderResend() {
    const btn = $('forgotResend');
    btn.disabled = cooldown > 0;
    btn.textContent = cooldown > 0 ? `Resend code in ${cooldown}s` : "Didn't get it? Resend code";
  }

  function startCooldown() {
    cooldown = RESEND_SECONDS;
    clearInterval(timer);
    renderResend();
    timer = setInterval(() => {
      cooldown -= 1;
      renderResend();
      if (cooldown <= 0) clearInterval(timer);
    }, 1000);
  }

  function open() {
    $('signInForm').classList.remove('active');
    $('signUpForm').classList.remove('active');
    form.classList.add('active');
    document.querySelector('.auth-tabs').hidden = true;
    document.querySelector('.auth-divider').hidden = true;
    document.querySelector('.social-auth-grid').hidden = true;
    $('forgotIdentifier').value = $('signinIdentifier').value.trim();
    setStep('request');
  }

  function close() {
    clearInterval(timer);
    cooldown = 0;
    resetToken = null;
    form.reset();
    form.classList.remove('active');
    document.querySelector('.auth-tabs').hidden = false;
    document.querySelector('.auth-divider').hidden = false;
    document.querySelector('.social-auth-grid').hidden = false;
    switchAuthMode('signin');
  }

  function fail(err) {
    showError(errorEl, err instanceof ApiError ? err.message : 'Could not reach theKapita API server. Check your connection.');
  }

  $('forgotLink').addEventListener('click', (event) => { event.preventDefault(); open(); });
  $('forgotBack').addEventListener('click', (event) => { event.preventDefault(); close(); });

  $('forgotResend').addEventListener('click', async () => {
    if (cooldown > 0) return;
    hideError(errorEl);
    try {
      await requestPasswordReset($('forgotIdentifier').value.trim());
      startCooldown();
      infoEl.textContent = 'If an account matches, a new code is on its way.';
      infoEl.hidden = false;
    } catch (err) {
      fail(err);
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    hideError(errorEl);
    infoEl.hidden = true;
    const identifier = $('forgotIdentifier').value.trim();
    try {
      if (step === 'request') {
        if (!identifier) { showError(errorEl, 'Enter your email or theKapita ID.'); return; }
        setBusy(form, true, 'Sending...');
        await requestPasswordReset(identifier);
        startCooldown();
        $('forgotCode').value = '';
        setStep('code');
      } else if (step === 'code') {
        const code = $('forgotCode').value.trim();
        if (!/^\d{6}$/.test(code)) { showError(errorEl, 'Enter the 6-digit code from your email.'); return; }
        setBusy(form, true, 'Verifying...');
        const res = await verifyResetCode(identifier, code);
        resetToken = res.reset_token;
        tokenExpiresAt = Date.now() + (res.expires_in ?? 600) * 1000;
        setStep('password');
      } else {
        const password = $('forgotNewPassword').value;
        const issues = passwordIssues(password);
        if (issues.length) { showError(errorEl, issues.join(' ')); return; }
        if (password !== $('forgotConfirmPassword').value) { showError(errorEl, 'The two passwords do not match.'); return; }
        if (Date.now() > tokenExpiresAt) {
          setStep('request');
          showError(errorEl, 'Your reset session expired. Please request a new code.');
          return;
        }
        setBusy(form, true, 'Updating...');
        await resetPassword(resetToken, password);
        const keep = identifier;
        close();
        $('signinIdentifier').value = keep;
        $('signinPassword').value = '';
        const signInInfo = $('signInInfo');
        signInInfo.textContent = 'Password updated. Sign in with your new password.';
        signInInfo.hidden = false;
      }
    } catch (err) {
      fail(err);
    } finally {
      setBusy(form, false);
    }
  });
}

wireSignIn();
wireSignUp();
wireForgotPassword();

function switchAuthMode(mode) {
  const signInForm = document.getElementById('signInForm');
  const signUpForm = document.getElementById('signUpForm');
  const tabSignIn = document.getElementById('tabSignIn');
  const tabSignUp = document.getElementById('tabSignUp');

  const isSignIn = mode === 'signin';

  if (signInForm) {
    signInForm.classList.toggle('active', isSignIn);
    signInForm.hidden = !isSignIn;
  }
  if (signUpForm) {
    signUpForm.classList.toggle('active', !isSignIn);
    signUpForm.hidden = isSignIn;
  }
  if (tabSignIn) {
    tabSignIn.classList.toggle('active', isSignIn);
    tabSignIn.setAttribute('aria-selected', String(isSignIn));
    tabSignIn.tabIndex = isSignIn ? 0 : -1;
  }
  if (tabSignUp) {
    tabSignUp.classList.toggle('active', !isSignIn);
    tabSignUp.setAttribute('aria-selected', String(!isSignIn));
    tabSignUp.tabIndex = !isSignIn ? 0 : -1;
  }
}

function togglePasswordVisibility(inputId, btn) {
  const input = document.getElementById(inputId);
  if (!input) return;
  const eyeOpenPaths = btn.querySelectorAll('.eye-open');
  const eyeClosedPath = btn.querySelector('.eye-closed');
  if (input.type === 'password') {
    input.type = 'text';
    eyeOpenPaths.forEach((path) => (path.style.display = 'none'));
    if (eyeClosedPath) eyeClosedPath.style.display = 'block';
  } else {
    input.type = 'password';
    eyeOpenPaths.forEach((path) => (path.style.display = 'block'));
    if (eyeClosedPath) eyeClosedPath.style.display = 'none';
  }
}

function handleSocialConnect(provider) {
  alert(`Connecting with ${provider}... (not yet wired to a real OAuth flow)`);
}

let googleScript;
function loadGoogleScript() {
  googleScript ||= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.onload = resolve;
    script.onerror = () => reject(new Error('Could not load Google sign-in.'));
    document.head.appendChild(script);
  });
  return googleScript;
}

async function onGoogleCredential({ credential }) {
  const errorEl = document.getElementById('signInError') || document.getElementById('signUpError');
  try {
    await loginWithGoogle(credential);
    await ensureLegalAccepted();
    window.location.href = afterAuthUrl();
  } catch (err) {
    showError(errorEl, err instanceof ApiError ? err.message : 'Could not reach theKapita API server.');
  }
}

async function initGoogleSignIn() {
  const holder = document.getElementById('googleSignIn');
  if (!holder) return;
  if (!GOOGLE_CLIENT_ID) {
    holder.hidden = true;
    return;
  }
  try {
    await loadGoogleScript();
  } catch {
    holder.hidden = true;
    return;
  }
  window.google.accounts.id.initialize({ client_id: GOOGLE_CLIENT_ID, callback: onGoogleCredential });
  const width = Math.min(400, Math.floor(holder.getBoundingClientRect().width || 280));
  window.google.accounts.id.renderButton(holder, {
    theme: 'outline', size: 'large', text: 'continue_with', shape: 'pill', width,
  });
}

document.addEventListener('DOMContentLoaded', initGoogleSignIn);

window.switchAuthMode = switchAuthMode;
window.togglePasswordVisibility = togglePasswordVisibility;
window.handleSocialConnect = handleSocialConnect;

if (new URLSearchParams(window.location.search).has('timeout')) {
  const notice = document.createElement('p');
  notice.setAttribute('role', 'status');
  notice.style.cssText = 'margin:0;padding:12px 16px;text-align:center;background:#fef3c7;color:#92400e;font-size:14px';
  notice.textContent = 'You were signed out after 10 minutes of inactivity. Sign in to continue.';
  document.body.prepend(notice);
}
