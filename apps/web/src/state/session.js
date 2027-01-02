/**
 * SINGLE OWNER of session state (JWT tokens + the signed-in user).
 *
 * Every other module reads session state through the functions exported
 * here — none of them touch localStorage directly, and none of them keep
 * their own copy of the user's name/email/kapita_id. That's the specific
 * rule this file exists to enforce: it's the fix for the ₦184,500 vs
 * ₦245,500 class of bug, applied to identity instead of balance.
 */
import { request, ApiError } from '../api/client.js';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { clearActivity, isIdle, markActive, startIdleWatch } from './idle.js';

const STORAGE_KEY = 'kapita.session.v1';

function emptyState() {
  return { accessToken: null, refreshToken: null, user: null };
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : emptyState();
  } catch {
    return emptyState();
  }
}

let state = load();
const listeners = new Set();
// Pages that never refresh the profile still show the verification reminder from the cached user.
queueMicrotask(() => promptKycIfNeeded());

function persist() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  listeners.forEach((fn) => fn(state));
  promptLegalIfNeeded();
  promptKycIfNeeded();
}

/** When Safe Haven is in use, everyone must verify a BVN or NIN: a banner first, then (after the server's deadline)
 * a redirect to the verification page. The server makes the final call: see `user.kyc`. */
function promptKycIfNeeded() {
  if (typeof document === 'undefined' || !state.accessToken || !state.user?.kyc) return;
  import('../ui/kycGate.js').then((m) => m.applyKycGate(state.user));
}

/** Existing users (and anyone whose accepted version is out of date) must accept the Terms of Service and
 * Privacy Policy. The prompt is loaded on demand so pages that never need it don't pay for it. */
function promptLegalIfNeeded() {
  const legal = state.user?.legal;
  if (typeof document === 'undefined' || !state.accessToken || !legal || legal.accepted) return;
  const show = () => import('../ui/legalGate.js').then((m) => m.showLegalGate(legal));
  if (document.body) show();
  else document.addEventListener('DOMContentLoaded', show, { once: true });
}

/** Call from any page to react to login/logout/profile changes, e.g.
 * updating the header avatar the moment hydrateProfile() resolves. */
export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getSession() {
  return state;
}
export function getAccessToken() {
  return state.accessToken;
}
export function isAuthenticated() {
  return Boolean(state.accessToken);
}
export function getCurrentUser() {
  return state.user;
}

function applyTokens(tokens) {
  state = { ...state, accessToken: tokens.access_token, refreshToken: tokens.refresh_token };
  persist();
}

export async function login(identifier, password) {
  const tokens = await request(ENDPOINTS.auth.login, { method: 'POST', body: { identifier, password } });
  markActive();
  applyTokens(tokens);
  await hydrateProfile();
}

export async function loginWithGoogle(credential) {
  const tokens = await request(ENDPOINTS.auth.google, { method: 'POST', body: { credential } });
  markActive();
  applyTokens(tokens);
  await hydrateProfile();
}

/** Forgot password: 1) email a code  2) trade it for a reset token  3) set the new password. No session involved. */
export function requestPasswordReset(identifier) {
  return request(ENDPOINTS.auth.forgotPassword, { method: 'POST', body: { identifier } });
}

export function verifyResetCode(identifier, code) {
  return request(ENDPOINTS.auth.verifyResetCode, { method: 'POST', body: { identifier, code } });
}

export function resetPassword(resetToken, newPassword) {
  return request(ENDPOINTS.auth.resetPassword, { method: 'POST', body: { reset_token: resetToken, new_password: newPassword } });
}

export async function register({ fullName, email, phone, password, acceptTerms = false }) {
  const tokens = await request(ENDPOINTS.auth.register, {
    method: 'POST',
    body: { full_name: fullName, email, phone, password, accept_terms: acceptTerms },
  });
  markActive();
  applyTokens(tokens);
  await hydrateProfile();
}

export async function hydrateProfile() {
  const user = await authorizedRequest(ENDPOINTS.profile.me);
  state = { ...state, user };
  persist();
  return user;
}

/** Resolves immediately if the signed-in user has accepted the current Terms/Privacy Policy; otherwise shows the
 * acceptance screen and resolves once they agree. The sign-in flow awaits this before leaving the auth page. */
export async function ensureLegalAccepted() {
  const legal = state.user?.legal;
  if (!state.accessToken || !legal || legal.accepted) return;
  const { showLegalGate } = await import('../ui/legalGate.js');
  await showLegalGate(legal);
}

/** Record acceptance of the versions the user was shown, then refresh the cached profile. */
export async function acceptLegal(legal) {
  await authorizedRequest(ENDPOINTS.profile.legalAccept, {
    method: 'POST',
    body: { terms_version: legal.terms_version, privacy_version: legal.privacy_version },
  });
  return hydrateProfile();
}

export async function updateProfile(profile) {
  const user = await authorizedRequest(ENDPOINTS.profile.me, {
    method: 'PATCH',
    body: profile,
  });
  state = { ...state, user };
  persist();
  return user;
}

