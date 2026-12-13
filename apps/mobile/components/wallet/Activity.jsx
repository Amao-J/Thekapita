import { useState } from 'react';
import { View } from 'react-native';
import { Text } from '../Text.jsx';
import { Badge, Card, Empty, ErrorBox, Loading, Pills, useLoad, useStyles } from '../ui.jsx';
import { loadTransactions, loadWalletAnalytics } from '../../state/ledger.js';
import { fonts, spacing } from '../../theme/tokens.js';
import { formatTxDate, money } from './format.js';

/** Overview tab: this month's money in/out and the transaction list, both straight from the API. */
export default function Activity({ version }) {
  const { colors } = useStyles();
  const txs = useLoad(() => loadTransactions(30), [version]);
  const analytics = useLoad(() => loadWalletAnalytics(), [version]);
  const [filter, setFilter] = useState('all');

  const inflow = Number(analytics.data?.current_month_inflow) || 0;
  const outflow = Number(analytics.data?.current_month_outflow) || 0;
  const total = inflow + outflow;
  const inShare = total > 0 ? (inflow / total) * 100 : 50;

  const rows = (txs.data || []).filter((t) => filter === 'all' || (filter === 'in' ? t.kind === 'credit' : t.kind === 'debit'));

  return (
    <>
      <Card>
        <Text style={{ color: colors.muted, fontSize: 12, fontWeight: '700', letterSpacing: 0.5 }}>THIS MONTH</Text>
        {analytics.error ? <ErrorBox message={analytics.error} onRetry={analytics.reload} /> : (
          <>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <View>
                <Text style={{ color: colors.muted, fontSize: 12 }}>Money in</Text>
                <Text style={{ color: colors.emeraldDark, fontFamily: fonts.heading, fontSize: 18, fontWeight: '700' }}>{analytics.loading ? '…' : money(inflow)}</Text>
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={{ color: colors.muted, fontSize: 12 }}>Money out</Text>
                <Text style={{ color: colors.ink, fontFamily: fonts.heading, fontSize: 18, fontWeight: '700' }}>{analytics.loading ? '…' : money(outflow)}</Text>
              </View>
            </View>
            <View style={{ flexDirection: 'row', height: 8, borderRadius: 4, overflow: 'hidden', backgroundColor: colors.border }}>
              <View style={{ width: `${inShare}%`, backgroundColor: colors.emerald }} />
              <View style={{ width: `${100 - inShare}%`, backgroundColor: colors.ink }} />
            </View>
          </>
        )}
      </Card>

      <Text style={{ color: colors.ink, fontFamily: fonts.heading, fontSize: 20, fontWeight: '700' }}>Recent activity</Text>
      <Pills options={[{ value: 'all', label: 'All' }, { value: 'in', label: 'Money in' }, { value: 'out', label: 'Money out' }]} value={filter} onChange={setFilter} />
      <ErrorBox message={txs.error} onRetry={txs.reload} />
      {txs.loading ? <Loading /> : null}
      {!txs.loading && !txs.error && rows.length === 0 ? <Empty icon="🧾" title="No transactions yet" hint="Money you receive, send or spend shows up here." /> : null}
      {rows.map((t, i) => {
        const credit = t.kind === 'credit';
        return (
          // `id` is the ledger reference, which repeats (e.g. a bill payment and its refund), so it can't be the key on its own.
          <Card key={`${t.id}:${t.kind}:${t.created_at}:${i}`} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
            <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: credit ? colors.successSurface : colors.surface, borderWidth: 1, borderColor: credit ? colors.successBorder : colors.border, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ color: credit ? colors.emeraldDark : colors.ink, fontSize: 18, fontWeight: '800' }}>{credit ? '↙' : '↗'}</Text>
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text numberOfLines={1} style={{ color: colors.ink, fontWeight: '700', fontSize: 14 }}>{credit ? 'Received from ' : 'Sent to '}{t.counterparty}</Text>
              <Text style={{ color: colors.muted, fontSize: 12 }}>{formatTxDate(t.created_at)}</Text>
            </View>
            <View style={{ alignItems: 'flex-end', gap: 4 }}>
              <Text style={{ color: credit ? colors.emeraldDark : colors.ink, fontWeight: '800', fontSize: 14 }}>{credit ? '+' : '-'}{money(t.amount)}</Text>
              <Badge text={t.status === 'pending' ? 'Pending' : t.status === 'failed' ? 'Failed' : 'Successful'} tone={t.status === 'pending' ? 'warn' : t.status === 'failed' ? 'bad' : 'good'} />
            </View>
          </Card>
        );
      })}
    </>
  );
}
