import { useState } from 'react';
import { View } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { Text } from '../Text.jsx';
import { Btn, ErrorBox, Field, Pills, errorMessage, naira, useStyles } from '../ui.jsx';
import { startFunding, verifyFunding } from '../../state/ledger.js';
import { fonts, spacing } from '../../theme/tokens.js';

const CHANNELS = [
  { value: 'card', label: 'Card' },
  { value: 'bank_transfer', label: 'Bank transfer' },
  { value: 'ussd', label: 'USSD' },
];

/**
 * Add money. Same as the website: the server records the request and returns a hosted checkout link; the wallet is
 * credited only after the payment provider confirms it, which we ask the server to check when checkout closes.
 * (If the confirmation is slow, the Wallet screen re-checks pending top-ups every time it opens.)
 */
export default function AddMoney({ onClose, onChanged }) {
  const { colors } = useStyles();
  const [amount, setAmount] = useState('');
  const [channel, setChannel] = useState('card');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reference, setReference] = useState('');
  const [result, setResult] = useState(null); // { kind: confirmed | pending | failed | unavailable, message }

  async function check(ref) {
    setBusy(true);
    setError('');
    try {
      const r = await verifyFunding(ref);
      if (r.status === 'confirmed') {
        setResult({ kind: 'confirmed', message: `${naira(amount)} has been added to your wallet.` });
        onChanged?.();
      } else if (r.status === 'failed') {
        setResult({ kind: 'failed', message: `We could not confirm this payment. If you were charged, contact support and quote reference ${ref}.` });
      } else {
        setResult({ kind: 'pending', message: 'Your payment is still being confirmed. Your balance updates automatically as soon as it is.' });
      }
    } catch {
      // The provider can lag a little; the wallet screen re-checks pending top-ups on its own.
      setResult({ kind: 'pending', message: 'We could not confirm your payment yet. If it succeeded, your balance will update shortly.' });
    } finally {
      setBusy(false);
    }
  }

  async function start() {
    setError('');
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) { setError('Enter an amount greater than zero.'); return; }
    setBusy(true);
    try {
      const res = await startFunding(value, channel);
      if (!res.payment_link) {
        setResult({ kind: 'unavailable', message: res.message || 'Adding money is not available right now. Please try again later.' });
        return;
      }
      setReference(res.reference);
      await WebBrowser.openBrowserAsync(res.payment_link); // resolves when the person closes the checkout
      await check(res.reference);
    } catch (err) {
      setError(errorMessage(err, 'Could not start your payment. You have not been charged.'));
    } finally {
      setBusy(false);
    }
  }

  if (result) {
    const icon = { confirmed: '✅', pending: '⏳', failed: '⚠️', unavailable: 'ℹ️' }[result.kind];
    return (
      <View style={{ gap: spacing.md, alignItems: 'center' }}>
        <Text style={{ fontSize: 40 }}>{icon}</Text>
        <Text style={{ color: colors.ink, fontFamily: fonts.heading, fontSize: 18, fontWeight: '700', textAlign: 'center' }}>
          {{ confirmed: 'Money added', pending: 'Payment processing', failed: 'Payment not confirmed', unavailable: 'Not available' }[result.kind]}
        </Text>
        <Text style={{ color: colors.muted, textAlign: 'center' }}>{result.message}</Text>
        {reference && result.kind !== 'unavailable' ? <Text style={{ color: colors.muted, fontSize: 12 }}>Reference {reference}</Text> : null}
        {result.kind === 'pending' ? <Btn style={{ alignSelf: 'stretch' }} variant="ghost" title="Check again" busy={busy} onPress={() => check(reference)} /> : null}
        <Btn style={{ alignSelf: 'stretch' }} title="Done" onPress={onClose} />
      </View>
    );
  }

  return (
    <View style={{ gap: spacing.md }}>
      <Field label="Amount (₦)" value={amount} onChangeText={(t) => setAmount(t.replace(/[^0-9.]/g, ''))} keyboardType="decimal-pad" placeholder="e.g. 5000" />
      <Text style={{ color: colors.ink, fontWeight: '600', fontSize: 12 }}>Pay with</Text>
      <Pills options={CHANNELS} value={channel} onChange={setChannel} />
      <Text style={{ color: colors.muted, fontSize: 12 }}>You will finish paying on a secure payment page. Close it when you are done and we will confirm your payment.</Text>
      <ErrorBox message={error} />
      <Btn title="Continue to secure payment" onPress={start} busy={busy} disabled={!amount} />
    </View>
  );
}
