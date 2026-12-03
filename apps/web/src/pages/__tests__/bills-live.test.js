import { describe, expect, it, vi } from 'vitest';

vi.mock('../../state/session.js', () => ({ authorizedRequest: vi.fn() }));

import {
  billKindForCategory, findFrequentBillPayments, findMostFrequentBillPayment,
} from '../billsLive.js';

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

  describe('findFrequentBillPayments', () => {
    it('ranks distinct successful bill accounts and ignores unsupported or unsuccessful rows', () => {
      const frequent = { status: 'successful', category: 'UTILITYBILLS', biller_name: 'Ikeja Electric', item_name: 'Prepaid', customer_id: 'meter-1' };
      const other = { status: 'successful', category: 'AIRTIME', biller_name: 'MTN', item_name: 'Airtime', customer_id: '08000000000' };
      expect(findFrequentBillPayments([
        frequent,
        other,
        { ...frequent, status: 'failed' },
        frequent,
        { status: 'successful', category: 'UNKNOWN', biller_name: 'Example', customer_id: 'id-1' },
      ])).toMatchObject([
        { payment: frequent, count: 2, kind: 'utilities' },
        { payment: other, count: 1, kind: 'airtime' },
      ]);
    });
  });

  describe('billKindForCategory', () => {
    it('maps saved account categories to bill form kinds', () => {
      expect(billKindForCategory('UTILITYBILLS')).toEqual({ kind: 'utilities', service: '' });
      expect(billKindForCategory('MOBILEDATA')).toEqual({ kind: 'airtime', service: 'data' });
      expect(billKindForCategory('INTERNETBILLS')).toEqual({ kind: 'internet', service: '' });
      expect(billKindForCategory('UNKNOWN')).toBeNull();
    });
  });

  it('recognizes internet bill categories', () => {
    const payment = { status: 'successful', category: 'INTERNETBILLS', biller_name: 'FiberCo', item_name: 'Monthly Plan', customer_id: 'account-1' };
    expect(findMostFrequentBillPayment([payment])).toMatchObject({ kind: 'internet', payment });
  });
});
