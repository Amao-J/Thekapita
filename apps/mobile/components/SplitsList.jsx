import { useState } from 'react';
import { Alert, View } from 'react-native';
import { Text } from './Text.jsx';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { authorizedRequest } from '../state/session.js';
import { withPin, PIN_CANCELLED } from '../state/security.js';
import { refreshBalanceQuietly } from '../state/ledger.js';
import { Badge, Btn, Card, Empty, ErrorBox, Loading, errorMessage, naira, useLoad, useStyles } from './ui.jsx';
import { ApiError } from '../api/client.js';
import { spacing } from '../theme/tokens.js';

/**
 * Bill splits you are part of (same API as apps/web/src/pages/splitBills.js). Paying your share or covering everyone's
 * moves wallet money, so those two go through withPin: the payment PIN pad (or fingerprint) opens first.
 */
const tone = (s) => (['paid', 'funded'].includes(s) ? 'good' : ['declined', 'refunded'].includes(s) ? 'bad' : 'warn');

export default function SplitsList() {
  const { colors } = useStyles();
  const list = useLoad(() => authorizedRequest(ENDPOINTS.splits.mine), []);
  const [busy, setBusy] = useState('');

  async function act(split, kind) {
    const paths = { pay: ENDPOINTS.splits.contribute, cover: ENDPOINTS.splits.cover, decline: ENDPOINTS.splits.decline, takeBack: ENDPOINTS.splits.takeBack, cancel: ENDPOINTS.splits.cancel };
    setBusy(`${split.reference}:${kind}`);
    try {
      const needsPin = kind === 'pay' || kind === 'cover';
      const call = (headers) => authorizedRequest(paths[kind](split.reference), { method: 'POST', headers });
      await (needsPin ? withPin(call) : call({}));
      refreshBalanceQuietly();
      list.reload();
    } catch (err) {
      if (!(err instanceof ApiError && err.code === PIN_CANCELLED)) Alert.alert('Could not complete that', errorMessage(err));
    } finally {
      setBusy('');
    }
  }

  const confirmThen = (title, body, fn) => Alert.alert(title, body, [{ text: 'Not now', style: 'cancel' }, { text: 'Yes', onPress: fn }]);

  if (list.loading && !list.data) return <Loading />;
  const rows = Array.isArray(list.data) ? list.data : list.data?.splits || [];
  return (
    <>
      <ErrorBox message={list.error} onRetry={list.reload} />
      {!list.loading && !rows.length ? <Empty icon="🤝" title="No bill splits yet" hint="Start one from the web app; when someone invites you, your share shows up here." /> : null}
      {rows.map((s) => {
        const open = s.status === 'open';
        const mineOwed = s.my_share != null && s.my_status === 'invited';
        const unpaid = (s.shares || []).filter((x) => x.status !== 'funded').length;
        return (
          <Card key={s.reference}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm }}>
              <Text style={{ color: colors.ink, fontWeight: '700', flex: 1 }} numberOfLines={2}>{s.title || s.item_name || 'Bill split'}</Text>
              <Badge text={s.status_label} tone={tone(s.status)} />
            </View>
            <Text style={{ color: colors.muted, fontSize: 13 }}>
              {s.biller_name} · {naira(s.total)} total · organised by {s.is_organizer ? 'you' : s.organizer_name}
            </Text>
            {(s.shares || []).map((sh, i) => (
              <View key={i} style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text style={{ color: colors.ink, fontSize: 13 }}>{sh.is_me ? 'You' : sh.name}{sh.covered ? ' (covered)' : ''}</Text>
                <Text style={{ color: colors.muted, fontSize: 13 }}>{naira(sh.amount)} · {sh.status_label}</Text>
              </View>
            ))}
            {open && mineOwed ? <Btn title={`Pay my share · ${naira(s.my_share)}`} busy={busy === `${s.reference}:pay`} onPress={() => act(s, 'pay')} /> : null}
            {open && s.is_organizer && unpaid > 0 ? (
              <Btn title="Cover everyone's unpaid shares" variant="ghost" busy={busy === `${s.reference}:cover`}
                onPress={() => confirmThen('Cover the rest?', 'You will pay every unpaid share from your wallet.', () => act(s, 'cover'))} />
            ) : null}
            {open && mineOwed && !s.is_organizer ? (
              <Btn title="Decline" variant="ghost" busy={busy === `${s.reference}:decline`}
                onPress={() => confirmThen('Decline this split?', 'You will not be charged.', () => act(s, 'decline'))} />
            ) : null}
            {open && s.my_status === 'funded' && (s.shares || []).some((x) => x.is_me && !x.covered) ? (
              <Btn title="Take my share back" variant="ghost" busy={busy === `${s.reference}:takeBack`} onPress={() => act(s, 'takeBack')} />
            ) : null}
            {open && s.is_organizer ? (
              <Btn title="Cancel split" variant="danger" busy={busy === `${s.reference}:cancel`}
                onPress={() => confirmThen('Cancel this split?', 'Anyone who already paid is refunded.', () => act(s, 'cancel'))} />
            ) : null}
          </Card>
        );
      })}
    </>
  );
}
