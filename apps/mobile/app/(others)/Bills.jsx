import { useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, View } from 'react-native';
import { Text } from '../../components/Text.jsx';
import { useLocalSearchParams } from 'expo-router';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { newIdempotencyKey } from '../../api/client.js';
import { authorizedRequest } from '../../state/session.js';
import { withPin } from '../../state/security.js';
import ScheduledList from '../../components/ScheduledList.jsx';
import SplitsList from '../../components/SplitsList.jsx';
import { refreshBalanceQuietly } from '../../state/ledger.js';
import {
  Badge, Btn, Card, Empty, ErrorBox, Field, Loading, Screen, Tabs, errorMessage, naira, useLoad, useStyles,
} from '../../components/ui.jsx';
import { spacing } from '../../theme/tokens.js';
import { shareReceipt } from '../../utils/receipt.js';

/**
 * Bills & Pay, native. Same API and rules as apps/web/src/pages/billsLive.js: providers and plans come from the
 * server, the price is re-checked there, the wallet is debited there, and an Idempotency-Key makes a retry after a
 * dropped connection safe (the key changes only when the payment details change).
 */
const ICONS = { AIRTIME: '📱', MOBILEDATA: '📶', UTILITYBILLS: '💡', CABLEBILLS: '📺' };
const NO_VALIDATION = new Set(['AIRTIME', 'MOBILEDATA']);
const iconFor = (code) => ICONS[code] || (/internet|^INT/i.test(code) ? '🌐' : '🧾');
const WHEN = [
  { value: 'now', label: 'Now' }, { value: 'once', label: 'Once' }, { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' },
];
const tone = (status) => (status === 'successful' ? 'good' : status === 'pending' ? 'warn' : 'bad');

export default function BillsScreen() {
  const params = useLocalSearchParams();
  const [tab, setTab] = useState('pay');
  const [receipt, setReceipt] = useState(null);

  // Opened from a notification or link for one payment: show that receipt straight away.
  const linked = typeof params.receipt === 'string' && /^[\w-]{3,40}$/.test(params.receipt) ? params.receipt : '';
  useEffect(() => {
    if (!linked) return;
    let live = true;
    authorizedRequest(ENDPOINTS.bills.payment(linked))
      .then((payment) => { if (live) { setTab('history'); setReceipt(payment); } })
      .catch((err) => { if (live) Alert.alert('Could not open receipt', errorMessage(err, 'We could not find that payment on your account.')); });
    return () => { live = false; };
  }, [linked]);

  return (
    <Screen title="Bills & Pay">
      <Tabs tabs={[{ value: 'pay', label: 'Pay a bill' }, { value: 'scheduled', label: 'Scheduled' }, { value: 'splits', label: 'Splits' }, { value: 'history', label: 'History' }]} value={tab} onChange={(t) => { setTab(t); setReceipt(null); }} />
      {receipt ? (
        <Receipt payment={receipt} onDone={() => setReceipt(null)} onHistory={() => { setReceipt(null); setTab('history'); }} />
      ) : tab === 'pay' ? (
        <PayFlow onPaid={setReceipt} onScheduled={() => setTab('scheduled')} />
      ) : tab === 'scheduled' ? (
        <ScheduledList />
      ) : tab === 'splits' ? (
        <SplitsList />
      ) : (
        <History />
      )}
    </Screen>
  );
}

function PayFlow({ onPaid, onScheduled }) {
  const { colors } = useStyles();
  const [category, setCategory] = useState(null);
  const [biller, setBiller] = useState(null);
  const [preset, setPreset] = useState(null); // a saved payee being re-used

  const cats = useLoad(() => authorizedRequest(ENDPOINTS.bills.categories), []);
  const saved = useLoad(() => authorizedRequest(ENDPOINTS.bills.beneficiaries), []);

  if (biller) {
    return <PayForm category={category} biller={biller} preset={preset} onBack={() => { setBiller(null); setPreset(null); }} onPaid={onPaid} onScheduled={onScheduled} />;
  }
  if (category) {
    return <Billers category={category} onBack={() => setCategory(null)} onPick={setBiller} />;
  }

  function pickSaved(b) {
    setCategory({ code: b.category, name: b.category });
    setBiller({ biller_code: b.biller_code, name: b.biller_name || b.biller_code });
    setPreset(b);
  }

  return (
    <>
      <ErrorBox message={cats.error} onRetry={cats.reload} />
      {cats.loading ? <Loading /> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md }}>
        {(cats.data || []).map((c) => (
          <Card key={c.code} onPress={() => setCategory(c)} style={{ flexBasis: '47%', flexGrow: 1, alignItems: 'flex-start' }}>
            <Text style={{ fontSize: 28 }}>{iconFor(c.code)}</Text>
            <Text style={{ color: colors.ink, fontWeight: '800', fontSize: 15 }}>{c.name}</Text>
          </Card>
        ))}
      </View>
      {(saved.data || []).length > 0 ? (
        <View style={{ gap: spacing.sm }}>
          <Text style={{ color: colors.ink, fontWeight: '800', fontSize: 16 }}>Saved payees</Text>
          {saved.data.map((b) => (
            <Card key={b.id} onPress={() => pickSaved(b)}>
              <Text style={{ color: colors.ink, fontWeight: '800' }}>{b.name}</Text>
              <Text style={{ color: colors.muted, fontSize: 13 }}>{[b.biller_name, b.item_name].filter(Boolean).join(' · ')} · {b.customer_id}</Text>
            </Card>
          ))}
        </View>
      ) : null}
    </>
  );
}

