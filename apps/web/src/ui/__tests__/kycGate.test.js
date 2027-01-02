import { describe, expect, it } from 'vitest';
import { kycAction, safeNext } from '../kycGate.js';

const user = (kyc) => ({ kyc: { required: true, verified: false, blocked: false, ...kyc } });

describe('kycAction', () => {
  it('leaves verified users and users who do not need it alone', () => {
    expect(kycAction(user({ verified: true }), 'wallet.html')).toBe('none');
    expect(kycAction(user({ required: false }), 'wallet.html')).toBe('none');
    expect(kycAction({}, 'wallet.html')).toBe('none');
  });

  it('shows a banner while there is time, and lets it be dismissed', () => {
    expect(kycAction(user({}), '/wallet.html')).toBe('banner');
    expect(kycAction(user({}), '/wallet.html', true)).toBe('none');
  });

  it('sends blocked users to the page, and never dismisses that', () => {
    expect(kycAction(user({ blocked: true }), '/wallet.html', true)).toBe('redirect');
  });

  it('does nothing on the verification and sign-in pages (no redirect loop)', () => {
    expect(kycAction(user({ blocked: true }), '/kyc.html')).toBe('none');
    expect(kycAction(user({ blocked: true }), '/auth.html')).toBe('none');
  });
});

describe('safeNext', () => {
  it('only accepts pages of this site', () => {
    expect(safeNext('wallet.html')).toBe('wallet.html');
    expect(safeNext('food.html?restaurant=abc')).toBe('food.html?restaurant=abc');
    for (const bad of ['https://evil.example', '//evil.example', 'javascript:alert(1)', '../x.html', '', null]) {
      expect(safeNext(bad)).toBe('index.html');
    }
  });
});
