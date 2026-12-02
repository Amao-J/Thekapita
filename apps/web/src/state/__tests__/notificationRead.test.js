import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getReadNotificationIds, saveReadNotificationIds } from '../notificationRead.js';

const storage = new Map();

beforeEach(() => {
  storage.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('notification read state', () => {
  it('persists read IDs for the next page load', () => {
    saveReadNotificationIds('directory', new Set(['notif1']));

    expect(getReadNotificationIds('directory')).toEqual(new Set(['notif1']));
  });

  it('ignores malformed or invalid stored values', () => {
    storage.set('broken', '{"not":"an array"}');
    storage.set('invalid-json', '{');

    expect(getReadNotificationIds('broken')).toEqual(new Set());
    expect(getReadNotificationIds('invalid-json')).toEqual(new Set());
  });
});
