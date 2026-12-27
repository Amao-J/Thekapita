import { useState } from 'react';
import { Alert } from 'react-native';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { authorizedRequest } from '../state/session.js';
import { withPin, PIN_CANCELLED } from '../state/security.js';
import { Text } from './Text.jsx';
import { Btn, Card, Empty, ErrorBox, Loading, errorMessage, naira, useLoad, useStyles } from './ui.jsx';

const when = (iso) => new Date(iso).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' });

export default function ScheduledList() {
  const { colors } = useStyles();
  const list = useLoad(() => authorizedRequest(ENDPOINTS.bills.schedules), []);
  const [busy, setBusy] = useState(false);

  async function run(call) {
    setBusy(true);
    try {
      await call();
    } catch (err) {
      if (err?.code !== PIN_CANCELLED) Alert.alert('Could not update', errorMessage(err));
    } finally {
      setBusy(false);
      list.reload();
    }
  }
  const pause = (s) => run(() => authorizedRequest(ENDPOINTS.bills.schedulePause(s.id), { method: 'POST' }));
  const resume = (s) => run(() => withPin((headers) =>
    authorizedRequest(ENDPOINTS.bills.scheduleResume(s.id), { method: 'POST', headers })));
  const remove = (s) => Alert.alert('Delete scheduled payment?', s.item_name || s.biller_name, [
    { text: 'Keep', style: 'cancel' },
    { text: 'Delete', style: 'destructive', onPress: () => run(() => authorizedRequest(ENDPOINTS.bills.schedule(s.id), { method: 'DELETE' })) },
  ]);

  if (list.loading) return <Loading />;
  if (list.error) return <ErrorBox message={list.error} onRetry={list.reload} />;
  if (!list.data?.length) return <Empty icon="🗓️" title="No scheduled payments" hint="Choose Once, Daily, Weekly or Monthly when paying a bill." />;
  return list.data.map((s) => (
    <Card key={s.id}>
      <Text style={{ color: colors.ink, fontWeight: '800' }}>{s.item_name || s.biller_name} · {naira(s.amount + s.fee)}</Text>
      <Text style={{ color: colors.muted, fontSize: 13 }}>
        {s.customer_id} · {s.frequency_label} · {s.status === 'active' ? `Next: ${when(s.next_run_at)}` : s.status_label}
      </Text>
      {s.last_error ? <Text style={{ color: colors.danger, fontSize: 13 }}>Last attempt: {s.last_error}</Text> : null}
      {s.status === 'active' ? <Btn title="Pause" variant="ghost" onPress={() => pause(s)} disabled={busy} /> : null}
      {s.status === 'paused' ? <Btn title="Resume" variant="ghost" onPress={() => resume(s)} disabled={busy} /> : null}
      <Btn title="Delete" variant="ghost" onPress={() => remove(s)} disabled={busy} />
    </Card>
  ));
}
