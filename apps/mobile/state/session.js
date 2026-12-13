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
  if (accessToken) {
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
  await applyTokens(tokens);
  await hydrateProfile();
  registerForPush(authorizedRequest);
}

async function loginWithSocialProvider(path, body) {
  const tokens = await request(path, { method: 'POST', body });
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

export async function logout() {
  if (state.accessToken) {
    try {
      await unregisterPush(authorizedRequest);
    } catch (error) {
      console.warn('Could not unregister this device from push notifications:', error);
    }
  }
  state = { accessToken: null, refreshToken: null, user: null };
  await Promise.all([secureStorage.deleteItemAsync(ACCESS_KEY), secureStorage.deleteItemAsync(REFRESH_KEY)]);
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
      await applyTokens(tokens);
      return attempt();
    }
    throw err;
  }
}