function Billers({ category, onBack, onPick }) {
  const { colors } = useStyles();
  const [q, setQ] = useState('');
  const list = useLoad(() => authorizedRequest(ENDPOINTS.bills.billers(category.code)), [category.code]);
  const rows = (list.data || []).filter((b) => b.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <>
      <Btn title="‹ All categories" variant="ghost" onPress={onBack} />
      <Text style={{ color: colors.ink, fontWeight: '800', fontSize: 20 }}>{iconFor(category.code)} {category.name}</Text>
      <Field placeholder="Search providers" value={q} onChangeText={setQ} autoCapitalize="none" />
      <ErrorBox message={list.error} onRetry={list.reload} />
      {list.loading ? <Loading /> : null}
      {!list.loading && !list.error && rows.length === 0 ? <Empty icon="🔎" title="No providers found" /> : null}
      {rows.map((b) => (
        <Card key={b.biller_code} onPress={() => onPick(b)}><Text style={{ color: colors.ink, fontWeight: '700', fontSize: 15 }}>{b.name}</Text></Card>
      ))}
    </>
  );
}

function PayForm({ category, biller, preset, onBack, onPaid, onScheduled }) {
  const { colors } = useStyles();
  const items = useLoad(() => authorizedRequest(ENDPOINTS.bills.items(biller.biller_code)), [biller.biller_code]);
  const [itemCode, setItemCode] = useState(preset?.item_code || '');
  const [customer, setCustomer] = useState(preset?.customer_id || '');
  const [amount, setAmount] = useState('');
  const [verified, setVerified] = useState(null); // { name, address } once validated for this customer + plan
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [when, setWhen] = useState('now');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('09:00');

  const list = items.data || [];
  const item = list.find((i) => i.item_code === itemCode) || (list.length === 1 ? list[0] : null);
  const fixed = item && item.amount > 0;
  const needsValidation = !NO_VALIDATION.has(category.code);
  const payAmount = fixed ? item.amount : Number(amount);
  const total = (Number.isFinite(payAmount) ? payAmount : 0) + (item?.fee || 0);
  const idemKey = useMemo(() => newIdempotencyKey(), [item?.item_code, customer, payAmount, when, date, time]); // eslint-disable-line react-hooks/exhaustive-deps

  async function validate() {
    setError('');
    setBusy(true);
    try {
      const r = await authorizedRequest(ENDPOINTS.bills.validate, { method: 'POST', body: { biller_code: biller.biller_code, item_code: item.item_code, customer_id: customer.trim() } });
      setVerified({ name: r.name, address: r.address, key: `${item.item_code}|${customer.trim()}` });
    } catch (err) {
      setVerified(null);
      setError(errorMessage(err, 'Could not verify that number.'));
    } finally { setBusy(false); }
  }

  const verifiedOk = !needsValidation || (verified && verified.key === `${item?.item_code}|${customer.trim()}`);
  const later = when !== 'now';
  const validWhen = !later || (/^\d{4}-\d{2}-\d{2}$/.test(date) && /^([01]\d|2[0-3]):[0-5]\d$/.test(time));
  const ready = item && customer.trim().length >= 3 && payAmount > 0 && verifiedOk && validWhen;

  function confirm() {
    Alert.alert('Confirm payment', `${item.name} for ${customer.trim()}${verified?.name ? ` (${verified.name})` : ''}\n\n${later ? `${naira(total)} from your wallet, ${WHEN.find((w) => w.value === when).label.toLowerCase()} from ${date} ${time}. Nothing is charged today.` : `Total ${naira(total)} from your wallet.`}`, [
      { text: 'Cancel', style: 'cancel' },
      { text: later ? 'Schedule' : 'Pay', onPress: pay },
    ]);
  }

  async function pay() {
    setError('');
    setBusy(true);
    try {
      const details = { biller_code: biller.biller_code, item_code: item.item_code, customer_id: customer.trim(), amount: String(payAmount), category: category.code };
      const payment = await withPin((pinHeaders) => authorizedRequest(later ? ENDPOINTS.bills.schedules : ENDPOINTS.bills.pay, {
        method: 'POST',
        headers: { 'Idempotency-Key': idemKey, ...pinHeaders },
        body: later ? { ...details, frequency: when, first_run_at: `${date}T${time}:00+01:00` } : details,
      }));
      if (later) { onScheduled(); return; }
      refreshBalanceQuietly(); // the wallet was debited (and refunded if it fails)
      onPaid({ ...payment, _canSave: !preset, _payee: { biller, item, customer: customer.trim(), customerName: verified?.name || '', category: category.code } });
    } catch (err) {
      setError(errorMessage(err, 'Payment failed. You have not been charged.'));
    } finally { setBusy(false); }
  }

  return (
    <>
      <Btn title="‹ Back" variant="ghost" onPress={onBack} />
      <Text style={{ color: colors.ink, fontWeight: '800', fontSize: 20 }}>{biller.name}</Text>
      {items.loading ? <Loading /> : null}
      <ErrorBox message={items.error} onRetry={items.reload} />
      {list.length > 1 ? (
        <View style={{ gap: spacing.sm }}>
          <Text style={{ color: colors.ink, fontWeight: '700', fontSize: 13 }}>Plan</Text>
          {list.map((i) => (
            <Pressable key={i.item_code} onPress={() => { setItemCode(i.item_code); setVerified(null); }} accessibilityRole="radio" accessibilityState={{ checked: item?.item_code === i.item_code }}
              style={{ borderWidth: 1, borderColor: item?.item_code === i.item_code ? colors.emerald : colors.border, backgroundColor: colors.card, borderRadius: 12, padding: spacing.md, flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md }}>
              <Text style={{ color: colors.ink, flex: 1, fontWeight: '600' }}>{i.name}</Text>
              <Text style={{ color: colors.muted, fontWeight: '700' }}>{i.amount > 0 ? naira(i.amount) : 'Any amount'}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {item ? (
        <>
          <Field label={NO_VALIDATION.has(category.code) ? 'Phone number' : item.label_name} value={customer} onChangeText={(t) => { setCustomer(t); setVerified(null); }}
            keyboardType={NO_VALIDATION.has(category.code) ? 'phone-pad' : 'default'} autoCapitalize="none" placeholder={NO_VALIDATION.has(category.code) ? '08012345678' : item.label_name} />
          {needsValidation ? (
            <>
              <Btn title={verifiedOk ? 'Verified ✓' : 'Verify account'} variant="ghost" onPress={validate} busy={busy} disabled={customer.trim().length < 3 || verifiedOk} />
              {verifiedOk && verified ? <Card><Text style={{ color: colors.ink, fontWeight: '800' }}>{verified.name || 'Account found'}</Text>{verified.address ? <Text style={{ color: colors.muted, fontSize: 13 }}>{verified.address}</Text> : null}</Card> : null}
            </>
          ) : null}
          {fixed ? null : <Field label="Amount (₦)" value={amount} onChangeText={(t) => setAmount(t.replace(/[^0-9.]/g, ''))} keyboardType="decimal-pad" placeholder="e.g. 1000" />}
          <Card>
            <Row label="Amount" value={naira(payAmount || 0)} />
            {item.fee > 0 ? <Row label="Fee" value={naira(item.fee)} /> : null}
            <Row label="Total" value={naira(total)} strong />
          </Card>
          <Text style={{ color: colors.ink, fontWeight: '700', fontSize: 13 }}>When</Text>
          <Tabs tabs={WHEN} value={when} onChange={setWhen} />
          {later ? (
            <>
              <Field label="First payment date (YYYY-MM-DD)" value={date} onChangeText={setDate} placeholder="2027-01-31" keyboardType="numbers-and-punctuation" />
              <Field label="Time, Nigerian (24-hour HH:MM)" value={time} onChangeText={setTime} placeholder="09:00" keyboardType="numbers-and-punctuation" />
            </>
          ) : null}
          <ErrorBox message={error} />
          <Btn title={later ? 'Schedule payment' : `Pay ${naira(total)}`} onPress={confirm} busy={busy} disabled={!ready} />
        </>
      ) : null}
    </>
  );
}

function Row({ label, value, strong }) {
  const { colors } = useStyles();
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md }}>
      <Text style={{ color: colors.muted, fontSize: 13 }}>{label}</Text>
      <Text style={{ color: colors.ink, fontWeight: strong ? '800' : '600', fontSize: strong ? 16 : 14, flexShrink: 1, textAlign: 'right' }}>{value}</Text>
    </View>
  );
}

function Receipt({ payment, onDone, onHistory }) {
  const { colors } = useStyles();
  const [saved, setSaved] = useState(false);
  const [live, setLive] = useState(payment);
  const [busy, setBusy] = useState(false);

  async function refresh() {
    setBusy(true);
    try { setLive({ ...live, ...(await authorizedRequest(ENDPOINTS.bills.payment(live.reference))) }); }
    catch (err) { Alert.alert('Could not refresh', errorMessage(err)); }
    finally { setBusy(false); }
  }
  async function share() {
    const date = new Date(live.created_at);
    const rows = [
      ['Biller', live.biller_name],
      live.item_name ? ['Plan / item', live.item_name] : null,
      ['Customer', live.customer_name ? `${live.customer_name} (${live.customer_id})` : live.customer_id],
      Number.isFinite(date.getTime()) ? ['Date', date.toLocaleString('en-NG')] : null,
      ['Reference', live.reference],
      ['Status', live.status_label],
      live.fee > 0 ? ['Fee', naira(live.fee)] : null,
      ['Total', naira(live.total)],
    ].filter(Boolean);
    const tone = live.status === 'successful' ? 'good' : live.status === 'failed' ? 'bad' : 'warn';
    try {
      await shareReceipt({ title: live.status_label, amount: naira(live.amount), rows, token: live.token, tone });
    } catch (err) {
      Alert.alert('Could not share', errorMessage(err, 'The receipt could not be created. Please try again.'));
    }
  }
  async function savePayee() {
    const p = payment._payee;
    try {
      await authorizedRequest(ENDPOINTS.bills.beneficiaries, { method: 'POST', body: {
        name: p.customerName || p.customer, category: p.category, biller_code: p.biller.biller_code, biller_name: p.biller.name,
        item_code: p.item.item_code, item_name: p.item.name, customer_id: p.customer, customer_name: p.customerName,
      } });
      setSaved(true);
    } catch (err) { Alert.alert('Could not save', errorMessage(err)); }
  }

  return (
    <>
      <Card style={{ alignItems: 'center', paddingVertical: spacing.xl }}>
        <Text style={{ fontSize: 40 }}>{live.status === 'successful' ? '✅' : live.status === 'pending' ? '⏳' : '⚠️'}</Text>
        <Text style={{ color: colors.ink, fontSize: 22, fontWeight: '800' }}>{live.status_label}</Text>
        <Text style={{ color: colors.muted, textAlign: 'center' }}>{live.message || live.title}</Text>
      </Card>
      <Card>
        <Row label="Provider" value={live.biller_name} />
        <Row label="Plan" value={live.item_name} />
        <Row label="Customer" value={live.customer_name ? `${live.customer_name} (${live.customer_id})` : live.customer_id} />
        <Row label="Amount" value={naira(live.amount)} />
        {live.fee > 0 ? <Row label="Fee" value={naira(live.fee)} /> : null}
        <Row label="Total" value={naira(live.total)} strong />
        <Row label="Reference" value={live.reference} />
      </Card>
      {live.token ? (
        <Card>
          <Text style={{ color: colors.muted, fontSize: 12, fontWeight: '700' }}>YOUR TOKEN</Text>
          <Text selectable style={{ color: colors.ink, fontSize: 22, fontWeight: '800', letterSpacing: 1 }}>{live.token}</Text>
        </Card>
      ) : null}
      {live.status === 'pending' ? <Btn title="Check status" variant="ghost" onPress={refresh} busy={busy} /> : null}
      {live.token_pending ? <Btn title="Get my token" variant="ghost" onPress={refresh} busy={busy} /> : null}
      {payment._canSave && !saved && live.status === 'successful' ? <Btn title="Save payee for next time" variant="ghost" onPress={savePayee} /> : null}
      {saved ? <Badge text="Payee saved" /> : null}
      <Btn title="Share receipt" variant="ghost" onPress={share} />
      <Btn title="Done" onPress={onDone} />
      <Btn title="View history" variant="ghost" onPress={onHistory} />
    </>
  );
}

function History() {
  const { colors } = useStyles();
  const hist = useLoad(() => authorizedRequest(`${ENDPOINTS.bills.history}?limit=50`), []);
  const [open, setOpen] = useState(null);
  if (hist.loading) return <Loading />;
  if (hist.error) return <ErrorBox message={hist.error} onRetry={hist.reload} />;
  if (!hist.data?.length) return <Empty icon="🧾" title="No bill payments yet" hint="Payments you make will appear here with their receipts." />;
  if (open) return <Receipt payment={open} onDone={() => setOpen(null)} onHistory={() => setOpen(null)} />;
  return hist.data.map((p) => (
    <Card key={p.reference} onPress={() => setOpen(p)}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md }}>
        <Text style={{ color: colors.ink, fontWeight: '800', flex: 1 }}>{p.title}</Text>
        <Text style={{ color: colors.ink, fontWeight: '800' }}>{naira(p.total)}</Text>
      </View>
      <Text style={{ color: colors.muted, fontSize: 13 }}>{p.biller_name} · {p.customer_id}</Text>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Badge text={p.status_label} tone={tone(p.status)} />
        <Text style={{ color: colors.muted, fontSize: 12 }}>{new Date(p.created_at).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' })}</Text>
      </View>
    </Card>
  ));
}
