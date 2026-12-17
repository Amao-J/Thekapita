/**
 * Payment PIN client. `withPin(call)` is the one thing money-out screens need:
 *
 *   await withPin((headers) => authorizedRequest(path, { method: 'POST', headers: { 'Idempotency-Key': key, ...headers }, body }))
 *
 * It runs the call; if the server answers 403 `pin_required` it asks for the PIN, trades it for a short-lived
 * single-use confirmation token and retries once with the same Idempotency-Key, so the payment can still only
 * happen once. Users with no PIN yet are never interrupted (unless the server requires one: `pin_not_set`,
 * then they're sent to create one first). The PIN itself is never stored; only the 2-minute token is used.
 */
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { authorizedRequest } from './session.js';
import { ApiError } from '../api/client.js';

export const PIN_CANCELLED = 'pin_cancelled';

export function getSecurityStatus() {
  return authorizedRequest(ENDPOINTS.security.status);
}

export function setPin(pin, password) {
  return authorizedRequest(ENDPOINTS.security.pin, { method: 'POST', body: { pin, password } });
}

export function changePin(currentPin, newPin) {
  return authorizedRequest(ENDPOINTS.security.pinChange, { method: 'POST', body: { current_pin: currentPin, new_pin: newPin } });
}

export function resetPin(password, newPin) {
  return authorizedRequest(ENDPOINTS.security.pinReset, { method: 'POST', body: { password, new_pin: newPin } });
}

export async function confirmWithPin(pin) {
  const { confirmation_token: token } = await authorizedRequest(ENDPOINTS.security.confirm, { method: 'POST', body: { pin } });
  return token;
}

/** Runs `call(headers)`; see the file header. Rejects with ApiError(code 'pin_cancelled') if the user backs out. */
export async function withPin(call) {
  try {
    return await call({});
  } catch (err) {
    if (!(err instanceof ApiError) || err.status !== 403) throw err;
    if (err.code === 'pin_not_set') {
      const { openPinSetup } = await import('../ui/pinPad.js');
      if (!(await openPinSetup({ reason: 'Create a payment PIN to continue. You will use it to confirm every payment.' }))) {
        throw new ApiError(0, 'A payment PIN is required to continue.', PIN_CANCELLED);
      }
    } else if (err.code !== 'pin_required' && err.code !== 'confirmation_invalid') {
      throw err;
    }
    const { askForConfirmation } = await import('../ui/pinPad.js');
    const token = await askForConfirmation(confirmWithPin);
    if (!token) throw new ApiError(0, 'Payment cancelled.', PIN_CANCELLED);
    return call({ 'X-Confirmation-Token': token });
  }
}

export const isCancelled = (err) => err instanceof ApiError && err.code === PIN_CANCELLED;
