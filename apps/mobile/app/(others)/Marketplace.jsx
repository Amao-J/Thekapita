import { useCallback, useEffect, useState } from 'react';
import { Alert, Image, Pressable, View } from 'react-native';
import { Text } from '../../components/Text.jsx';
import { newIdempotencyKey } from '../../api/client.js';
import { authorizedRequest, getCurrentUser } from '../../state/session.js';
import { withPin } from '../../state/security.js';
import { refreshBalanceQuietly } from '../../state/ledger.js';
import { addItem, cartTotal, clearCart, removeItem, setQty, useCart } from '../../state/marketCart.js';
import {
  Badge, Btn, Card, Empty, ErrorBox, Field, Loading, Pills, Screen, Sheet, Tabs, errorMessage, naira, request, useLoad, useStyles,
} from '../../components/ui.jsx';
import { spacing } from '../../theme/tokens.js';

/**
 * Marketplace, native. Same API as apps/web/src/pages/market.js: public catalogue, then wallet checkout where the
 * money is held in escrow until the buyer confirms delivery (or refunded on cancel before shipping).
 */
const PAGE = 30;

export default function MarketplaceScreen() {
  const cart = useCart();
  const [tab, setTab] = useState('shop');
  const count = cart.reduce((n, i) => n + i.qty, 0);
  return (
    <Screen title="Marketplace">
      <Tabs
        tabs={[{ value: 'shop', label: 'Shop' }, { value: 'cart', label: count ? `Cart (${count})` : 'Cart' }, { value: 'orders', label: 'Orders' }]}
        value={tab}
        onChange={setTab}
      />
      {tab === 'shop' ? <Shop onCart={() => setTab('cart')} /> : tab === 'cart' ? <Cart onOrdered={() => setTab('orders')} /> : <Orders />}
    </Screen>
  );
}

function Shop({ onCart }) {
  const { colors } = useStyles();
  const cats = useLoad(() => request('/marketplace/categories'), []);
  const [category, setCategory] = useState('all');
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [rows, setRows] = useState([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null);

  const load = useCallback(async (offset) => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
      if (category !== 'all') qs.set('category', category);
      if (term.trim()) qs.set('q', term.trim());
      const page = await request(`/marketplace/products?${qs}`);
      setRows((prev) => (offset ? [...prev, ...page] : page));
      setMore(page.length === PAGE);
    } catch (err) { setError(errorMessage(err)); }
    finally { setLoading(false); }
  }, [category, term]);

  useEffect(() => { load(0); }, [load]);

  const catOptions = [{ value: 'all', label: 'All' }, ...(cats.data || []).map((c) => ({ value: c.slug, label: c.name }))];

  return (
    <>
      <Field placeholder="Search products" value={q} onChangeText={setQ} returnKeyType="search" onSubmitEditing={() => setTerm(q)} />
      <Pills options={catOptions} value={category} onChange={setCategory} />
      <ErrorBox message={error} onRetry={() => load(0)} />
      {!loading && !error && rows.length === 0 ? <Empty icon="🛍️" title="Nothing found" hint="Try another category or search." /> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md }}>
        {rows.map((p) => (
          <Pressable key={p.id} onPress={() => setOpen(p)} accessibilityRole="button" accessibilityLabel={p.title}
            style={{ flexBasis: '47%', flexGrow: 1, backgroundColor: colors.card, borderRadius: 16, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' }}>
            {p.image_url ? <Image source={{ uri: p.image_url }} style={{ height: 130, backgroundColor: colors.surface }} resizeMode="cover" /> : <View style={{ height: 130, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' }}><Text style={{ fontSize: 34 }}>🛍️</Text></View>}
            <View style={{ padding: spacing.md, gap: 4 }}>
              <Text numberOfLines={2} style={{ color: colors.ink, fontWeight: '700', fontSize: 14 }}>{p.title}</Text>
              <Text style={{ color: colors.ink, fontWeight: '800', fontSize: 15 }}>{naira(p.price)}</Text>
              {p.compare_price ? <Text style={{ color: colors.muted, fontSize: 12, textDecorationLine: 'line-through' }}>{naira(p.compare_price)}</Text> : null}
              <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 12 }}>{p.seller_name}{p.is_verified ? ' ✓' : ''}</Text>
              {!p.in_stock ? <Badge text="Out of stock" tone="bad" /> : null}
            </View>
          </Pressable>
        ))}
      </View>
      {loading ? <Loading /> : null}
      {more && !loading ? <Btn title="Load more" variant="ghost" onPress={() => load(rows.length)} /> : null}
      <ProductSheet product={open} onClose={() => setOpen(null)} onAdded={onCart} />
    </>
  );
}

function ProductSheet({ product, onClose, onAdded }) {
  const { colors } = useStyles();
  const [detail, setDetail] = useState(null);
  const [chosen, setChosen] = useState({});
  const [qty, setQtyState] = useState(1);
  const [hero, setHero] = useState(null);

  useEffect(() => {
    setDetail(null); setChosen({}); setQtyState(1); setHero(null);
    if (!product) return undefined;
    let live = true;
    request(`/marketplace/products/${encodeURIComponent(product.id)}`).then((d) => live && setDetail(d)).catch(() => {});
    return () => { live = false; };
  }, [product]);

  if (!product) return null;
  const p = detail || product;
  const missing = (p.attributes || []).find((a) => !chosen[a.name]);
  const images = [p.image_url, ...(p.gallery || [])].filter(Boolean);

  function add() {
    addItem({ id: p.id, title: p.title, price: p.price, image: p.image_url, stock: p.stock, options: chosen }, qty);
    onClose();
    onAdded();
  }

  return (
    <Sheet visible onClose={onClose} title={p.title}
      footer={<Btn title={!p.in_stock ? 'Out of stock' : missing ? `Choose ${missing.name}` : `Add to cart · ${naira(p.price * qty)}`} onPress={add} disabled={!p.in_stock || Boolean(missing)} />}>
      {images.length ? <Image source={{ uri: hero || images[0] }} style={{ height: 240, borderRadius: 16, backgroundColor: colors.surface }} resizeMode="cover" /> : null}
      {images.length > 1 ? (
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          {images.slice(0, 5).map((u) => <Pressable key={u} onPress={() => setHero(u)}><Image source={{ uri: u }} style={{ width: 54, height: 54, borderRadius: 10, backgroundColor: colors.surface }} /></Pressable>)}
        </View>
      ) : null}
      <Text style={{ color: colors.ink, fontSize: 22, fontWeight: '800' }}>{naira(p.price)}</Text>
      <Text style={{ color: colors.muted, fontSize: 13 }}>Sold by {p.seller_name}{p.is_verified ? ' ✓ Verified' : ''} · {p.category_label}</Text>
      {p.short_description ? <Text style={{ color: colors.ink, lineHeight: 21 }}>{p.short_description}</Text> : null}
      {(p.attributes || []).map((a) => (
        <View key={a.name} style={{ gap: spacing.sm }}>
          <Text style={{ color: colors.ink, fontWeight: '700' }}>{a.name}</Text>
          <Pills options={a.values.map((v) => ({ value: v, label: v }))} value={chosen[a.name]} onChange={(v) => setChosen((c) => ({ ...c, [a.name]: v }))} />
        </View>
      ))}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.lg }}>
        <Text style={{ color: colors.ink, fontWeight: '700' }}>Quantity</Text>
        <Stepper qty={qty} onChange={(n) => setQtyState(Math.max(1, Math.min(p.stock || 50, 50, n)))} />
      </View>
      <Text style={{ color: colors.muted, fontSize: 12 }}>Paid from your wallet and held in escrow until you confirm delivery.</Text>
    </Sheet>
  );
}

