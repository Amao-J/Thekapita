import { useEffect, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { Text } from '../Text.jsx';
import { Btn, Card, ErrorBox, Field, Loading, errorMessage, useStyles } from '../ui.jsx';
import { newIdempotencyKey } from '../../api/client.js';
import { authorizedRequest } from '../../state/session.js';
import { refreshBalanceQuietly } from '../../state/ledger.js';
import { confirmPayment } from '../../state/biometric.js';
import { fonts, spacing } from '../../theme/tokens.js';
import { money } from './format.js';

/**
 * Withdraw to a bank account: the website's flow (apps/web/src/pages/withdraw.js), native.
 *   pick bank + 10-digit account -> the account holder's name appears -> amount -> review the fees (server quote)
 *   -> confirm (one idempotency key, so a double tap or retry cannot withdraw twice) -> result, polling while pending.
 * Limits and fees are the server's; the app only displays them.
 */
const FEE_RATE_LABEL = '1.5%';
const POLL_MS = 4000;
const POLL_TRIES = 6;

function Row({ label, value, strong }) {
  const { colors } = useStyles();
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md }}>
      <Text style={{ color: strong ? colors.ink : colors.muted, fontWeight: strong ? '800' : '500', fontSize: 14 }}>{label}</Text>
      <Text style={{ color: colors.ink, fontWeight: strong ? '800' : '600', fontSize: strong ? 16 : 14 }}>{value}</Text>
    </View>
  );
}

