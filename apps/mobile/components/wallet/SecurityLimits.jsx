import { useCallback, useEffect, useState } from 'react';
import { Switch, View } from 'react-native';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { Text } from '../Text.jsx';
import { Btn, Card, ErrorBox, Loading, useLoad, useStyles } from '../ui.jsx';
import { authorizedRequest } from '../../state/session.js';
import { getBiometricInfo } from '../../state/biometric.js';
import { disableBiometricConfirm, enableBiometricConfirm, getSecurityStatus, isBiometricConfirmOn, openPinChange, openPinReset, openPinSetup } from '../../state/security.js';
import { requestPrompt } from '../../state/pinPrompt.js';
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
  const [sec, setSec] = useState(null); // {pin_set, ...} from the server
  const [msg, setMsg] = useState('');

  const loadSecurity = useCallback(async () => {
    try { setSec(await getSecurityStatus()); } catch { setSec(null); }
    setOn(await isBiometricConfirmOn());
  }, []);

  useEffect(() => {
    getBiometricInfo().then(setBio);
    loadSecurity();
  }, [loadSecurity]);

  const after = (p) => p.then(() => loadSecurity());

  async function toggleBiometric(next) {
    setMsg('');
    try {
      if (next) {
        // Enrolling needs the PIN: reuse the confirm pad, but keep the typed PIN instead of trading it for a token.
        const pin = await requestPrompt({ kind: 'confirm', verify: async (p) => p });
        if (!pin) return;
        if (await enableBiometricConfirm(pin)) setOn(true);
      } else {
        await disableBiometricConfirm();
        setOn(false);
      }
    } catch (err) {
      setMsg(err?.message || 'Could not change that setting.');
    }
  }

  const L = limits.data;
  return (
    <>
      <Card>
        <Text style={{ color: colors.ink, fontFamily: fonts.heading, fontSize: 17, fontWeight: '700' }}>Payment PIN</Text>
        <Text style={{ color: colors.muted, fontSize: 13 }}>Confirm every transfer, withdrawal, bill and order with a 4-digit PIN{bio.available ? ` or ${bio.label.toLowerCase()}` : ''}. A stranger holding your unlocked phone cannot move your money.</Text>
        {sec == null ? <Loading /> : (
          <>
            <Row label="PIN" value={sec.pin_set ? 'On' : 'Not set'} hint={sec.locked_until ? 'Locked for a while after too many wrong tries' : undefined} />
            {!sec.pin_set ? <Btn title="Create PIN" onPress={() => after(openPinSetup())} /> : (
              <>
                <Btn title="Change PIN" variant="secondary" onPress={() => after(openPinChange())} />
                <Btn title="Forgot PIN? Reset with password" variant="secondary" onPress={() => after(openPinReset())} />
                {bio.available ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: colors.ink, fontWeight: '600' }}>Use {bio.label.toLowerCase()} instead of the PIN</Text>
                      <Text style={{ color: colors.muted, fontSize: 12 }}>The PIN is still the fallback.</Text>
                    </View>
                    <Switch value={on} onValueChange={toggleBiometric} trackColor={{ true: colors.emerald }} accessibilityLabel="Confirm payments with biometrics" />
                  </View>
                ) : null}
              </>
            )}
          </>
        )}
        {msg ? <Text style={{ color: colors.danger, fontSize: 13 }}>{msg}</Text> : null}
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
