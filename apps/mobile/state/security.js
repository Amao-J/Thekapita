/**
 * Payment PIN + biometric confirmation (mobile). Mirrors apps/web/src/state/security.js.
 *
 *   await withPin((headers) => authorizedRequest(path, { method: 'POST', headers: { 'Idempotency-Key': key, ...headers }, body }))
 *
 * Runs the call; on 403 `pin_required` it asks the person to confirm (fingerprint / Face ID first when this phone is
 * enrolled, otherwise the PIN pad), trades that for a 2-minute single-use token and retries with the SAME
 * Idempotency-Key, so the payment still can only happen once.
 *
 * Biometrics: enrolling creates a random secret on the server side's request path (we keep it here in
 * expo-secure-store with `requireAuthentication: true`, so the OS only releases it after a fingerprint / face match).
 * The server stores only a hash of it, can revoke it, and revokes it when the PIN is reset.
 */
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { ApiError } from '../api/client.js';
import { authorizedRequest } from './session.js';
import { getBiometricInfo } from './biometric.js';
import { requestPrompt } from './pinPrompt.js';

export const PIN_CANCELLED = 'pin_cancelled';
const DEVICE_KEY = 'kapita.pay.device'; // {device_id, secret}, readable only after a biometric match
const DEVICE_FLAG = 'kapita.pay.device.on'; // plain flag so we know whether to offer the sensor without prompting

export const getSecurityStatus = () => authorizedRequest(ENDPOINTS.security.status);
export const setPin = (pin, password) => authorizedRequest(ENDPOINTS.security.pin, { method: 'POST', body: { pin, password } });
export const changePin = (current_pin, new_pin) => authorizedRequest(ENDPOINTS.security.pinChange, { method: 'POST', body: { current_pin, new_pin } });
export async function resetPin(password, new_pin) {
  const status = await authorizedRequest(ENDPOINTS.security.pinReset, { method: 'POST', body: { password, new_pin } });
  await clearDevice(); // the server revoked every fingerprint device on reset
  return status;
}

async function clearDevice() {
  await Promise.all([SecureStore.deleteItemAsync(DEVICE_KEY).catch(() => {}), SecureStore.deleteItemAsync(DEVICE_FLAG).catch(() => {})]);
}

export async function isBiometricConfirmOn() {
  try { return (await SecureStore.getItemAsync(DEVICE_FLAG)) === '1'; } catch { return false; }
}

/** Turn on fingerprint / Face ID confirmation for this phone. Needs the PIN. Returns false if the sensor check failed. */
export async function enableBiometricConfirm(pin, deviceName = 'This phone') {
  const info = await getBiometricInfo();
  if (!info.available) throw new ApiError(0, 'Set up a fingerprint or Face ID in your phone settings first.');
  const check = await LocalAuthentication.authenticateAsync({ promptMessage: 'Confirm to turn on biometric payments', disableDeviceFallback: true });
  if (!check.success) return false;
  const { device_id, device_secret } = await authorizedRequest(ENDPOINTS.security.biometricEnable, { method: 'POST', body: { pin, device_name: deviceName } });
  await SecureStore.setItemAsync(DEVICE_KEY, JSON.stringify({ device_id, secret: device_secret }), {
    requireAuthentication: true,
    authenticationPrompt: 'Confirm to turn on biometric payments',
  });
  await SecureStore.setItemAsync(DEVICE_FLAG, '1');
  return true;
}

export async function disableBiometricConfirm() {
  let id = null;
  try { id = JSON.parse((await SecureStore.getItemAsync(DEVICE_KEY, { requireAuthentication: false })) || 'null')?.device_id; } catch { /* needs a sensor match to read: revoke by clearing locally */ }
  if (id) await authorizedRequest(ENDPOINTS.security.biometricDisable, { method: 'POST', body: { device_id: id } }).catch(() => {});
  await clearDevice();
}

async function tokenFromSensor(label) {
  let raw;
  try {
    raw = await SecureStore.getItemAsync(DEVICE_KEY, { requireAuthentication: true, authenticationPrompt: `Confirm payment with ${label.toLowerCase()}` });
  } catch {
    return null; // cancelled / failed the sensor: fall back to the PIN pad
  }
  if (!raw) { await clearDevice(); return null; }
  const { device_id, secret } = JSON.parse(raw);
  try {
    const r = await authorizedRequest(ENDPOINTS.security.confirm, { method: 'POST', body: { device_id, device_secret: secret } });
    return r.confirmation_token;
  } catch (err) {
    if (err instanceof ApiError && err.code === 'biometric_invalid') await clearDevice(); // revoked elsewhere
    if (err instanceof ApiError && err.code === 'pin_locked') throw err;
    return null;
  }
}

async function confirmWithPin(pin) {
  const r = await authorizedRequest(ENDPOINTS.security.confirm, { method: 'POST', body: { pin } });
  return r.confirmation_token;
}

/** Resolves a confirmation token, or null if the person backed out. */
export async function askForConfirmation() {
  if (await isBiometricConfirmOn()) {
    const info = await getBiometricInfo();
    if (info.available) {
      try {
        const token = await tokenFromSensor(info.label);
        if (token) return token;
      } catch (err) {
        if (err instanceof ApiError) throw err; // locked: say so rather than showing a pad that can't work
      }
    }
  }
  return requestPrompt({ kind: 'confirm', verify: confirmWithPin });
}

export async function withPin(call) {
  try {
    return await call({});
  } catch (err) {
    if (!(err instanceof ApiError) || err.status !== 403) throw err;
    if (err.code === 'pin_not_set') {
      const made = await requestPrompt({ kind: 'setup', reason: 'Create a payment PIN to continue. You will use it to confirm every payment.' });
      if (!made) throw new ApiError(0, 'A payment PIN is required to continue.', PIN_CANCELLED);
    } else if (err.code !== 'pin_required' && err.code !== 'confirmation_invalid') {
      throw err;
    }
    const token = await askForConfirmation();
    if (!token) throw new ApiError(0, 'Payment cancelled.', PIN_CANCELLED);
    return call({ 'X-Confirmation-Token': token });
  }
}

export const openPinSetup = () => requestPrompt({ kind: 'setup' });
export const openPinChange = () => requestPrompt({ kind: 'change' });
export const openPinReset = () => requestPrompt({ kind: 'reset' });
