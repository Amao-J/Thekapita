import { View } from 'react-native';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { Text } from './Text.jsx';
import { Badge, Card, Empty, ErrorBox, Loading, naira, useLoad, useStyles } from './ui.jsx';
import { authorizedRequest } from '../state/session.js';
import { spacing } from '../theme/tokens.js';

const TONE = { completed: 'good', cancelled: 'mute', requested: 'warn', assigned: 'warn', arrived: 'warn', in_progress: 'warn' };
const LABEL = { requested: 'Finding driver', assigned: 'Driver assigned', arrived: 'Driver arrived', in_progress: 'In progress', completed: 'Completed', cancelled: 'Cancelled' };

/** Your rides (GET /rides/), newest first. Tap one to follow it live. Replaces the old demo "tracking" screen. */
export default function MyRides({ version, onOpen }) {
  const { colors } = useStyles();
  const rides = useLoad(() => authorizedRequest(`${ENDPOINTS.rides.list}?limit=30`), [version]);
  if (rides.loading) return <Loading />;
  if (rides.error) return <ErrorBox message={rides.error} onRetry={rides.reload} />;
  if (!rides.data?.length) return <Empty icon="🚕" title="No rides yet" hint="Book a ride and you can follow it here, live." />;
  return rides.data.map((r) => (
    <Card key={r.reference} onPress={() => onOpen(r)}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md }}>
        <Text numberOfLines={1} style={{ color: colors.ink, fontWeight: '800', flex: 1 }}>{r.pickup} → {r.destination}</Text>
        <Text style={{ color: colors.ink, fontWeight: '800' }}>{naira(r.fare)}</Text>
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Badge text={LABEL[r.status] || r.status} tone={TONE[r.status] || 'mute'} />
        <Text style={{ color: colors.muted, fontSize: 12 }}>{r.reference}</Text>
      </View>
    </Card>
  ));
}
