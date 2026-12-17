import { useMemo, useRef, useState } from 'react';
import { Alert, Pressable, View } from 'react-native';
import { Text } from './Text.jsx';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { ApiError, newIdempotencyKey } from '../api/client.js';
import { authorizedRequest } from '../state/session.js';
import { withPin, PIN_CANCELLED } from '../state/security.js';
import { refreshBalanceQuietly } from '../state/ledger.js';
import { Badge, Btn, Card, Empty, ErrorBox, Field, Loading, Sheet, errorMessage, naira, useLoad, useStyles } from './ui.jsx';
import { spacing } from '../theme/tokens.js';

/**
 * Order from restaurants that are on theKapita (same API as apps/web/src/pages/food.js). The total is held in escrow
 * and only released to the restaurant when you confirm delivery. Placing an order moves wallet money, so it goes
 * through withPin: the payment PIN pad (or fingerprint) opens before the order is sent. One Idempotency-Key is kept
 * per exact cart + address, so a retry after a dropped connection or after the PIN step can never order twice.
 */
export default function FoodOrder({ visible, onClose }) {
  const { colors } = useStyles();
  const [slug, setSlug] = useState(null);
  const [tab, setTab] = useState('order'); // order | mine
  return (
    <Sheet visible={visible} title={slug ? 'Menu' : tab === 'mine' ? 'My orders' : 'Order food'} onClose={() => { setSlug(null); onClose(); }}>
      {!slug ? (
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          <Pressable onPress={() => setTab('order')}><Text style={{ color: tab === 'order' ? colors.ink : colors.muted, fontWeight: '700' }}>Restaurants</Text></Pressable>
          <Pressable onPress={() => setTab('mine')}><Text style={{ color: tab === 'mine' ? colors.ink : colors.muted, fontWeight: '700' }}>My orders</Text></Pressable>
        </View>
      ) : null}
      {slug ? <Menu slug={slug} onBack={() => setSlug(null)} onPlaced={() => { setSlug(null); setTab('mine'); }} />
        : tab === 'mine' ? <Orders /> : <Restaurants onPick={setSlug} />}
    </Sheet>
  );
}

function Restaurants({ onPick }) {
  const { colors } = useStyles();
  const list = useLoad(() => authorizedRequest(`${ENDPOINTS.food.restaurants}?source=food`), []);
  if (list.loading && !list.data) return <Loading />;
  const rows = Array.isArray(list.data) ? list.data : [];
  return (
    <>
      <ErrorBox message={list.error} onRetry={list.reload} />
      {!list.loading && !list.error && !rows.length ? <Empty icon="🍲" title="No restaurants yet" hint="Vendors that join theKapita will appear here." /> : null}
      {rows.map((r) => (
        <Card key={r.slug} onPress={r.is_open === false ? undefined : () => onPick(r.slug)}>
          <Text style={{ color: colors.ink, fontWeight: '700' }}>{r.name}</Text>
          <Text style={{ color: colors.muted, fontSize: 13 }}>
            {r.category_label} · {r.eta_min}-{r.eta_max} min · {naira(r.delivery_fee)} delivery{r.is_open === false ? ' · Closed' : ''}
          </Text>
        </Card>
      ))}
    </>
  );
}