function Stepper({ qty, onChange }) {
  const { colors } = useStyles();
  const b = { width: 36, height: 36, borderRadius: 18, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' };
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
      <Pressable accessibilityLabel="Decrease" style={b} onPress={() => onChange(qty - 1)}><Text style={{ color: colors.ink, fontSize: 18 }}>−</Text></Pressable>
      <Text style={{ color: colors.ink, fontWeight: '800', minWidth: 20, textAlign: 'center' }}>{qty}</Text>
      <Pressable accessibilityLabel="Increase" style={b} onPress={() => onChange(qty + 1)}><Text style={{ color: colors.ink, fontSize: 18 }}>+</Text></Pressable>
    </View>
  );
}

function Cart({ onOrdered }) {
  const { colors } = useStyles();
  const cart = useCart();
  const user = getCurrentUser() || {};
  const [form, setForm] = useState({ full_name: user.full_name || '', phone: user.phone || '', address: '', city: '', state: '', delivery_option: 'standard' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));

  if (!cart.length) return <Empty icon="🛒" title="Your cart is empty" hint="Add something from the shop and it will wait here." />;
  const total = cartTotal(cart);
  const ready = form.full_name.trim() && form.phone.trim() && form.address.trim() && form.city.trim() && form.state.trim();

  async function placeOrder() {
    setError('');
    setBusy(true);
    try {
      const orderKey = newIdempotencyKey();
      const res = await withPin((pinHeaders) => authorizedRequest('/marketplace/orders', {
        method: 'POST',
        headers: { 'Idempotency-Key': orderKey, ...pinHeaders }, // one key for the attempt AND its PIN retry
        body: { items: cart.map((i) => ({ id: i.id, qty: i.qty, options: i.options })), delivery: form },
      }));
      clearCart();
      refreshBalanceQuietly(); // the order was paid from the wallet
      Alert.alert('Order placed', `${res.orders.length > 1 ? `${res.orders.length} orders` : 'Your order'} paid from your wallet and held in escrow until you confirm delivery.`);
      onOrdered();
    } catch (err) { setError(errorMessage(err, 'Could not place your order. You have not been charged.')); }
    finally { setBusy(false); }
  }

  return (
    <>
      {cart.map((i) => (
        <Card key={i.key}>
          <View style={{ flexDirection: 'row', gap: spacing.md }}>
            {i.image ? <Image source={{ uri: i.image }} style={{ width: 64, height: 64, borderRadius: 12, backgroundColor: colors.surface }} /> : null}
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ color: colors.ink, fontWeight: '700' }} numberOfLines={2}>{i.title}</Text>
              {Object.keys(i.options).length ? <Text style={{ color: colors.muted, fontSize: 12 }}>{Object.entries(i.options).map(([k, v]) => `${k}: ${v}`).join(' · ')}</Text> : null}
              <Text style={{ color: colors.ink, fontWeight: '800' }}>{naira(i.price * i.qty)}</Text>
            </View>
          </View>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Stepper qty={i.qty} onChange={(n) => setQty(i.key, n)} />
            <Text onPress={() => removeItem(i.key)} style={{ color: colors.danger, fontWeight: '700' }} accessibilityRole="button">Remove</Text>
          </View>
        </Card>
      ))}
      <Text style={{ color: colors.ink, fontWeight: '800', fontSize: 16 }}>Delivery details</Text>
      <Field label="Full name" value={form.full_name} onChangeText={set('full_name')} />
      <Field label="Phone" value={form.phone} onChangeText={set('phone')} keyboardType="phone-pad" />
      <Field label="Address" value={form.address} onChangeText={set('address')} />
      <View style={{ flexDirection: 'row', gap: spacing.md }}>
        <Field label="City" value={form.city} onChangeText={set('city')} style={{ flex: 1 }} />
        <Field label="State" value={form.state} onChangeText={set('state')} style={{ flex: 1 }} />
      </View>
      <Pills options={[{ value: 'standard', label: 'Standard delivery' }, { value: 'express', label: 'Express' }]} value={form.delivery_option} onChange={set('delivery_option')} />
      <Card>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><Text style={{ color: colors.muted }}>Delivery</Text><Text style={{ color: colors.ink, fontWeight: '600' }}>No fee for now</Text></View>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><Text style={{ color: colors.ink, fontWeight: '800' }}>Total</Text><Text style={{ color: colors.ink, fontWeight: '800', fontSize: 17 }}>{naira(total)}</Text></View>
      </Card>
      <ErrorBox message={error} />
      <Btn title={`Pay ${naira(total)} from wallet`} onPress={placeOrder} busy={busy} disabled={!ready} />
    </>
  );
}

