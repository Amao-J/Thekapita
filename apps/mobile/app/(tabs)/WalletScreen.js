import { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@react-native-vector-icons/ionicons';
import { Text } from '../../components/Text.jsx';
import { Btn, Card, Pills, Screen, Sheet, useStyles } from '../../components/ui.jsx';
import SendMoney from '../../components/SendMoney.jsx';
import Activity from '../../components/wallet/Activity.jsx';
import AddMoney from '../../components/wallet/AddMoney.jsx';
import Insights from '../../components/wallet/Insights.jsx';
import Receive from '../../components/wallet/Receive.jsx';
import Recipients from '../../components/wallet/Recipients.jsx';
import Scanner from '../../components/wallet/Scanner.jsx';
import SecurityLimits from '../../components/wallet/SecurityLimits.jsx';
import Withdraw from '../../components/wallet/Withdraw.jsx';
import { openModule } from '../../navigation/routes.js';
import { getCurrentUser } from '../../state/session.js';
import { loadTopups, useWalletBalance, verifyFunding } from '../../state/ledger.js';
import { fonts, spacing } from '../../theme/tokens.js';

/**
 * Wallet. Every number and list on this screen comes from the API (balance, activity, analytics, recipients, limits)
 * and every action opens a real flow (add money, send, receive, scan, withdraw), the same ones the website has.
 * The balance is read through useWalletBalance(), the single place that fetches it (state/ledger.js).
 */
const TABS = [
  { value: 'overview', label: 'Overview' },
  { value: 'cards', label: 'Cards' },
  { value: 'bills', label: 'Bills' },
  { value: 'recipients', label: 'Recipients' },
  { value: 'insights', label: 'Analytics' },
  { value: 'security', label: 'Security' },
];

const ACTIONS = [
  { id: 'add', label: 'Add money', icon: 'add-circle' },
  { id: 'send', label: 'Send', icon: 'send' },
  { id: 'receive', label: 'Receive', icon: 'arrow-down-circle' },
  { id: 'scan', label: 'Scan', icon: 'qr-code' },
  { id: 'withdraw', label: 'Withdraw', icon: 'cash' },
];

const MODAL_TITLE = { add: 'Add money', send: 'Send money', receive: 'Receive money', scan: 'Scan & pay', withdraw: 'Withdraw to bank' };

export default function WalletScreen() {
  const router = useRouter();
  const { colors } = useStyles();
  const wallet = useWalletBalance({ maxAgeMs: 0 }); // always read the real balance when the wallet opens
  const user = getCurrentUser();
  const [tab, setTab] = useState('overview');
  const [hidden, setHidden] = useState(false);
  const [modal, setModal] = useState(null);
  const [sendTo, setSendTo] = useState('');
  const [version, setVersion] = useState(0); // bump to reload the lists after money moves
  const [refreshing, setRefreshing] = useState(false);

  const bump = () => setVersion((v) => v + 1);
  const close = () => { setModal(null); setSendTo(''); bump(); };

  // A top-up confirmed by the payment provider after the app was closed: re-check any still pending.
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const topups = await loadTopups(10);
        for (const t of topups.filter((x) => x.status === 'pending').slice(0, 5)) {
          const r = await verifyFunding(t.reference).catch(() => null);
          if (live && r?.status === 'confirmed') bump();
        }
      } catch { /* the balance and lists still load on their own */ }
    })();
    return () => { live = false; };
  }, []);

  async function onRefresh() {
    setRefreshing(true);
    bump();
    await wallet.refresh().catch(() => {});
    setRefreshing(false);
  }

  const handle = user?.handle ? `@${String(user.handle).replace(/^@/, '')}` : '';

  return (
    <Screen title="Wallet" onRefresh={onRefresh} refreshing={refreshing}>
      <LinearGradient colors={['#0b0f14', '#12261d']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ borderRadius: 24, padding: spacing.xl, gap: spacing.sm }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text style={{ color: 'rgba(255,255,255,0.7)', fontSize: 12, fontWeight: '700', letterSpacing: 0.6 }}>AVAILABLE BALANCE</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={hidden ? 'Show balance' : 'Hide balance'} onPress={() => setHidden((h) => !h)} hitSlop={10}>
            <Ionicons name={hidden ? 'eye-off' : 'eye'} size={20} color="rgba(255,255,255,0.8)" />
          </Pressable>
        </View>
        <Text accessibilityLiveRegion="polite" style={{ color: '#ffffff', fontFamily: fonts.heading, fontSize: 34, fontWeight: '800' }}>
          {hidden ? '••••••••' : wallet.loading ? 'Loading…' : wallet.display}
        </Text>
        {wallet.stale ? (
          <Pressable accessibilityRole="button" onPress={() => wallet.refresh().catch(() => {})}>
            <Text style={{ color: '#ffd93d', fontSize: 12, fontWeight: '700' }}>Could not refresh · tap to retry</Text>
          </Pressable>
        ) : null}
        <Text selectable style={{ color: 'rgba(255,255,255,0.65)', fontSize: 13 }}>{[handle, user?.kapita_id].filter(Boolean).join(' · ')}</Text>
      </LinearGradient>

      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        {ACTIONS.map((a) => (
          <Pressable key={a.id} accessibilityRole="button" accessibilityLabel={a.label} onPress={() => setModal(a.id)} style={({ pressed }) => ({ alignItems: 'center', gap: 6, width: 62, opacity: pressed ? 0.7 : 1 })}>
            <View style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: colors.successSurface, borderWidth: 1, borderColor: colors.successBorder, alignItems: 'center', justifyContent: 'center' }}>
              <Ionicons name={a.icon} size={24} color={colors.emeraldDark} />
            </View>
            <Text style={{ color: colors.ink, fontSize: 11, fontWeight: '700' }}>{a.label}</Text>
          </Pressable>
        ))}
      </View>

      <Pills options={TABS} value={tab} onChange={setTab} />

      {tab === 'overview' ? <Activity version={version} /> : null}
      {tab === 'insights' ? <Insights version={version} /> : null}
      {tab === 'recipients' ? <Recipients version={version} onSend={(id) => { setSendTo(id); setModal('send'); }} /> : null}
      {tab === 'security' ? <SecurityLimits version={version} /> : null}
      {tab === 'bills' ? (
        <Card>
          <Text style={{ color: colors.ink, fontFamily: fonts.heading, fontSize: 18, fontWeight: '700' }}>Bills &amp; utilities</Text>
          <Text style={{ color: colors.muted, fontSize: 13 }}>Airtime, data, electricity and TV, paid straight from your wallet with an instant receipt.</Text>
          <Btn title="Open Bills & Pay" onPress={() => openModule(router, 'bills')} />
        </Card>
      ) : null}
      {tab === 'cards' ? (
        <Card style={{ alignItems: 'center', paddingVertical: spacing.xl }}>
          <Text style={{ fontSize: 40 }}>💳</Text>
          <Text style={{ color: colors.ink, fontFamily: fonts.heading, fontSize: 18, fontWeight: '700' }}>theKapita Cards are coming soon</Text>
          <Text style={{ color: colors.muted, fontSize: 13, textAlign: 'center' }}>Virtual and physical cards linked to your wallet are on the way. Nothing to set up yet.</Text>
        </Card>
      ) : null}

      <Sheet visible={Boolean(modal)} title={MODAL_TITLE[modal] || ''} onClose={close}>
        {modal === 'add' ? <AddMoney onClose={close} onChanged={bump} /> : null}
        {modal === 'send' ? <SendMoney initialRecipient={sendTo} onClose={close} onSent={bump} /> : null}
        {modal === 'receive' ? <Receive /> : null}
        {modal === 'scan' ? <Scanner onFound={(id) => { setSendTo(id); setModal('send'); }} /> : null}
        {modal === 'withdraw' ? <Withdraw onClose={close} /> : null}
      </Sheet>
    </Screen>
  );
}
