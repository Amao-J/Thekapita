import { View } from 'react-native';
import { Text } from '../Text.jsx';
import { Btn, Card, naira, useStyles } from '../ui.jsx';
import { spacing } from '../../theme/tokens.js';
import { Heading, Muted } from './shared.jsx';

const time = (iso) => new Date(iso).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' });

function OrderCard({ order: o, busy, onStatus }) {
  const { colors } = useStyles();
  return (
    <Card>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text style={{ color: colors.ink, fontWeight: '800' }}>#{o.reference}</Text>
        <Muted>{time(o.created_at)}</Muted>
      </View>
      {o.scheduled_for ? <Text style={{ color: '#b45309', fontWeight: '800', fontSize: 12 }}>PRE-ORDER for {new Date(o.scheduled_for).toLocaleString('en-NG')}</Text> : null}
      {o.items.map((item, i) => (
        <View key={i}>
          <Text style={{ color: colors.ink, fontWeight: '600', fontSize: 14 }}>{item.qty}× {item.name}</Text>
          {item.options?.length ? <Muted>{item.options.join(' • ')}</Muted> : null}
        </View>
      ))}
      {o.discount > 0 ? <Muted>Promo {o.promo_code}: -{naira(o.discount)}</Muted> : null}
      {o.note ? <Muted style={{ fontStyle: 'italic' }}>Note: {o.note}</Muted> : null}
      <Muted>{o.customer_name} • {o.delivery_address || 'No address given'}</Muted>
      {o.status === 'incoming' ? (
        <>
          <Text style={{ color: colors.emeraldDark, fontWeight: '700', fontSize: 13 }}>Total: {naira(o.total)} (paid to escrow)</Text>
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <Btn style={{ flex: 1 }} variant="danger" title="Decline" disabled={busy} onPress={() => onStatus(o, 'declined')} />
            <Btn style={{ flex: 1 }} title="Accept order" disabled={busy} onPress={() => onStatus(o, 'preparing')} />
          </View>
        </>
      ) : null}
      {o.status === 'preparing' ? <Btn title="Ready for dispatch" disabled={busy} onPress={() => onStatus(o, 'dispatch')} /> : null}
      {o.status === 'dispatch' ? <Btn title="Mark handed over" variant="ghost" disabled={busy} onPress={() => onStatus(o, 'handed_over')} /> : null}
      {o.status === 'handed_over' ? <Text style={{ color: '#b45309', fontSize: 12 }}>Handed over. You are paid when the customer confirms.</Text> : null}
    </Card>
  );
}

export default function Orders({ orders, busy, onStatus }) {
  const columns = [
    ['Incoming new', ['incoming']],
    ['Preparing', ['preparing']],
    ['Awaiting dispatch', ['dispatch', 'handed_over']],
  ];
  return columns.map(([title, statuses]) => {
    const list = orders.filter((o) => statuses.includes(o.status));
    return (
      <View key={title} style={{ gap: spacing.md }}>
        <Heading>{title} ({list.length})</Heading>
        {list.map((o) => <OrderCard key={o.reference} order={o} busy={busy} onStatus={onStatus} />)}
      </View>
    );
  });
}
