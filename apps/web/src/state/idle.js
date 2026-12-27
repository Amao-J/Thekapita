/** Inactivity tracking for the automatic sign-out. The timestamp is shared by every tab through localStorage,
 * so working in one tab keeps the others signed in, and it survives closing the browser. */
export const IDLE_LIMIT_MS = 10 * 60 * 1000;
const KEY = 'kapita.lastActive';
const CHECK_EVERY_MS = 15000;
const WRITE_EVERY_MS = 5000;

const lastActive = () => Number(localStorage.getItem(KEY)) || 0;
export const markActive = () => localStorage.setItem(KEY, String(Date.now()));
export const clearActivity = () => localStorage.removeItem(KEY);
export const isIdle = () => lastActive() > 0 && Date.now() - lastActive() >= IDLE_LIMIT_MS;

/** `check` signs out if the limit has passed and returns true if the session is gone. */
export function startIdleWatch(check) {
  const onActivity = () => {
    // Check BEFORE recording: the first tap after a laptop wakes up must not revive an expired session.
    if (!check() && Date.now() - lastActive() >= WRITE_EVERY_MS) markActive();
  };
  ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'].forEach((type) =>
    window.addEventListener(type, onActivity, { capture: true, passive: true }));
  document.addEventListener('visibilitychange', check);
  window.addEventListener('pageshow', check);
  setInterval(check, CHECK_EVERY_MS);
}
