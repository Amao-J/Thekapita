/**
 * SINGLE OWNER of session state on mobile, exactly as
 * apps/web/src/state/session.js is on web — same exported functions, same
 * behavior, different storage backend underneath (SecureStore's encrypted
 * keychain/keystore instead of localStorage, since a stolen phone is a much
 * more realistic threat model than a stolen browser tab).
 *
 * NOTE: SecureStore is synchronous-feeling but its API is async — every
 * function here that touches storage is async, unlike the web version's
 * synchronous localStorage reads. Callers (screens) already await these.
 */
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { request, ApiError } from '../api/client.js';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { registerForPush, unregisterPush } from './push.js';

const ACCESS_KEY = 'kapita.accessToken';
const REFRESH_KEY = 'kapita.refreshToken';

let state = { accessToken: null, refreshToken: null, user: null };

// Automatic sign-out after 10 minutes without activity, including time spent in the background or closed.
export const IDLE_LIMIT_MS = 10 * 60 * 1000;
const ACTIVE_KEY = 'kapita.lastActive';
let lastActive = 0;
let lastSaved = 0;
let signedOutForIdle = false;
const listeners = new Set();

const webSessionStorage = {
  getItemAsync: async (key) => {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  },
  setItemAsync: async (key, value) => {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
  },
  deleteItemAsync: async (key) => {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
  },
};

const secureStorage = Platform.OS === 'web'
  ? webSessionStorage
  : SecureStore;