export default function Withdraw({ onClose }) {
  const { colors } = useStyles();
  const [phase, setPhase] = useState('loading'); // loading | form | review | result
  const [banks, setBanks] = useState([]);
  const [limits, setLimits] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [bank, setBank] = useState(null);
  const [bankOpen, setBankOpen] = useState(false);
  const [bankQuery, setBankQuery] = useState('');
  const [account, setAccount] = useState('');
  const [amount, setAmount] = useState('');
  const [holder, setHolder] = useState({ state: 'idle', text: '' }); // idle | busy | ok | bad
  const [quote, setQuote] = useState(null);
  const [result, setResult] = useState(null);
  const key = useRef(null);
  const lookup = useRef(0);
  const alive = useRef(true);

  useEffect(() => () => { alive.current = false; }, []);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const [b, l] = await Promise.all([authorizedRequest(ENDPOINTS.withdrawals.banks), authorizedRequest(ENDPOINTS.withdrawals.limits)]);
        if (!live) return;
        setBanks(b); setLimits(l); setPhase('form');
      } catch (err) {
        if (live) { setError(errorMessage(err, 'Withdrawals are unavailable right now.')); setPhase('form'); }
      }
    })();
    return () => { live = false; };
  }, []);

  // Show the account holder's name as soon as the bank and a full 10-digit number are in.
  useEffect(() => {
    const ticket = (lookup.current += 1);
    setQuote(null);
    if (!/^\d{10}$/.test(account)) { setHolder({ state: 'idle', text: '' }); return undefined; }
    if (!bank) { setHolder({ state: 'idle', text: 'Choose your bank to verify this account.' }); return undefined; }
    setHolder({ state: 'busy', text: 'Checking account…' });
    authorizedRequest(ENDPOINTS.withdrawals.resolve, { method: 'POST', body: { bank_code: bank.code, account_number: account } })
      .then((found) => { if (ticket === lookup.current) setHolder({ state: 'ok', text: found.account_name }); })
      .catch((err) => { if (ticket === lookup.current) setHolder({ state: 'bad', text: errorMessage(err, 'Could not verify this account.') }); });
    return undefined;
  }, [bank, account]);

  const matches = banks.filter((b) => b.name.toLowerCase().includes(bankQuery.trim().toLowerCase())).slice(0, 8);

  async function review() {
    setError('');
    setBusy(true);
    try {
      const q = await authorizedRequest(ENDPOINTS.withdrawals.quote, {
        method: 'POST', body: { bank_code: bank.code, account_number: account, amount: Number(amount) },
      });
      key.current = newIdempotencyKey();
      setQuote(q);
      setPhase('review');
    } catch (err) {
      setError(errorMessage(err, 'Could not check that account.'));
    } finally {
      setBusy(false);
    }
  }

  function pollUntilSettled(reference, tries = POLL_TRIES) {
    if (tries <= 0) return;
    setTimeout(async () => {
      if (!alive.current) return; // the sheet was closed
      try {
        const w = await authorizedRequest(ENDPOINTS.withdrawals.withdrawal(reference));
        if (w.status !== 'pending') {
          refreshBalanceQuietly();
          if (alive.current) setResult(w);
          return;
        }
      } catch {
        // keep trying; the server's reconcile job settles it either way
      }
      pollUntilSettled(reference, tries - 1);
    }, POLL_MS);
  }

  async function confirm() {
    setError('');
    if (!(await confirmPayment(`Confirm withdrawing ${money(quote.amount)}`))) { setError('Withdrawal not confirmed.'); return; }
    setBusy(true);
    try {
      const w = await authorizedRequest(ENDPOINTS.withdrawals.create, {
        method: 'POST',
        headers: { 'Idempotency-Key': key.current }, // the same key on every retry of this confirmation
        body: { bank_code: bank.code, account_number: account, amount: Number(amount), expected_total: quote.total },
      });
      refreshBalanceQuietly();
      setResult(w);
      setPhase('result');
      if (w.status === 'pending') pollUntilSettled(w.reference);
    } catch (err) {
      if (err?.status === 409) { setError(err.message); setPhase('form'); } // the fee moved since the quote: ask again
      else { setError(errorMessage(err, 'Could not start the withdrawal.')); refreshBalanceQuietly(); }
    } finally {
      setBusy(false);
    }
  }

  if (phase === 'loading') return <Loading />;

  if (phase === 'result' && result) {
    const done = result.status === 'successful';
    const failed = result.status === 'failed';
    return (
      <View style={{ gap: spacing.md, alignItems: 'center' }}>
        <Text style={{ fontSize: 40 }}>{done ? '✅' : failed ? '⚠️' : '⏳'}</Text>
        <Text style={{ color: colors.ink, fontFamily: fonts.heading, fontSize: 18, fontWeight: '700' }}>{done ? 'Withdrawal sent' : failed ? 'Withdrawal failed' : 'Withdrawal processing'}</Text>
        <Text style={{ color: colors.muted, textAlign: 'center' }}>
          {done ? `${money(result.amount)} is on its way to ${result.account_name}.`
            : failed ? 'The transfer did not go through and your wallet has been refunded in full.'
              : `Your ${money(result.amount)} transfer to ${result.account_name} is being processed. This usually takes a few minutes.`}
        </Text>
        <Text style={{ color: colors.muted, fontSize: 12 }}>Reference {result.reference}</Text>
        <Btn style={{ alignSelf: 'stretch' }} title="Done" onPress={onClose} />
      </View>
    );
  }

  if (phase === 'review' && quote) {
    return (
      <View style={{ gap: spacing.md }}>
        <Card>
          <Text style={{ color: colors.ink, fontFamily: fonts.heading, fontSize: 18, fontWeight: '700' }}>{quote.account_name}</Text>
          <Text style={{ color: colors.muted, fontSize: 13 }}>{quote.bank_name} · {quote.account_number}</Text>
        </Card>
        <Row label="You receive" value={money(quote.amount)} />
        <Row label={`Service fee (${FEE_RATE_LABEL})`} value={money(quote.platform_fee)} />
        <Row label="Bank transfer fee" value={money(quote.flw_fee)} />
        <Row label="Total from your wallet" value={money(quote.total)} strong />
        <Text style={{ color: colors.muted, fontSize: 12, textAlign: 'center' }}>Check the account name. Withdrawals cannot be undone.</Text>
        <ErrorBox message={error} />
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          <Btn style={{ flex: 1 }} variant="ghost" title="Back" disabled={busy} onPress={() => { setError(''); setPhase('form'); }} />
          <Btn style={{ flex: 1 }} title={`Withdraw ${money(quote.amount)}`} busy={busy} onPress={confirm} />
        </View>
      </View>
    );
  }

  const holderColor = holder.state === 'ok' ? colors.emeraldDark : holder.state === 'bad' ? colors.danger : colors.muted;
  const ready = bank && holder.state === 'ok' && Number(amount) > 0;
  return (
    <View style={{ gap: spacing.md }}>
      <View>
        <Text style={{ color: colors.ink, fontSize: 12, fontWeight: '600', marginBottom: 4 }}>Bank</Text>
        <Pressable accessibilityRole="button" onPress={() => setBankOpen((o) => !o)}
          style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 12, backgroundColor: colors.field, paddingHorizontal: 14, paddingVertical: 12 }}>
          <Text style={{ color: bank ? colors.ink : colors.muted, fontSize: 14 }}>{bank ? bank.name : 'Choose your bank'}</Text>
        </Pressable>
        {bankOpen ? (
          <View style={{ marginTop: spacing.sm, gap: spacing.sm }}>
            <Field placeholder="Search banks" value={bankQuery} onChangeText={setBankQuery} autoCapitalize="none" />
            {matches.map((b) => (
              <Pressable key={b.code} accessibilityRole="button" onPress={() => { setBank(b); setBankOpen(false); setBankQuery(''); }}
                style={{ paddingVertical: 10, paddingHorizontal: 12, borderRadius: 10, backgroundColor: colors.surface }}>
                <Text style={{ color: colors.ink, fontSize: 14 }}>{b.name}</Text>
              </Pressable>
            ))}
            {!matches.length ? <Text style={{ color: colors.muted, fontSize: 13 }}>No bank matches that search.</Text> : null}
          </View>
        ) : null}
      </View>
      <View>
        <Field label="Account number" value={account} onChangeText={(t) => setAccount(t.replace(/\D/g, '').slice(0, 10))} keyboardType="number-pad" placeholder="10-digit account number" maxLength={10} />
        {holder.text ? <Text accessibilityLiveRegion="polite" style={{ color: holderColor, fontWeight: '600', fontSize: 14, marginTop: 6 }}>{holder.text}</Text> : null}
      </View>
      <View>
        <Field label="Amount to receive (₦)" value={amount} onChangeText={(t) => setAmount(t.replace(/[^0-9.]/g, ''))} keyboardType="decimal-pad" placeholder="0.00" />
        {limits ? (
          <Text style={{ color: colors.muted, fontSize: 12, marginTop: 6 }}>
            Tier {limits.kyc_tier}: {money(limits.min_per_withdrawal)} – {money(limits.max_per_withdrawal)} per withdrawal; {money(limits.daily_limit)} daily limit ({money(limits.remaining_today)} left today). A {FEE_RATE_LABEL} fee plus the bank transfer fee is added.
          </Text>
        ) : null}
      </View>
      <ErrorBox message={error} />
      <Btn title="Review withdrawal" onPress={review} busy={busy} disabled={!ready || !limits} />
    </View>
  );
}
