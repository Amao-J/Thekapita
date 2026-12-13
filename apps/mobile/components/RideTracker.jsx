import { useEffect, useState } from 'react';
import { Alert, Linking, View } from 'react-native';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { Text } from './Text.jsx';
import { Btn, Card, ErrorBox, errorMessage, naira, useStyles } from './ui.jsx';
import { authorizedRequest } from '../state/session.js';
import { refreshBalanceQuietly } from '../state/ledger.js';
import { fonts, spacing } from '../theme/tokens.js';

/**
 * A booked ride, live: status, the driver (with a call button), the pickup code, and cancel. Everything shown is what
 * the server returns for this booking; polls every few seconds until the trip is finished or cancelled.
 */
const ACTIVE = ['requested', 'assigned', 'arrived', 'in_progress'];
const CANCELLABLE = ['requested', 'assigned', 'arrived'];
const POLL_MS = 5000;
const STATUS = {
  requested: ['🔎', 'Finding your driver…'],
  assigned: ['🚗', 'Your driver is on the way'],
  arrived: ['📍', 'Your driver has arrived'],
  in_progress: ['🛣️', 'Trip in progress'],
  completed: ['✅', 'Trip completed'],
  cancelled: ['✖️', 'Ride cancelled'],
};

export default function RideTracker({ booking: initial, onClose, onChanged }) {
  const { colors } = useStyles();
  const [b, setB] = useState(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const reference = initial.reference;

  useEffect(() => {
    setB(initial);
  }, [initial]);

  useEffect(() => {
    if (!ACTIVE.includes(b.status)) return undefined;
    let live = true;
    const id = setInterval(async () => {
      try {
        const next = await authorizedRequest(ENDPOINTS.rides.detail(reference));
        if (!live) return;
        if (next.status !== b.status) { refreshBalanceQuietly(); onChanged?.(); } // charged on assignment, refunded on cancel
        setB(next);
      } catch {
        // a missed poll is fine; the next one catches up
      }
    }, POLL_MS);
    return () => { live = false; clearInterval(id); };
  }, [b.status, reference, onChanged]);

  function cancel() {
    Alert.alert('Cancel this ride?', b.charged ? 'Your fare will be refunded to your wallet.' : 'You have not been charged.', [
      { text: 'Keep ride', style: 'cancel' },
      { text: 'Cancel ride', style: 'destructive', onPress: async () => {
        setBusy(true); setError('');
        try {
          setB(await authorizedRequest(ENDPOINTS.rides.cancel(reference), { method: 'POST' }));
          refreshBalanceQuietly();
          onChanged?.();
        } catch (err) { setError(errorMessage(err, 'Could not cancel this ride.')); }
        finally { setBusy(false); }
      } },
    ]);
  }

  const [icon, label] = STATUS[b.status] || ['🚗', b.status];
  return (
    <View style={{ gap: spacing.md }}>
      <View style={{ alignItems: 'center', gap: 4 }}>
        <Text style={{ fontSize: 40 }}>{icon}</Text>
        <Text style={{ color: colors.ink, fontFamily: fonts.heading, fontSize: 19, fontWeight: '700', textAlign: 'center' }}>{label}</Text>
        <Text style={{ color: colors.muted, fontSize: 12 }}>Reference {b.reference}</Text>
      </View>

      <Card>
        <Text style={{ color: colors.ink, fontWeight: '700' }}>{b.pickup}</Text>
        <Text style={{ color: colors.muted }}>↓</Text>
        <Text style={{ color: colors.ink, fontWeight: '700' }}>{b.destination}</Text>
        <Text style={{ color: colors.muted, fontSize: 13, marginTop: 4 }}>
          {naira(b.fare)} · {b.charged ? 'paid from your wallet' : b.status === 'cancelled' ? 'not charged' : 'charged once a driver is assigned'}
        </Text>
      </Card>

      {b.driver ? (
        <Card style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: colors.ink, fontWeight: '800', fontSize: 16 }}>{b.driver.name}</Text>
            <Text style={{ color: colors.muted, fontSize: 13 }}>{[b.driver.vehicle, b.driver.plate_number].filter(Boolean).join(' · ')}</Text>
          </View>
          {b.driver.phone ? <Btn title="Call" onPress={() => Linking.openURL(`tel:${b.driver.phone}`).catch(() => {})} /> : null}
        </Card>
      ) : null}

      {b.pickup_otp ? (
        <Card>
          <Text style={{ color: colors.muted, fontSize: 12, fontWeight: '700' }}>PICKUP CODE</Text>
          <Text selectable style={{ color: colors.ink, fontFamily: fonts.heading, fontSize: 30, fontWeight: '800', letterSpacing: 4 }}>{b.pickup_otp}</Text>
          <Text style={{ color: colors.muted, fontSize: 12 }}>Give this code to your driver when they arrive so they know it is you.</Text>
        </Card>
      ) : null}

      <ErrorBox message={error} />
      {CANCELLABLE.includes(b.status) ? <Btn variant="danger" title="Cancel ride" busy={busy} onPress={cancel} /> : null}
      <Btn variant={CANCELLABLE.includes(b.status) ? 'ghost' : 'primary'} title="Close" onPress={onClose} />
    </View>
  );
}
