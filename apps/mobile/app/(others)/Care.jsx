import { useState } from 'react';
import { Alert, View } from 'react-native';
import { Text } from '../../components/Text.jsx';
import { Badge, Btn, Card, Empty, Field, Pills, Screen, Sheet, Tabs, naira, useStyles } from '../../components/ui.jsx';
import { spacing } from '../../theme/tokens.js';

/**
 * Care, native. The web page (apps/web/care.html) is a front-end-only preview: no care API exists yet, so providers,
 * prices and appointments live in the page. This screen mirrors it with the same providers and prices, keeps
 * appointments in memory for the session, charges nothing, and says so. When a care API ships, replace PROVIDERS and
 * the booking handler with real calls.
 */
const PROVIDERS = [
  { id: 'rita', name: 'Dr. Rita Okon', kind: 'Video consult', fee: 5000, icon: '🩺', blurb: 'General practitioner, encrypted video consultation.' },
  { id: 'stnick', name: 'St. Nicholas Hospital', kind: 'In-person', fee: 15000, icon: '🏥', blurb: 'Outpatient consultation with a licensed specialist.' },
  { id: 'evercare', name: 'Evercare Hospital Lekki', kind: 'Cardiology', fee: 30000, icon: '❤️', blurb: 'Cardiology review and diagnostics.' },
  { id: 'lab', name: 'theKapita Diagnostics Lab', kind: 'Home visit', fee: 12500, icon: '🧪', blurb: 'Sample collection at home, results online.' },
  { id: 'zen', name: 'Zen Wellness & Nutrition', kind: 'Wellness', fee: 10000, icon: '🥗', blurb: 'Personalised diet and wellness programmes.' },
];
const SERVICES = [
  { name: 'Comprehensive Lipid Panel', price: 12500, icon: '🧪' },
  { name: 'Malaria Treatment Kit', price: 4500, icon: '💊' },
  { name: 'Emergency First-Aid Kit', price: 8800, icon: '🩹' },
  { name: 'Vitamin C & Zinc Immunity Pack', price: 2500, icon: '🍊' },
  { name: 'Personalized Diet Consultation', price: 10000, icon: '🥗' },
];
const TIMES = ['09:00', '10:00', '11:00', '14:00', '16:00'].map((t) => ({ value: t, label: t }));

let appointments = []; // kept while the app is open

export default function CareScreen() {
  const { colors } = useStyles();
  const [tab, setTab] = useState('providers');
  const [booking, setBooking] = useState(null);
  const [date, setDate] = useState('');
  const [time, setTime] = useState('10:00');
  const [list, setList] = useState(appointments);

  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date)) && new Date(date) >= new Date(new Date().toDateString());

  function confirm() {
    appointments = [{ id: `APT-${Math.floor(1000 + Math.random() * 9000)}`, provider: `${booking.name} (${booking.kind})`, fee: booking.fee, date, time }, ...appointments];
    setList(appointments);
    setBooking(null); setDate('');
    Alert.alert('Appointment requested', 'This is a preview: nothing was charged and the provider has not been notified yet.');
    setTab('appointments');
  }

  return (
    <Screen title="Care">
      <Card style={{ backgroundColor: colors.successSurface, borderColor: colors.successBorder }}>
        <Text style={{ color: colors.emeraldDark, fontWeight: '800' }}>Care preview</Text>
        <Text style={{ color: colors.ink, fontSize: 13, lineHeight: 19 }}>Browse trusted providers and request a slot. Payments and live provider confirmation are coming soon.</Text>
      </Card>
      <Tabs tabs={[{ value: 'providers', label: 'Providers' }, { value: 'services', label: 'Services' }, { value: 'appointments', label: `Visits${list.length ? ` (${list.length})` : ''}` }]} value={tab} onChange={setTab} />

      {tab === 'providers' ? PROVIDERS.map((p) => (
        <Card key={p.id}>
          <View style={{ flexDirection: 'row', gap: spacing.md, alignItems: 'center' }}>
            <Text style={{ fontSize: 30 }}>{p.icon}</Text>
            <View style={{ flex: 1 }}>
              <Text style={{ color: colors.ink, fontWeight: '800', fontSize: 16 }}>{p.name}</Text>
              <Text style={{ color: colors.muted, fontSize: 13 }}>{p.kind}</Text>
            </View>
            <Text style={{ color: colors.ink, fontWeight: '800' }}>{naira(p.fee)}</Text>
          </View>
          <Text style={{ color: colors.muted, fontSize: 13 }}>{p.blurb}</Text>
          <Btn title="Book" onPress={() => setBooking(p)} />
        </Card>
      )) : null}

      {tab === 'services' ? SERVICES.map((s) => (
        <Card key={s.name}>
          <View style={{ flexDirection: 'row', gap: spacing.md, alignItems: 'center' }}>
            <Text style={{ fontSize: 26 }}>{s.icon}</Text>
            <Text style={{ color: colors.ink, fontWeight: '700', flex: 1 }}>{s.name}</Text>
            <Text style={{ color: colors.ink, fontWeight: '800' }}>{naira(s.price)}</Text>
          </View>
          <Badge text="Ordering opens soon" tone="warn" />
        </Card>
      )) : null}

      {tab === 'appointments' ? (list.length === 0 ? <Empty icon="📅" title="No appointments yet" hint="Book a provider and your requests appear here." /> : list.map((a) => (
        <Card key={a.id}>
          <Text style={{ color: colors.ink, fontWeight: '800' }}>{a.provider}</Text>
          <Text style={{ color: colors.muted, fontSize: 13 }}>{a.date} at {a.time} · {naira(a.fee)} · {a.id}</Text>
          <Badge text="Requested (preview)" tone="warn" />
        </Card>
      ))) : null}

      <Sheet visible={Boolean(booking)} title={booking ? `Book ${booking.name}` : ''} onClose={() => setBooking(null)} footer={<Btn title={`Request slot · ${naira(booking?.fee)}`} onPress={confirm} disabled={!validDate} />}>
        <Text style={{ color: colors.muted }}>{booking?.kind} · fee {naira(booking?.fee)} (not charged in preview)</Text>
        <Field label="Date (YYYY-MM-DD)" value={date} onChangeText={setDate} placeholder="2026-12-15" keyboardType="numbers-and-punctuation" autoCapitalize="none" />
        <Text style={{ color: colors.ink, fontWeight: '600', fontSize: 13 }}>Time</Text>
        <Pills options={TIMES} value={time} onChange={setTime} />
      </Sheet>
    </Screen>
  );
}
