import { describe, expect, it, vi } from 'vitest';

vi.mock('../../state/session.js', () => ({ authorizedRequest: vi.fn() }));

import { findMostFrequentBillPayment } from '../billsLive.js';

describe('findMostFrequentBillPayment', () => {
  it('selects the most repeated successful bill and preserves its prefill details', () => {
    const history = [
      { status: 'successful', category: 'UTILITYBILLS', biller_name: 'Ikeja Electric', item_name: 'Prepaid', customer_id: 'meter-1' },
      { status: 'successful', category: 'MOBILEDATA', biller_name: 'MTN', item_name: '1.5 GB', customer_id: '08000000000' },
      { status: 'successful', category: 'UTILITYBILLS', biller_name: 'Ikeja Electric', item_name: 'Prepaid', customer_id: 'meter-1' },
    ];

    expect(findMostFrequentBillPayment(history)).toMatchObject({
      count: 2,
      kind: 'utilities',
      service: '',
      payment: history[0],
    });
  });

  it('ignores pending, failed, and unsupported transactions', () => {
    expect(findMostFrequentBillPayment([
      { status: 'failed', category: 'UTILITYBILLS', biller_name: 'Ikeja Electric', customer_id: 'meter-1' },
      { status: 'pending', category: 'UTILITYBILLS', biller_name: 'Ikeja Electric', customer_id: 'meter-1' },
      { status: 'successful', category: 'GOVERNMENT', biller_name: 'Tax agency', customer_id: 'ref-1' },
    ])).toBeNull();
  });

  it('suggests data service for a repeated mobile data payment', () => {
    const payment = { status: 'successful', category: 'MOBILEDATA', biller_name: 'MTN', item_name: '1.5 GB', customer_id: '08000000000' };
    expect(findMostFrequentBillPayment([payment])).toMatchObject({
      kind: 'airtime',
      service: 'data',
      payment,
    });
  });

  it('recognizes internet bill categories', () => {
    const payment = { status: 'successful', category: 'INTERNETBILLS', biller_name: 'FiberCo', item_name: 'Monthly Plan', customer_id: 'account-1' };
    expect(findMostFrequentBillPayment([payment])).toMatchObject({ kind: 'internet', payment });
  });
});
