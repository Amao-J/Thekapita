export function getReadNotificationIds(storageKey) {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) || '[]');
    return new Set(Array.isArray(stored) ? stored.filter((id) => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

export function saveReadNotificationIds(storageKey, ids) {
  localStorage.setItem(storageKey, JSON.stringify([...ids]));
}
