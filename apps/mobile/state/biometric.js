/**
 * Fingerprint / Face ID sign-in.
 *
 * How it works: after a successful password sign-in the person can opt in. We then keep their sign-in identifier and
 * password in expo-secure-store with `requireAuthentication: true`, which makes the OS (Android Keystore / iOS Keychain)
 * refuse to release them without a fresh biometric match. Signing in with a fingerprint reads them back and performs the
 * normal password login, so the server, token rotation and every other flow stay exactly as on the web.
 *
 * If the password was changed elsewhere, the stored one is rejected: we switch the feature off and ask for the password.
 * People who sign in with Google or Apple have no password to store; they stay signed in via the secure session instead.
 */
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { ApiError } from '../api/client.js';
import { login } from './session.js';

const CREDENTIALS_KEY = 'kapita.bio.credentials';
const ENABLED_KEY = 'kapita.bio.enabled';
const DECLINED_KEY = 'kapita.bio.declined';

export async function getBiometricInfo() {
  try {
    const [hardware, enrolled, types] = await Promise.all([
      LocalAuthentication.hasHardwareAsync(),
      LocalAuthentication.isEnrolledAsync(),
      LocalAuthentication.supportedAuthenticationTypesAsync(),
    ]);
    const face = types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION);
    const finger = types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT);
    const label = face && !finger ? (Platform.OS === 'ios' ? 'Face ID' : 'Face unlock') : finger && !face ? (Platform.OS === 'ios' ? 'Touch ID' : 'Fingerprint') : 'Biometrics';
    return { available: hardware && enrolled, label };
  } catch {
    return { available: false, label: 'Fingerprint' };
  }
}

export async function isBiometricEnabled() {
  try {
    return (await SecureStore.getItemAsync(ENABLED_KEY)) === '1';
  } catch {
    return false;
  }
}

export async function wasBiometricDeclined() {
  try {
    return (await SecureStore.getItemAsync(DECLINED_KEY)) === '1';
  } catch {
    return false;
  }
}

export async function declineBiometric() {
  try { await SecureStore.setItemAsync(DECLINED_KEY, '1'); } catch { /* ignore */ }
}

/** Confirms the person with the sensor first, then stores the credentials behind the biometric gate. */
export async function enableBiometric(identifier, password) {
  const result = await LocalAuthentication.authenticateAsync({
    promptMessage: 'Confirm to turn on biometric sign-in',
    cancelLabel: 'Cancel',
    disableDeviceFallback: true,
  });
  if (!result.success) return false;
  await SecureStore.setItemAsync(CREDENTIALS_KEY, JSON.stringify({ identifier, password }), {
    requireAuthentication: true,
    authenticationPrompt: 'Confirm to turn on biometric sign-in',
  });
  await SecureStore.setItemAsync(ENABLED_KEY, '1');
  await SecureStore.deleteItemAsync(DECLINED_KEY);
  return true;
}

export async function disableBiometric() {
  await Promise.all([
    SecureStore.deleteItemAsync(CREDENTIALS_KEY).catch(() => {}),
    SecureStore.deleteItemAsync(ENABLED_KEY).catch(() => {}),
  ]);
}

/**
 * Prompts for the fingerprint and signs in. Returns true on success, false if the person cancelled.
 * Throws an Error with a user-readable message when the stored password no longer works or the sign-in fails.
 */
export async function signInWithBiometric() {
  let raw;
  try {
    raw = await SecureStore.getItemAsync(CREDENTIALS_KEY, {
      requireAuthentication: true,
      authenticationPrompt: 'Sign in to theKapita',
    });
  } catch {
    return false; // cancelled or failed the sensor check
  }
  if (!raw) {
    await disableBiometric();
    throw new Error('Biometric sign-in needs to be set up again. Sign in with your password.');
  }
  const { identifier, password } = JSON.parse(raw);
  try {
    await login(identifier, password);
    return true;
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 400 || err.status === 422)) {
      await disableBiometric();
      throw new Error('Your password has changed. Sign in with your password to turn biometric sign-in back on.');
    }
    throw new Error('Could not reach theKapita. Check your connection and try again.');
  }
}

// ---- confirming payments ------------------------------------------------------------------------------
// A separate, optional setting: ask for the fingerprint / Face ID / device passcode before money leaves the wallet
// (transfers and withdrawals). It protects against someone using an unlocked phone; it does not store anything.
const PAYMENT_AUTH_KEY = 'kapita.bio.payments';

export async function isPaymentAuthEnabled() {
  try {
    return (await SecureStore.getItemAsync(PAYMENT_AUTH_KEY)) === '1';
  } catch {
    return false;
  }
}

export async function setPaymentAuthEnabled(on) {
  if (on) await SecureStore.setItemAsync(PAYMENT_AUTH_KEY, '1');
  else await SecureStore.deleteItemAsync(PAYMENT_AUTH_KEY);
}

/** True when the payment may go ahead: the setting is off, or the person passed the check. */
export async function confirmPayment(reason = 'Confirm payment') {
  if (!(await isPaymentAuthEnabled())) return true;
  const { available } = await getBiometricInfo();
  if (!available) return true; // sensors removed since it was turned on: do not lock someone out of their own money
  const result = await LocalAuthentication.authenticateAsync({ promptMessage: reason, cancelLabel: 'Cancel' });
  return result.success;
}
