import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { IDLE_LIMIT_MS, clearActivity, isIdle, markActive } from '../idle.js';

describe('idle timeout', () => {
  beforeEach(() => {
    const store = {};
    vi.stubGlobal('localStorage', {
      getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; },
    });
    vi.useFakeTimers();
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('expires after ten minutes without activity', () => {
    markActive();
    vi.advanceTimersByTime(IDLE_LIMIT_MS - 1);
    expect(isIdle()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(isIdle()).toBe(true);
  });

  it('is not idle when nothing has been recorded', () => {
    clearActivity();
    expect(isIdle()).toBe(false);
  });
});
