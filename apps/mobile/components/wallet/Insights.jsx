import { View } from 'react-native';
import { Text } from '../Text.jsx';
import { Card, Empty, ErrorBox, Loading, useLoad, useStyles } from '../ui.jsx';
import { loadWalletAnalytics } from '../../state/ledger.js';
import { fonts, spacing } from '../../theme/tokens.js';
import { CHANNEL_ICON, money, monthLabel } from './format.js';

/** Analytics tab: this month's totals, a 6-month in/out chart and where the spending went. All from /wallet/analytics. */
export default function Insights({ version }) {
  const { colors } = useStyles();
  const { data, loading, error, reload } = useLoad(() => loadWalletAnalytics(), [version]);

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const inflow = Number(data.current_month_inflow) || 0;
  const outflow = Number(data.current_month_outflow) || 0;
  const net = inflow - outflow;
  const months = data.months || [];
  const peak = Math.max(1, ...months.flatMap((m) => [Number(m.inflow) || 0, Number(m.outflow) || 0]));
  const channels = data.channels || [];
  const spend = channels.reduce((sum, c) => sum + Number(c.amount), 0);
  const BAR_AREA = 110;
  const bar = (value, color) => <View style={{ width: 10, height: Math.max((Number(value) / peak) * BAR_AREA, Number(value) > 0 ? 3 : 0), backgroundColor: color, borderRadius: 3 }} />;

  return (
    <>
      <View style={{ flexDirection: 'row', gap: spacing.md }}>
        {[['Money in', money(inflow), colors.emeraldDark], ['Money out', money(outflow), colors.ink], ['Net', `${net < 0 ? '-' : ''}${money(Math.abs(net))}`, net < 0 ? colors.danger : colors.emeraldDark]].map(([label, value, color]) => (
          <Card key={label} style={{ flex: 1, padding: spacing.md }}>
            <Text style={{ color: colors.muted, fontSize: 11, fontWeight: '600' }}>{label}</Text>
            <Text adjustsFontSizeToFit numberOfLines={1} style={{ color, fontFamily: fonts.heading, fontSize: 15, fontWeight: '700' }}>{value}</Text>
            <Text style={{ color: colors.muted, fontSize: 10 }}>This month</Text>
          </Card>
        ))}
      </View>

      <Card>
        <Text style={{ color: colors.ink, fontFamily: fonts.heading, fontSize: 17, fontWeight: '700' }}>Last 6 months</Text>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', height: BAR_AREA + 22, marginTop: spacing.sm }}>
          {months.map((m, i) => (
            <View key={m.month} style={{ alignItems: 'center', gap: 6, opacity: i === months.length - 1 ? 1 : 0.75 }} accessibilityLabel={`${monthLabel(m.month)}: in ${money(m.inflow)}, out ${money(m.outflow)}`}>
              <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 3, height: BAR_AREA }}>
                {bar(m.inflow, colors.emerald)}
                {bar(m.outflow, colors.ink)}
              </View>
              <Text style={{ color: colors.muted, fontSize: 11, fontWeight: '600' }}>{monthLabel(m.month)}</Text>
            </View>
          ))}
        </View>
        <View style={{ flexDirection: 'row', gap: spacing.lg }}>
          <Text style={{ color: colors.muted, fontSize: 11 }}><Text style={{ color: colors.emerald }}>■</Text> Money in</Text>
          <Text style={{ color: colors.muted, fontSize: 11 }}><Text style={{ color: colors.ink }}>■</Text> Money out</Text>
        </View>
      </Card>

      <Text style={{ color: colors.ink, fontFamily: fonts.heading, fontSize: 20, fontWeight: '700' }}>Where it went this month</Text>
      {channels.length === 0 ? <Empty icon="📊" title="No spending yet this month" /> : channels.map((c) => (
        <Card key={c.key} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
          <Text style={{ fontSize: 24 }}>{CHANNEL_ICON[c.key] || '💳'}</Text>
          <View style={{ flex: 1 }}>
            <Text style={{ color: colors.ink, fontWeight: '700' }}>{c.label}</Text>
            <Text style={{ color: colors.muted, fontSize: 12 }}>{spend > 0 ? Math.round((Number(c.amount) / spend) * 100) : 0}% of this month&apos;s spend</Text>
          </View>
          <Text style={{ color: colors.ink, fontWeight: '800' }}>{money(c.amount)}</Text>
        </Card>
      ))}
    </>
  );
}