export async function closeAccount() {
  await authorizedRequest(ENDPOINTS.profile.closeAccount, { method: 'DELETE' });
  logout();
}

export async function updatePreferences(prefs) {
  const preferences = await authorizedRequest(ENDPOINTS.profile.preferences, { method: 'PATCH', body: prefs });
  state = { ...state, user: { ...state.user, preferences } };
  persist();
  return preferences;
}

export async function updateSettings(settings) {
  const next = await authorizedRequest(ENDPOINTS.profile.settings, { method: 'PATCH', body: settings });
  state = { ...state, user: { ...state.user, settings: next } };
  persist();
  return next;
}

export function logout() {
  // Best-effort revoke of the refresh token on the server; never block sign-out on it.
  const refreshToken = state.refreshToken;
  if (refreshToken) {
    request(ENDPOINTS.auth.logout, { method: 'POST', body: { refresh_token: refreshToken } }).catch(() => {});
  }
  localStorage.removeItem('kapita.ride.active.v1');
  clearActivity();
  state = emptyState();
  persist();
}

/**
 * Every other state module (ledger.js, a future cart-checkout call, etc.)
 * should call protected endpoints through this, not through the raw
 * request() in api/client.js — this is the one place that knows how to
 * silently refresh an expired access token and retry exactly once before
 * giving up and surfacing the error.
 */
// Refresh tokens are single-use on the server, so parallel 401s must share ONE
// refresh call; a second call with the same token would be rejected and sign the user out.
let refreshInFlight = null;
function refreshTokens() {
  if (!refreshInFlight) {
    refreshInFlight = request(ENDPOINTS.auth.refresh, {
      method: 'POST',
      body: { refresh_token: state.refreshToken },
    })
      // Signed out while we were waiting (e.g. idle timeout): don't bring the session back.
      .then((tokens) => { if (state.refreshToken) applyTokens(tokens); })
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

function accessTokenExpiresSoon() {
  const payloadSegment = state.accessToken?.split('.')[1];
  if (!payloadSegment) return false;

  try {
    const base64 = payloadSegment.replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')));
    return typeof payload.exp === 'number' && payload.exp <= Date.now() / 1000 + 30;
  } catch {
    return false;
  }
}

async function refreshOrSignOut() {
  try {
    await refreshTokens();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      state = emptyState();
      persist();
      window.location.href = 'auth.html';
    }
    throw err;
  }
}

export async function authorizedRequest(path, opts = {}) {
  const attempt = () =>
    request(path, {
      ...opts,
      headers: { ...(opts.headers || {}), Authorization: `Bearer ${state.accessToken}` },
    });

  if (accessTokenExpiresSoon()) {
    if (state.refreshToken) {
      await refreshOrSignOut();
    } else {
      state = emptyState();
      persist();
      window.location.href = 'auth.html';
      throw new ApiError(401, 'Your session has expired. Please sign in again.');
    }
  }

  try {
    return await attempt();
  } catch (err) {
    if (err instanceof ApiError && err.code === 'kyc_required' && typeof document !== 'undefined'
        && !/(^|\/)kyc\.html$/.test(window.location.pathname)) {
      import('../ui/kycGate.js').then((m) => m.goToKyc());
      throw err;
    }
    if (err instanceof ApiError && err.status === 401) {
      if (!state.refreshToken) {
        state = emptyState();
        persist();
        window.location.href = 'auth.html';
        throw err;
      }

      await refreshOrSignOut();
      return attempt();
    }
    throw err;
  }
}

function goToSignIn(timedOut) {
  const page = window.location.pathname.split('/').pop();
  if (page === 'auth.html') return;
  const next = timedOut && page ? `?next=${encodeURIComponent(page)}` : '';
  window.location.href = `auth.html${next}`;
}

/** Signs out after 10 minutes without activity. Returns true when there is no longer a session to keep alive. */
function checkIdle() {
  if (!state.accessToken) return true;
  if (!load().accessToken) { // another tab signed out
    state = emptyState();
    goToSignIn(false);
    return true;
  }
  if (!isIdle()) return false;
  logout();
  goToSignIn(true);
  return true;
}

// Must run before anything below uses the stored session.
if (typeof document !== 'undefined') {
  if (state.accessToken && !checkIdle() && !localStorage.getItem('kapita.lastActive')) markActive();
  startIdleWatch(checkIdle);
}

// On every page load: pick up the legal status for users whose cached profile predates it, and re-show the
// prompt if they still owe an acceptance (e.g. they reloaded without accepting).
if (typeof document !== 'undefined' && state.accessToken && state.user) {
  if (!state.user.legal) hydrateProfile().catch(() => {});
  else promptLegalIfNeeded();
}

if (typeof document !== 'undefined' && state.accessToken && state.user?.legal?.accepted !== false
    && !/\/auth\.html$/.test(window.location.pathname)) {
  import('../ui/splitAlert.js').then((module) => module.startSplitAlerts())
    .catch((error) => console.error('Could not start split-bill alerts.', error));
}