const statusTone = { in_escrow: 'warn', shipped: 'warn', completed: 'good', cancelled: 'mute' };

function Orders() {
  const { colors } = useStyles();
  const orders = useLoad(() => authorizedRequest('/marketplace/orders'), []);
  const [busyRef, setBusyRef] = useState('');

  async function act(ref, action) {
    setBusyRef(ref);
    try { await authorizedRequest(`/marketplace/orders/${encodeURIComponent(ref)}/${action}`, { method: 'POST' }); refreshBalanceQuietly(); await orders.reload(); } // a cancel refunds the wallet
    catch (err) { Alert.alert('Could not update order', errorMessage(err)); }
    finally { setBusyRef(''); }
  }
  const ask = (ref, action, title, body) => Alert.alert(title, body, [{ text: 'Not now', style: 'cancel' }, { text: 'Yes', onPress: () => act(ref, action) }]);

  if (orders.loading) return <Loading />;
  if (orders.error) return <ErrorBox message={orders.error} onRetry={orders.reload} />;
  if (!orders.data?.length) return <Empty icon="📦" title="No orders yet" hint="Orders you place show up here so you can track and confirm them." />;
  return orders.data.map((o) => (
    <Card key={o.reference}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md }}>
        <Text style={{ color: colors.ink, fontWeight: '800', flex: 1 }}>{o.seller_name}</Text>
        <Text style={{ color: colors.ink, fontWeight: '800' }}>{naira(o.total)}</Text>
      </View>
      {o.items.map((i) => <Text key={`${i.product_id}-${JSON.stringify(i.options)}`} style={{ color: colors.muted, fontSize: 13 }}>{i.qty} × {i.name}{Object.keys(i.options || {}).length ? ` (${Object.values(i.options).join(', ')})` : ''}</Text>)}
      <Badge text={o.status_label} tone={statusTone[o.status] || 'mute'} />
      <Text style={{ color: colors.muted, fontSize: 12 }}>{o.reference} · {new Date(o.created_at).toLocaleDateString('en-NG', { day: 'numeric', month: 'short' })}</Text>
      {['in_escrow', 'shipped'].includes(o.status) ? (
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          <Btn style={{ flex: 1 }} title="I received it" busy={busyRef === o.reference} onPress={() => ask(o.reference, 'confirm', 'Confirm delivery?', 'This releases your payment to the seller.')} />
          {o.status === 'in_escrow' ? <Btn style={{ flex: 1 }} variant="danger" title="Cancel" disabled={busyRef === o.reference} onPress={() => ask(o.reference, 'cancel', 'Cancel this order?', 'Your wallet is refunded in full.')} /> : null}
        </View>
      ) : null}
    </Card>
  ));
}
