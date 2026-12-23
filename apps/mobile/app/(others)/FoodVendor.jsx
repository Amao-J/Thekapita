import { useCallback, useRef, useState } from 'react';
import { Alert, AppState, Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, Vibration, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Ionicons } from '@react-native-vector-icons/ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '../../components/Text.jsx';
import ScreenHeader from '../../components/ScreenHeader.jsx';
import { Btn, Card, ErrorBox, Field, Loading, Pills, errorMessage, naira, useStyles } from '../../components/ui.jsx';
import { ApiError } from '../../api/client.js';
import { fonts, spacing } from '../../theme/tokens.js';
import Orders from '../../components/vendor/Orders.jsx';
import Menu from '../../components/vendor/Menu.jsx';
import Store from '../../components/vendor/Store.jsx';
import { CATEGORIES, Heading, Muted, Toggle, call, fail, vendorApi } from '../../components/vendor/shared.jsx';

/** Food vendor dashboard, following apps/web/food-vendor-dashboard.html: same five sections, same API. */
const POLL_MS = 15000;
const TABS = [
  ['dashboard', 'Overview', 'grid-outline', 'Dashboard overview'],
  ['orders', 'Orders', 'receipt-outline', 'Live order queue'],
  ['menu', 'Menu', 'restaurant-outline', 'Menu management'],
  ['wallet', 'Wallet', 'wallet-outline', 'Escrow wallet & payouts'],
  ['store', 'Store', 'storefront-outline', 'Store profile & details'],
];

