import { $, errorMessage, h, money } from '../ui/dom.js';
import { authorizedRequest, isAuthenticated } from '../state/session.js';
import { CITIES, arrange, sampleResults, validate } from '../travel/search.js';

let mode = 'flight';
let results = [];
let query = null;

const form = $('travelForm');
const out = $('travelResults');
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' });
const field = (name) => form.elements[name];

function setMode(next) {
  mode = next;
  results = [];
  out.replaceChildren();
  document.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === mode)));
  $('cities').replaceChildren(...CITIES[mode].map((c) => h('option', { value: c })));
  field('from').value = '';
  field('to').value = '';
  $('cabinField').hidden = mode !== 'flight';
}

function read() {
  const value = (n) => field(n).value.trim();
  return {
    mode, from: value('from'), to: value('to'), trip: value('trip'), depart: value('depart'), back: value('back'),
    adults: Number(value('adults')), children: Number(value('children')), infants: Number(value('infants')), cabin: value('cabin'),
  };
}

const notice = (...children) => h('div', { class: 'tv-notice', role: 'status' }, ...children);

async function search(event) {
  event.preventDefault();
  query = read();
  const problem = validate(query, today);
  if (problem) { out.replaceChildren(notice(problem)); return; }
  out.replaceChildren(notice('Searching…'));
  const asked = query;
  try {
    const found = await authorizedRequest(`/travel/search?${new URLSearchParams(asked)}`);
    if (asked !== query || asked.mode !== mode) return; // a newer search or tab replaced this one
    results = found;
    render();
  } catch (err) {
    if (asked !== query || asked.mode !== mode) return;
    const message = err?.status === 404 ? 'Live fares are not connected yet.'
      : !isAuthenticated() ? 'Sign in to search live fares.' : errorMessage(err);
    out.replaceChildren(notice(h('p', {}, message),
      h('button', { type: 'button', class: 'tv-ghost', onclick: () => { results = sampleResults(asked.mode); render(); } }, 'Preview with sample fares')));
  }
}

function render() {
  const sort = h('select', { 'aria-label': 'Sort by' },
    h('option', { value: 'price' }, 'Cheapest'), h('option', { value: 'duration' }, 'Fastest'), h('option', { value: 'depart' }, 'Earliest'));
  const direct = h('input', { type: 'checkbox' });
  const list = h('div', {});
  const paint = () => {
    const rows = arrange(results, { sort: sort.value, directOnly: direct.checked });
    list.replaceChildren(...(rows.length ? rows.map(card) : [notice('No trips match. Try another date or remove the filter.')]));
  };
  sort.addEventListener('change', paint);
  direct.addEventListener('change', paint);
  out.replaceChildren(
    results.some((r) => r.sample) ? notice('SAMPLE FARES: for previewing the layout only. These trips do not exist and cannot be booked.') : '',
    h('h2', {}, `${query.from} → ${query.to}`),
    h('div', { class: 'tv-filters' }, sort, h('label', {}, direct, ' Direct only')),
    list);
  paint();
}

const card = (r) => h('article', { class: 'tv-card' },
  h('div', {}, h('strong', {}, r.operator), h('p', {}, `${r.depart} – ${r.arrive} · ${Math.floor(r.minutes / 60)}h ${r.minutes % 60}m · ${r.stops ? `${r.stops} stop` : 'Direct'}`)),
  h('div', { class: 'tv-price' }, h('strong', {}, money(r.price)), h('small', {}, 'per adult'),
    h('button', { type: 'button', class: 'tv-primary', onclick: () => passengers(r) }, 'Select')));

/* Step 2 of 3: traveller details, as printed on their ID. */
function passengers(trip) {
  const types = [['Adult', query.adults], ['Child', query.children], ['Infant', query.infants]]
    .flatMap(([type, n]) => Array.from({ length: n }, (_, i) => `${type} ${i + 1}`));
  const input = (label, attrs) => h('label', {}, label, h('input', { required: true, ...attrs }));
  const details = h('form', { class: 'tv-panel', onsubmit: (e) => { e.preventDefault(); review(trip, [...new FormData(e.target).getAll('name')]); } },
    h('h2', {}, 'Traveller details'),
    ...types.map((who) => input(`${who}: full name as on ID`, { name: 'name', autocomplete: 'off', minlength: 3 })),
    input('Contact email', { type: 'email', autocomplete: 'email' }),
    input('Contact phone', { type: 'tel', autocomplete: 'tel' }),
    h('button', { type: 'submit', class: 'tv-primary' }, 'Continue'),
    h('button', { type: 'button', class: 'tv-ghost', onclick: render }, 'Back to results'));
  out.replaceChildren(details);
}

/* Step 3: review. Payment stays off until the backend can hold a fare and issue a ticket. */
function review(trip, names) {
  out.replaceChildren(h('section', { class: 'tv-panel' },
    h('h2', {}, 'Review your trip'),
    h('p', {}, `${query.from} → ${query.to} · ${query.depart}${query.trip === 'return' ? ` · returning ${query.back}` : ''}`),
    h('p', {}, `${trip.operator} · ${trip.depart} – ${trip.arrive}${mode === 'flight' ? ` · ${query.cabin}` : ''}`),
    h('p', {}, names.join(', ')),
    h('p', {}, `Adult fare: ${money(trip.price)}. The final total is confirmed by the operator before payment.`),
    h('button', { type: 'button', class: 'tv-primary', disabled: true }, 'Payment not available yet'),
    h('button', { type: 'button', class: 'tv-ghost', onclick: () => passengers(trip) }, 'Back')));
}

document.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
field('trip').forEach((radio) => radio.addEventListener('change', () => { $('backField').hidden = field('trip').value !== 'return'; }));
field('depart').min = today;
field('depart').addEventListener('change', () => { field('back').min = field('depart').value; });
$('swapBtn').addEventListener('click', () => { [field('from').value, field('to').value] = [field('to').value, field('from').value]; });
form.addEventListener('submit', search);
setMode('flight');
