import { useState } from 'react';
import { Image, View } from 'react-native';
import { Text } from '../Text.jsx';
import { Btn, Card, ErrorBox, Field, Loading, Pills, errorMessage, naira, useLoad, useStyles } from '../ui.jsx';
import { spacing } from '../../theme/tokens.js';
import { CATEGORIES, Heading, Muted, Small, Toggle, call, confirmDelete, fail, pickAndUpload, vendorApi } from './shared.jsx';

const DAYS = [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const text = (v) => (v ? String(v) : '');

function readDays(saved = {}) {
  return Object.fromEntries(DAYS.map(([key]) => {
    const [a = ['09:00', '21:00'], b = ['', '']] = saved[key] || [];
    return [key, { on: !!saved[key]?.length, from1: a[0], to1: a[1], from2: b[0], to2: b[1] }];
  }));
}

export default function Store({ store, onStore }) {
  const { colors } = useStyles();
  const [f, setF] = useState(() => ({
    name: store.name, category: store.category, address: store.address, phone: store.phone, hours: store.hours || '',
    min_order: text(store.min_order), free_delivery_over: text(store.free_delivery_over),
    delivery_fee: String(store.delivery_fee ?? ''), eta_min: text(store.eta_min), eta_max: text(store.eta_max),
    accepts_preorders: !!store.accepts_preorders,
  }));
  const [days, setDays] = useState(() => readDays(store.opening_hours));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const set = (k) => (v) => setF((s) => ({ ...s, [k]: v }));
  const setDay = (key, patch) => setDays((d) => ({ ...d, [key]: { ...d[key], ...patch } }));

  async function save() {
    setError(''); setMessage('');
    const opening = {};
    for (const [key, label] of DAYS) {
      const d = days[key];
      if (!d.on) continue;
      const pairs = [[d.from1, d.to1], [d.from2, d.to2]].filter(([a, b]) => a || b);
      if (!pairs.length || pairs.some(([a, b]) => !TIME.test(a) || !TIME.test(b))) {
        setError(`${label}: enter times like 09:00 and 21:00.`);
        return;
      }
      opening[key] = pairs;
    }
    setBusy(true);
    try {
      onStore(await call(vendorApi.store, 'PATCH', {
        name: f.name.trim(), category: f.category, address: f.address.trim(), phone: f.phone.trim(), hours: f.hours.trim(),
        opening_hours: opening, accepts_preorders: f.accepts_preorders,
        min_order: Number(f.min_order) || 0, free_delivery_over: Number(f.free_delivery_over) || 0,
        delivery_fee: Number(f.delivery_fee) || 0,
        ...(Number(f.eta_min) ? { eta_min: Number(f.eta_min) } : {}),
        ...(Number(f.eta_max) ? { eta_max: Number(f.eta_max) } : {}),
      }));
      setMessage('Store details saved.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function photo(remove) {
    try {
      const result = remove
        ? await call(vendorApi.storeImage, 'DELETE')
        : await pickAndUpload(vendorApi.storeImageUploadUrl, vendorApi.storeImage);
      if (result) onStore({ ...store, image_url: result.image_url });
    } catch (err) { fail(err); }
  }

  const num = { keyboardType: 'numeric' };
  return (
    <>
      <Card>
        <Heading>Store profile & settings</Heading>
        <Field label="Business / restaurant name" value={f.name} onChangeText={set('name')} />
        <Pills options={CATEGORIES} value={f.category} onChange={set('category')} />
        <Field label="Kitchen / store address" value={f.address} onChangeText={set('address')} />
        <Muted>{store.latitude != null ? 'Your store is pinned on the map.' : 'Not pinned on the map yet. Pin it from the vendor dashboard on thekapita.com.'}</Muted>
        <Field label="WhatsApp / support phone" value={f.phone} onChangeText={set('phone')} keyboardType="phone-pad" />
        <Field label="Operating hours" value={f.hours} onChangeText={set('hours')} />
        <Heading>Opening hours by day</Heading>
        <Muted>Lagos time, 24-hour clock. Leave every day off to follow the Accepting Orders switch only.</Muted>
        {DAYS.map(([key, label]) => (
          <View key={key} style={{ gap: 6 }}>
            <Toggle showLabel label={label} value={days[key].on} onChange={(on) => setDay(key, { on })} />
            {days[key].on ? [['from1', 'to1'], ['from2', 'to2']].map(([from, to], i) => (
              <View key={from} style={{ flexDirection: 'row', gap: spacing.sm }}>
                <Field style={{ flex: 1 }} placeholder={i ? 'Second opening' : '09:00'} accessibilityLabel={`${label} opens`} value={days[key][from]} onChangeText={(v) => setDay(key, { [from]: v })} maxLength={5} />
                <Field style={{ flex: 1 }} placeholder={i ? 'Second closing' : '21:00'} accessibilityLabel={`${label} closes`} value={days[key][to]} onChangeText={(v) => setDay(key, { [to]: v })} maxLength={5} />
              </View>
            )) : null}
          </View>
        ))}
        <Toggle showLabel label="Let customers pre-order while I am closed" value={f.accepts_preorders} onChange={set('accepts_preorders')} />
        <Field label="Minimum order (₦)" value={f.min_order} onChangeText={set('min_order')} {...num} />
        <Field label="Free delivery over (₦)" value={f.free_delivery_over} onChangeText={set('free_delivery_over')} {...num} />
        <Field label="Delivery fee (₦)" value={f.delivery_fee} onChangeText={set('delivery_fee')} {...num} />
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          <Field style={{ flex: 1 }} label="Delivery from (min)" value={f.eta_min} onChangeText={set('eta_min')} {...num} />
          <Field style={{ flex: 1 }} label="Delivery to (min)" value={f.eta_max} onChangeText={set('eta_max')} {...num} />
        </View>
        {store.image_url ? <Image source={{ uri: store.image_url }} style={{ width: '100%', height: 140, borderRadius: 12 }} /> : null}
        <Small title={store.image_url ? 'Change store photo' : 'Add store photo'} onPress={() => photo(false)} />
        {store.image_url ? <Small title="Remove photo" variant="danger" onPress={() => photo(true)} /> : null}
        <ErrorBox message={error} />
        {message ? <Text style={{ color: colors.emeraldDark, fontWeight: '700' }}>{message}</Text> : null}
        <Btn title="Save store details" onPress={save} busy={busy} />
      </Card>
      <Promos />
    </>
  );
}

function Promos() {
  const { colors } = useStyles();
  const promos = useLoad(() => call(vendorApi.promos), []);
  const [p, setP] = useState({ code: '', kind: 'percent', value: '', min: '', max: '' });
  const set = (k) => (v) => setP((s) => ({ ...s, [k]: v }));
  const run = async (task) => { try { await task(); promos.reload(); } catch (err) { fail(err); } };

  const add = () => run(async () => {
    await call(vendorApi.promos, 'POST', {
      code: p.code.trim(), kind: p.kind, value: Number(p.value), min_order: Number(p.min) || 0, max_uses: Number(p.max) || null,
    });
    setP({ code: '', kind: p.kind, value: '', min: '', max: '' });
  });

  return (
    <Card>
      <Heading>Promo codes</Heading>
      <Muted>Customers type the code at checkout. You carry the discount; delivery is not discounted.</Muted>
      <Field placeholder="CODE e.g. WELCOME10" accessibilityLabel="Promo code" value={p.code} onChangeText={set('code')} maxLength={30} autoCapitalize="characters" />
      <Pills options={[{ value: 'percent', label: '% off' }, { value: 'fixed', label: '₦ off' }]} value={p.kind} onChange={set('kind')} />
      <Field placeholder="Value" accessibilityLabel="Value" value={p.value} onChangeText={set('value')} keyboardType="numeric" />
      <Field placeholder="Minimum order (optional)" accessibilityLabel="Minimum order" value={p.min} onChangeText={set('min')} keyboardType="numeric" />
      <Field placeholder="Max uses (optional)" accessibilityLabel="Max uses" value={p.max} onChangeText={set('max')} keyboardType="numeric" />
      <Btn title="Add code" onPress={add} disabled={p.code.trim().length < 3 || !(Number(p.value) > 0)} />
      {promos.loading && !promos.data ? <Loading /> : null}
      <ErrorBox message={promos.error} onRetry={promos.reload} />
      {promos.data?.map((x) => (
        <View key={x.id} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: colors.ink, fontWeight: '800' }}>{x.code}</Text>
            <Muted>{x.kind === 'percent' ? `${x.value}% off` : `${naira(x.value)} off`}{x.min_order ? ` over ${naira(x.min_order)}` : ''} • used {x.uses}{x.max_uses ? `/${x.max_uses}` : ''}</Muted>
          </View>
          <Toggle label={`Code ${x.code} active`} value={x.is_active} onChange={(on) => run(() => call(vendorApi.promo(x.id), 'PATCH', { is_active: on }))} />
          <Small title="Delete" variant="danger" onPress={() => confirmDelete(`Delete code ${x.code}?`, () => run(() => call(vendorApi.promo(x.id), 'DELETE')))} />
        </View>
      ))}
    </Card>
  );
}