function Menu({ slug, onBack, onPlaced }) {
  const { colors } = useStyles();
  const detail = useLoad(() => authorizedRequest(ENDPOINTS.food.restaurant(slug)), [slug]);
  const [qty, setQty] = useState({});
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const orderKey = useRef(null);

  const menu = detail.data?.menu || [];
  const lines = useMemo(() => menu.filter((m) => qty[m.id] > 0).map((m) => ({ id: m.id, qty: qty[m.id], price: m.price })), [menu, qty]);
  const subtotal = lines.reduce((sum, l) => sum + l.price * l.qty, 0);
  const fee = lines.length ? Number(detail.data?.delivery_fee || 0) : 0;
  const bump = (id, d) => setQty((q) => ({ ...q, [id]: Math.max(0, Math.min(20, (q[id] || 0) + d)) }));

  async function place() {
    if (!lines.length) { setError('Add at least one dish.'); return; }
    if (!address.trim()) { setError('Enter a delivery address so the restaurant can reach you.'); return; }
    setError('');
    setBusy(true);
    const body = { restaurant: slug, items: lines.map((l) => ({ id: l.id, qty: l.qty })), address: address.trim() };
    const fingerprint = JSON.stringify(body);
    if (!orderKey.current || orderKey.current.fingerprint !== fingerprint) orderKey.current = { fingerprint, key: newIdempotencyKey() };
    try {
      const { order } = await withPin((pinHeaders) => authorizedRequest(ENDPOINTS.food.orders, {
        method: 'POST',
        headers: { 'Idempotency-Key': orderKey.current.key, ...pinHeaders },
        body,
      }));
      orderKey.current = null;
      refreshBalanceQuietly();
      Alert.alert('Order placed', `${order.reference}: ${naira(order.total)} is held until you confirm delivery.`);
      onPlaced();
    } catch (err) {
      if (err instanceof ApiError && err.status !== 0 && err.status !== 408) orderKey.current = null; // a real answer: next try is a fresh order
      if (!(err instanceof ApiError && err.code === PIN_CANCELLED)) setError(errorMessage(err, 'Could not place the order.'));
    } finally {
      setBusy(false);
    }
  }

  if (detail.loading && !detail.data) return <Loading />;
  return (
    <>
      <Pressable onPress={onBack}><Text style={{ color: colors.muted }}>‹ All restaurants</Text></Pressable>
      <ErrorBox message={detail.error} onRetry={detail.reload} />
      <Text style={{ color: colors.ink, fontWeight: '800', fontSize: 17 }}>{detail.data?.name}</Text>
      {menu.map((m) => (
        <Card key={m.id}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: colors.ink, fontWeight: '600' }}>{m.name}</Text>
              {m.description ? <Text style={{ color: colors.muted, fontSize: 12 }} numberOfLines={2}>{m.description}</Text> : null}
              <Text style={{ color: colors.ink, marginTop: 2 }}>{naira(m.price)}</Text>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              <Pressable onPress={() => bump(m.id, -1)} accessibilityLabel={`Remove one ${m.name}`} hitSlop={8}><Text style={{ color: colors.ink, fontSize: 24 }}>−</Text></Pressable>
              <Text style={{ color: colors.ink, minWidth: 18, textAlign: 'center' }}>{qty[m.id] || 0}</Text>
              <Pressable onPress={() => bump(m.id, 1)} accessibilityLabel={`Add one ${m.name}`} hitSlop={8}><Text style={{ color: colors.ink, fontSize: 24 }}>+</Text></Pressable>
            </View>
          </View>
        </Card>
      ))}
      <Field label="Delivery address" value={address} onChangeText={setAddress} placeholder="Street, area, landmark" />
      {error ? <Text style={{ color: colors.danger, fontSize: 13 }}>{error}</Text> : null}
      <Btn title={lines.length ? `Pay ${naira(subtotal + fee)} from wallet` : 'Choose your dishes'} busy={busy} disabled={!lines.length} onPress={place} />
      {lines.length ? <Text style={{ color: colors.muted, fontSize: 12 }}>Dishes {naira(subtotal)} + delivery {naira(fee)}. You will confirm your PIN next.</Text> : null}
    </>
  );
}

function Orders() {
  const { colors } = useStyles();
  const list = useLoad(() => authorizedRequest(ENDPOINTS.food.orders), []);
  const [busy, setBusy] = useState('');

  async function act(order, kind) {
    setBusy(order.reference);
    try {
      await authorizedRequest((kind === 'confirm' ? ENDPOINTS.food.confirmOrder : ENDPOINTS.food.cancelOrder)(order.reference), { method: 'POST' });
      refreshBalanceQuietly();
      list.reload();
    } catch (err) {
      Alert.alert('Could not update the order', errorMessage(err));
    } finally {
      setBusy('');
    }
  }

  if (list.loading && !list.data) return <Loading />;
  const rows = Array.isArray(list.data) ? list.data : [];
  return (
    <>
      <ErrorBox message={list.error} onRetry={list.reload} />
      {!list.loading && !rows.length ? <Empty icon="🧾" title="No orders yet" hint="Orders you place show up here." /> : null}
      {rows.map((o) => (
        <Card key={o.reference}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm }}>
            <Text style={{ color: colors.ink, fontWeight: '700', flex: 1 }}>{o.restaurant}</Text>
            <Badge text={o.status_label} tone={o.status === 'completed' ? 'good' : o.status === 'cancelled' ? 'bad' : 'warn'} />
          </View>
          <Text style={{ color: colors.muted, fontSize: 13 }}>{o.items.map((i) => `${i.qty}× ${i.name}`).join(', ')}</Text>
          <Text style={{ color: colors.ink }}>{naira(o.total)} · {o.reference}</Text>
          {o.status === 'handed_over' || o.status === 'dispatch' ? <Btn title="I received my order" busy={busy === o.reference} onPress={() => act(o, 'confirm')} /> : null}
          {o.status === 'incoming' ? <Btn title="Cancel order" variant="ghost" busy={busy === o.reference} onPress={() => act(o, 'cancel')} /> : null}
        </Card>
      ))}
    </>
  );
}
