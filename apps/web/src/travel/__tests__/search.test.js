import { describe, expect, it } from 'vitest';
import { arrange, sampleResults, validate } from '../search.js';

const q = { from: 'Lagos', to: 'Abuja', depart: '2027-02-01', trip: 'oneway', adults: 1, children: 0, infants: 0 };

describe('travel search', () => {
  it('validates the search', () => {
    expect(validate(q, '2027-01-02')).toBe('');
    expect(validate({ ...q, to: 'lagos' }, '2027-01-02')).toMatch(/different/);
    expect(validate({ ...q, trip: 'return', back: '2027-01-30' }, '2027-01-02')).toMatch(/return/);
    expect(validate({ ...q, infants: 2 }, '2027-01-02')).toMatch(/infant/);
  });
  it('sorts and filters results', () => {
    expect(arrange(sampleResults('bus'))[0].id).toBe('sample-B');
    expect(arrange(sampleResults('bus'), { sort: 'duration', directOnly: true }).map((r) => r.id)).toEqual(['sample-A', 'sample-C']);
  });
});
