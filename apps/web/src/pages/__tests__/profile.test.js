import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ logout: vi.fn() }));
vi.mock('../../state/session.js', () => ({
  getCurrentUser: vi.fn(),
  hydrateProfile: vi.fn(),
  isAuthenticated: () => true,
  logout: mocks.logout,
  updateProfile: vi.fn(),
}));
vi.mock('../../state/ledger.js', () => ({
  getBalanceDisplay: vi.fn(),
  refreshBalance: vi.fn(),
}));

describe('profile page sign out', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
    mocks.logout.mockReset();
  });

  it('clears the session and redirects to sign in', async () => {
    vi.stubGlobal('window', { location: { href: '' } });
    vi.stubGlobal('document', { addEventListener: vi.fn() });

    await import('../profile.js');
    window.signOut();

    expect(mocks.logout).toHaveBeenCalledOnce();
    expect(window.location.href).toBe('auth.html');
  });

  it('exposes every handler the wallet buttons and dialogs in profile.html call', async () => {
    vi.stubGlobal('window', { location: { href: '' } });
    vi.stubGlobal('document', { addEventListener: vi.fn() });

    await import('../profile.js');

    // These were missing once, which left Top up and Withdraw doing nothing.
    for (const name of ['openTopupModal', 'closeTopupModal', 'submitTopup', 'openWithdrawModal', 'closeWithdrawModal', 'toggleBalanceVisibility']) {
      expect(typeof window[name], name).toBe('function');
    }
  });
});
