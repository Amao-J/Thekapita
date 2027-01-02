/** Travel search rules. Fares come from the backend (GET /travel/search), which holds the supplier keys. */
export const CITIES = {
  flight: ['Lagos (LOS)', 'Abuja (ABV)', 'Port Harcourt (PHC)', 'Kano (KAN)', 'Enugu (ENU)', 'Uyo (QUO)', 'Benin (BNI)', 'Owerri (QOW)', 'Asaba (ABB)', 'Kaduna (KAD)', 'Accra (ACC)', 'London (LHR)', 'Dubai (DXB)'],
  train: ['Lagos', 'Abeokuta', 'Ibadan', 'Abuja', 'Kaduna', 'Warri', 'Itakpe'],
  bus: ['Lagos', 'Abuja', 'Benin City', 'Port Harcourt', 'Enugu', 'Onitsha', 'Owerri', 'Ibadan', 'Kano', 'Jos', 'Uyo'],
};

/** Returns an error message, or '' when the search can run. */
export function validate(q, today) {
  if (!q.from || !q.to) return 'Choose where you are leaving from and going to.';
  if (q.from.toLowerCase() === q.to.toLowerCase()) return 'Departure and destination must be different.';
  if (!q.depart || q.depart < today) return 'Choose a departure date from today.';
  if (q.trip === 'return' && (!q.back || q.back < q.depart)) return 'Choose a return date after departure.';
  if (!(q.adults >= 1) || q.adults + q.children > 9) return 'Book 1 to 9 travellers, with at least one adult.';
  if (q.infants > q.adults) return 'Each infant needs an adult.';
  return '';
}

export function arrange(results, { sort = 'price', directOnly = false } = {}) {
  const key = { price: (r) => r.price, duration: (r) => r.minutes, depart: (r) => r.depart }[sort];
  return results.filter((r) => !directOnly || !r.stops).sort((a, b) => (key(a) > key(b) ? 1 : key(a) < key(b) ? -1 : 0));
}

/** Layout preview only. Every operator is a placeholder so nothing can pass for a real fare. */
export function sampleResults(mode) {
  const base = { flight: 85000, train: 6000, bus: 18000 }[mode];
  return [['A', '07:00', '08:15', 75, 0, 1.15], ['B', '11:30', '14:45', 195, 1, 1], ['C', '16:20', '17:40', 80, 0, 1.3]]
    .map(([name, depart, arrive, minutes, stops, factor]) => ({
      id: `sample-${name}`, operator: `Sample operator ${name}`, depart, arrive, minutes, stops, price: Math.round(base * factor), sample: true,
    }));
}