function notify() {
  listeners.forEach((fn) => fn(state));
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getSession() {
  return state;
}
export function isAuthenticated() {
  return Boolean(state.accessToken);
}
export function getCurrentUser() {
  return state.user;
}

/** Call once at app startup, before rendering the navigator, to restore a
 * previous session from the secure store. */
export async function restoreSession() {
  const [accessToken, refreshToken] = await Promise.all([
    secureStorage.getItemAsync(ACCESS_KEY),
    secureStorage.getItemAsync(REFRESH_KEY),
  ]);
  state = { ...state, accessToken, refreshToken };
  const stored = Number(await secureStorage.getItemAsync(ACTIVE_KEY)) || 0;
  if (accessToken && stored && Date.now() - stored >= IDLE_LIMIT_MS) {
    await logout({ idle: true });
  } else if (accessToken) {
    markActive();
    try {
      await hydrateProfile();
      registerForPush(authorizedRequest); // fire and forget; never blocks startup
    } catch {
      // Stored token is dead (expired/revoked) — clear it rather than
      // leave the app thinking it's signed in when every call will 401.
      await logout();
    }
  }
  notify();
}

async function applyTokens(tokens) {
  state = { ...state, accessToken: tokens.access_token, refreshToken: tokens.refresh_token };
  await Promise.all([
    secureStorage.setItemAsync(ACCESS_KEY, tokens.access_token),
    secureStorage.setItemAsync(REFRESH_KEY, tokens.refresh_token),
  ]);
  notify();
}

export async function login(identifier, password) {
  const tokens = await request(ENDPOINTS.auth.login, { method: 'POST', body: { identifier, password } });
  markActive();
  await applyTokens(tokens);
  await hydrateProfile();
  registerForPush(authorizedRequest);
}

async function loginWithSocialProvider(path, body) {
  const tokens = await request(path, { method: 'POST', body });
  markActive();
  await applyTokens(tokens);
  await hydrateProfile();
  registerForPush(authorizedRequest);
}

export function loginWithGoogle(credential) {
  return loginWithSocialProvider(ENDPOINTS.auth.google, { credential });
}

export function loginWithApple(credential, fullName) {
  return loginWithSocialProvider(ENDPOINTS.auth.apple, {
    credential,
    full_name: fullName,
  });
}

export async function register({ fullName, email, phone, password, acceptTerms = false }) {
  const tokens = await request(ENDPOINTS.auth.register, {
    method: 'POST',
    body: { full_name: fullName, email, phone, password, accept_terms: acceptTerms },
  });
  markActive();
  await applyTokens(tokens);
  await hydrateProfile();
  registerForPush(authorizedRequest);
}

/** Forgot-password flow (no session involved, so plain request(), not authorizedRequest()).
 *  1) requestPasswordReset emails a code  2) verifyResetCode trades it for a short-lived reset token
 *  3) resetPassword sets the new password. The user then signs in normally. */
export function requestPasswordReset(identifier) {
  return request(ENDPOINTS.auth.forgotPassword, { method: 'POST', body: { identifier } });
}

export function verifyResetCode(identifier, code) {
  return request(ENDPOINTS.auth.verifyResetCode, { method: 'POST', body: { identifier, code } });
}

export function resetPassword(resetToken, newPassword) {
  return request(ENDPOINTS.auth.resetPassword, {
    method: 'POST',
    body: { reset_token: resetToken, new_password: newPassword },
  });
}

export async function hydrateProfile() {
  const user = await authorizedRequest(ENDPOINTS.profile.me);
  state = { ...state, user };
  notify();
  return user;
}

/** Record acceptance of the Terms of Service / Privacy Policy versions the user was shown, then refresh the profile. */
export async function acceptLegal(legal) {
  await authorizedRequest(ENDPOINTS.profile.legalAccept, {
    method: 'POST',
    body: { terms_version: legal.terms_version, privacy_version: legal.privacy_version },
  });
  return hydrateProfile();
}

export async function closeAccount() {
  await authorizedRequest(ENDPOINTS.profile.closeAccount, { method: 'DELETE' });
  await logout();
}

export function markActive() {
  lastActive = Date.now();
  if (lastActive - lastSaved > 15000) {
    lastSaved = lastActive;
    secureStorage.setItemAsync(ACTIVE_KEY, String(lastActive)).catch(() => {});
  }
}

/** Signs out if the limit has passed. */
export function checkIdle() {
  if (state.accessToken && lastActive && Date.now() - lastActive >= IDLE_LIMIT_MS) {
    logout({ idle: true }).catch((error) => console.warn('Idle sign-out failed:', error));
    return true;
  }
  return false;
}

/** Call on every touch. Checks first, so the tap that wakes a stale phone can't revive the session. */
export function noteActivity() {
  if (state.accessToken && !checkIdle()) markActive();
}

/** True once after an automatic sign-out, so the UI can explain what happened. */
export function consumeIdleNotice() {
  const was = signedOutForIdle;
  signedOutForIdle = false;
  return was;
}

/** `idle` sign-outs hide the screens at once and keep push on, so scheduled-payment alerts still arrive. */
export async function logout({ idle = false } = {}) {
  const { refreshToken } = state;
  if (idle) {
    signedOutForIdle = true;
    state = { accessToken: null, refreshToken: null, user: null };
    notify();
  } else if (state.accessToken) {
    try {
      await unregisterPush(authorizedRequest);
    } catch (error) {
      console.warn('Could not unregister this device from push notifications:', error);
    }
  }
  // Best-effort revoke on the server; never block sign-out on it.
  const token = state.refreshToken || refreshToken;
  if (token) request(ENDPOINTS.auth.logout, { method: 'POST', body: { refresh_token: token } }).catch(() => {});
  lastActive = 0;
  lastSaved = 0;
  state = { accessToken: null, refreshToken: null, user: null };
  await Promise.all([ACCESS_KEY, REFRESH_KEY, ACTIVE_KEY].map((key) => secureStorage.deleteItemAsync(key)));
  notify();
}

/** Same role as the web version: the one place that knows how to silently
 * refresh an expired access token and retry once. */
export async function authorizedRequest(path, opts = {}) {
  const attempt = () =>
    request(path, {
      ...opts,
      headers: { ...(opts.headers || {}), Authorization: `Bearer ${state.accessToken}` },
    });

  try {
    return await attempt();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401 && state.refreshToken) {
      const tokens = await request(ENDPOINTS.auth.refresh, {
        method: 'POST',
        body: { refresh_token: state.refreshToken },
      });
      if (!state.refreshToken) throw err; // signed out while refreshing: stay signed out
      await applyTokens(tokens);
      return attempt();
    }
    throw err;
  }
}
