import { useState } from 'react';
import { Alert, View } from 'react-native';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { Text } from '../Text.jsx';
import { Btn, Card, Empty, ErrorBox, Field, Loading, Sheet, errorMessage, useLoad, useStyles } from '../ui.jsx';
import { authorizedRequest } from '../../state/session.js';
import { spacing } from '../../theme/tokens.js';
import { useRecipientCheck } from './useRecipientCheck.js';

/** Recipients tab: people you pay often (GET/POST/DELETE /wallet/beneficiaries). Names come from the account owner. */
export default function Recipients({ version, onSend }) {
  const { colors } = useStyles();
  const list = useLoad(() => authorizedRequest(ENDPOINTS.wallet.beneficiaries), [version]);
  const [adding, setAdding] = useState(false);
  const [nickname, setNickname] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const r = useRecipientCheck();
  const owner = r.check.state === 'ok' ? r.check : null;

  function open() {
    r.change('');
    setNickname('');
    setError('');
    setAdding(true);
  }

  async function save() {
    setError('');
    setBusy(true);
    try {
      const found = await r.confirmNow();
      if (!found) { setError('We could not find that account. Check the ID and try again.'); return; }
      await authorizedRequest(ENDPOINTS.wallet.beneficiaries, {
        method: 'POST',
        body: { name: (nickname.trim() || found.full_name).slice(0, 80), recipient: found.kapita_id },
      });
      setAdding(false);
      list.reload();
    } catch (err) {
      setError(errorMessage(err, 'Could not save this recipient.'));
    } finally {
      setBusy(false);
    }
  }

  function remove(b) {
    Alert.alert('Remove recipient?', `${b.full_name} will be removed from your saved recipients. Their account is not affected.`, [
      { text: 'Keep', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: async () => {
        try { await authorizedRequest(`${ENDPOINTS.wallet.beneficiaries}/${b.id}`, { method: 'DELETE' }); list.reload(); }
        catch (err) { Alert.alert('Could not remove', errorMessage(err)); }
      } },
    ]);
  }

  const checkColor = r.check.state === 'ok' ? colors.emeraldDark : r.check.state === 'bad' ? colors.danger : colors.muted;
  return (
    <>
      <Btn title="+ Add recipient" onPress={open} />
      {list.loading ? <Loading /> : null}
      <ErrorBox message={list.error} onRetry={list.reload} />
      {!list.loading && !list.error && !list.data?.length ? <Empty icon="👥" title="No saved recipients" hint="Save the people you pay often and send to them in two taps." /> : null}
      {(list.data || []).map((b) => (
        <Card key={b.id}>
          <Text style={{ color: colors.ink, fontWeight: '800', fontSize: 15 }}>{b.full_name}</Text>
          <Text style={{ color: colors.muted, fontSize: 13 }}>{[b.handle ? `@${String(b.handle).replace(/^@/, '')}` : '', b.kapita_id].filter(Boolean).join(' · ')}</Text>
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <Btn style={{ flex: 1 }} title="Send money" onPress={() => onSend(b.kapita_id)} />
            <Btn style={{ flex: 1 }} variant="danger" title="Remove" onPress={() => remove(b)} />
          </View>
        </Card>
      ))}
      <Sheet visible={adding} title="Add recipient" onClose={() => setAdding(false)} footer={<Btn title="Save recipient" onPress={save} busy={busy} disabled={!r.text.trim()} />}>
        <View>
          <Field label="theKapita ID or @handle" value={r.text} onChangeText={r.change} onBlur={r.confirmNow} placeholder="KPT-123ABC or @handle" autoCapitalize="none" autoCorrect={false} />
          {r.check.message ? <Text accessibilityLiveRegion="polite" style={{ color: checkColor, fontSize: 13, fontWeight: '600', marginTop: 6 }}>{r.check.message}</Text> : null}
        </View>
        <Field label="Nickname (optional)" value={nickname} onChangeText={setNickname} placeholder={owner ? 'Defaults to their name' : ''} maxLength={80} />
        <ErrorBox message={error} />
      </Sheet>
    </>
  );
}
