import { useEffect, useState } from 'react';
import { Switch, View } from 'react-native';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { Text } from '../Text.jsx';
import { Card, ErrorBox, Loading, useLoad, useStyles } from '../ui.jsx';
import { authorizedRequest } from '../../state/session.js';
import { getBiometricInfo, isPaymentAuthEnabled, setPaymentAuthEnabled, confirmPayment } from '../../state/biometric.js';
import { useWalletBalance } from '../../state/ledger.js';
import { fonts, spacing } from '../../theme/tokens.js';
import { money } from './format.js';

function Row({ label, value, hint }) {
  const { colors } = useStyles();
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: spacing.md }}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: colors.ink, fontWeight: '600', fontSize: 14 }}>{label}</Text>
        {hint ? <Text style={{ color: colors.muted, fontSize: 12 }}>{hint}</Text> : null}
      </View>
      <Text style={{ color: colors.ink, fontWeight: '800', fontSize: 14 }}>{value}</Text>
    </View>
  );
}

/** Security & limits tab: real limits from the server, plus an optional fingerprint check before money leaves. */
export default function SecurityLimits({ version }) {
  const { colors } = useStyles();
  const wallet = useWalletBalance({ maxAgeMs: Infinity });
  const limits = useLoad(() => authorizedRequest(ENDPOINTS.withdrawals.limits), [version]);
  const [bio, setBio] = useState({ available: false, label: 'Fingerprint' });
  const [on, setOn] = useState(false);

  useEffect(() => {
    Promise.all([getBiometricInfo(), isPaymentAuthEnabled()]).then(([info, enabled]) => { setBio(info); setOn(info.available && enabled); });
  }, []);

  async function toggle(next) {
    // Prove it is the owner before turning protection OFF (turning it on needs nothing).
    if (!next && !(await confirmPayment('Confirm to turn off payment protection'))) return;
    await setPaymentAuthEnabled(next);
    setOn(next);
  }

  const L = limits.data;
  return (
    <>
      <Card>
        <Text style={{ color: colors.ink, fontFamily: fonts.heading, fontSize: 17, fontWeight: '700' }}>Payment protection</Text>
        {bio.available ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: colors.ink, fontWeight: '600' }}>Confirm payments with {bio.label.toLowerCase()}</Text>
              <Text style={{ color: colors.muted, fontSize: 12 }}>Asked before every transfer and withdrawal, so a stranger holding your unlocked phone cannot move your money.</Text>
            </View>
            <Switch value={on} onValueChange={toggle} trackColor={{ true: colors.emerald }} accessibilityLabel="Confirm payments with biometrics" />
          </View>
        ) : (
          <Text style={{ color: colors.muted, fontSize: 13 }}>Set up a fingerprint or Face ID in your phone&apos;s settings to be able to confirm payments with it.</Text>
        )}
      </Card>

      <Card>
        <Text style={{ color: colors.ink, fontFamily: fonts.heading, fontSize: 17, fontWeight: '700' }}>Transfer fees &amp; limits</Text>
        {wallet.balance == null ? <Loading /> : (
          <>
            <Row label="Transfer fee" value={Number(wallet.transferFee) > 0 ? money(wallet.transferFee) : 'Free'} hint={wallet.freeTransfersPerDay ? `${wallet.freeTransfersPerDay} free transfers a day` : undefined} />
            <Row label="Daily limit" value={money(wallet.dailyLimit)} />
            <Row label="Monthly limit" value={money(wallet.monthlyLimit)} />
          </>
        )}
      </Card>

      <Card>
        <Text style={{ color: colors.ink, fontFamily: fonts.heading, fontSize: 17, fontWeight: '700' }}>Withdrawals{L ? ` · Tier ${L.kyc_tier}` : ''}</Text>
        {limits.loading ? <Loading /> : null}
        <ErrorBox message={limits.error} onRetry={limits.reload} />
        {L ? (
          <>
            <Row label="Per withdrawal" value={`${money(L.min_per_withdrawal)} – ${money(L.max_per_withdrawal)}`} />
            <Row label="Daily limit" value={money(L.daily_limit)} hint={`${money(L.remaining_today)} left today`} />
          </>
        ) : null}
      </Card>
    </>
  );
}