export default function FoodVendor() {
  const { colors } = useStyles();
  const insets = useSafeAreaInsets();
  const [store, setStore] = useState(null);
  const [signup, setSignup] = useState(false);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('dashboard');
  const [orders, setOrders] = useState([]);
  const [summary, setSummary] = useState(null);
  const [busy, setBusy] = useState(false);
  const seen = useRef(null);

  const refresh = useCallback(async () => {
    try {
      const [list, totals] = await Promise.all([call(vendorApi.orders), call(vendorApi.summary)]);
      const incoming = list.filter((o) => o.status === 'incoming').map((o) => o.reference);
      if (seen.current && incoming.some((r) => !seen.current.has(r))) Vibration.vibrate(500);
      seen.current = new Set([...(seen.current || []), ...incoming]);
      setOrders(list);
      setSummary(totals);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  const load = useCallback(async () => {
    setError('');
    try {
      setStore(await call(vendorApi.me));
      setSignup(false);
      await refresh();
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) setSignup(true);
      else setError(errorMessage(err));
    }
  }, [refresh]);

  const hasStore = !!store;
  useFocusEffect(useCallback(() => {
    if (!hasStore) { load(); return undefined; }
    const timer = setInterval(() => { if (AppState.currentState === 'active') refresh(); }, POLL_MS);
    return () => clearInterval(timer);
  }, [hasStore, load, refresh]));

  async function setStatus(order, status) {
    setBusy(true);
    try { await call(vendorApi.orderStatus(order.reference), 'POST', { status }); }
    catch (err) { fail(err); }
    finally { await refresh(); setBusy(false); }
  }

  async function setOpen(open) {
    setStore((s) => ({ ...s, is_open: open }));
    try { setStore(await call(vendorApi.store, 'PATCH', { is_open: open })); }
    catch (err) { setStore((s) => ({ ...s, is_open: !open })); fail(err); }
  }

  const incoming = orders.filter((o) => o.status === 'incoming');
  const title = TABS.find(([id]) => id === tab)[3];
  // Fixed dark card, like .metric-card.highlight on the web.
  const dark = { backgroundColor: '#121212', borderColor: colors.border };

  const metric = (label, value, highlight) => (
    <Card style={[{ flex: 1, minWidth: 140 }, highlight && dark]}>
      <Text style={{ color: highlight ? colors.emerald : colors.muted, fontSize: 12, fontWeight: '600' }}>{label}</Text>
      <Text style={{ color: highlight ? '#ffffff' : colors.ink, fontFamily: fonts.heading, fontSize: 26, fontWeight: '800' }}>{value}</Text>
    </Card>
  );

  let body;
  if (signup) body = <SignUp onDone={load} />;
  else if (!store) body = error ? <ErrorBox message={error} onRetry={load} /> : <Loading />;
  else {
    body = (
      <>
        <Card style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
          {store.image_url ? <Image source={{ uri: store.image_url }} style={{ width: 44, height: 44, borderRadius: 8 }} /> : null}
          <View style={{ flex: 1 }}>
            <Text style={{ color: colors.ink, fontWeight: '700' }}>{store.name}</Text>
            <Text style={{ color: store.is_open ? colors.emeraldDark : colors.danger, fontSize: 12, fontWeight: '700' }}>{store.is_open ? 'Accepting orders' : 'Store offline'}</Text>
          </View>
          <Toggle label="Accepting orders" value={store.is_open} onChange={setOpen} />
        </Card>
        {!store.is_active ? <Muted>Your store is awaiting approval and is not visible to customers yet.</Muted> : null}
        <ErrorBox message={error} onRetry={refresh} />
        <Heading>{title}</Heading>

        {tab === 'dashboard' ? (
          <>
            <Pressable accessibilityRole="button" onPress={() => setTab('menu')} style={{ backgroundColor: '#121212', borderRadius: 50, paddingVertical: 8, paddingLeft: 16, paddingRight: 8, flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              <Ionicons name="scan-outline" size={18} color={colors.emerald} />
              <Text style={{ flex: 1, color: '#cbd5e1', fontSize: 12 }} numberOfLines={1}>Add new dishes to your menu</Text>
              <Text style={{ backgroundColor: colors.emerald, color: '#121212', borderRadius: 30, overflow: 'hidden', paddingHorizontal: 14, paddingVertical: 8, fontSize: 11, fontWeight: '800' }}>Add dish</Text>
            </Pressable>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md }}>
              {metric("Today's escrow sales", summary ? naira(summary.sales_today) : '—', true)}
              {metric('Active orders', summary?.active_orders ?? '—')}
              {metric('Completed today', summary?.completed_today ?? '—')}
            </View>
            <Heading>Recent activity</Heading>
            {incoming.length ? incoming.slice(0, 3).map((o) => (
              <Card key={o.reference} onPress={() => setTab('orders')}>
                <Text style={{ color: colors.ink, fontWeight: '700' }}>New order (#{o.reference})</Text>
                <Muted>{naira(o.total)} • {o.items.map((i) => `${i.name} ×${i.qty}`).join(', ')}</Muted>
              </Card>
            )) : <Muted>No new orders right now.</Muted>}
          </>
        ) : null}
        {tab === 'orders' ? <Orders orders={orders} busy={busy} onStatus={setStatus} /> : null}
        {tab === 'menu' ? <Menu /> : null}
        {tab === 'wallet' ? (
          <Card style={dark}>
            <Text style={{ color: colors.emerald, fontSize: 12, fontWeight: '600' }}>Cleared escrow balance</Text>
            <Text style={{ color: '#ffffff', fontFamily: fonts.heading, fontSize: 30, fontWeight: '800' }}>{summary ? naira(summary.balance) : '—'}</Text>
            <Btn title="Withdraw to bank" onPress={() => Alert.alert('Not live yet', 'Bank withdrawals are not live yet. Your earnings stay safe in your theKapita wallet.')} />
          </Card>
        ) : null}
        {tab === 'store' ? <Store store={store} onStore={setStore} /> : null}
      </>
    );
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader title="Merchant" />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>{body}</ScrollView>
      {store ? (
        <View accessibilityRole="tablist" style={{ flexDirection: 'row', gap: 4, padding: spacing.sm, paddingBottom: insets.bottom + spacing.sm, borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.background }}>
          {TABS.map(([id, label, icon]) => {
            const on = id === tab;
            const tint = on ? colors.emerald : colors.muted;
            return (
              <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: on }} onPress={() => setTab(id)} style={{ flex: 1, alignItems: 'center', gap: 2, paddingVertical: 8, borderRadius: 12, backgroundColor: on ? '#121212' : 'transparent' }}>
                <Ionicons name={icon} size={20} color={tint} />
                <Text style={{ color: tint, fontSize: 10, fontWeight: '600' }}>{label}{id === 'orders' && incoming.length ? ` (${incoming.length})` : ''}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </KeyboardAvoidingView>
  );
}

function SignUp({ onDone }) {
  const [f, setF] = useState({ name: '', category: 'buka', address: '', phone: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (v) => setF((s) => ({ ...s, [k]: v }));

  async function submit() {
    setError('');
    if (f.name.trim().length < 2 || f.address.trim().length < 3 || f.phone.trim().length < 7) {
      setError('Enter your business name, address and phone number.');
      return;
    }
    setBusy(true);
    try {
      await call(vendorApi.register, 'POST', { name: f.name.trim(), category: f.category, address: f.address.trim(), phone: f.phone.trim() });
      await onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <Heading>Join as a food vendor</Heading>
      <Field label="Business / restaurant name" value={f.name} onChangeText={set('name')} />
      <Pills options={CATEGORIES} value={f.category} onChange={set('category')} />
      <Field label="Kitchen / store address" value={f.address} onChangeText={set('address')} />
      <Field label="WhatsApp / contact phone" value={f.phone} onChangeText={set('phone')} keyboardType="phone-pad" />
      <ErrorBox message={error} />
      <Btn title="Create my store" onPress={submit} busy={busy} />
    </Card>
  );
}
