import { useEffect, useRef, useState } from 'react';
import { Share, View } from 'react-native';
import { Text } from './Text.jsx';
import { Btn, Card, ErrorBox, Field, errorMessage, naira, useStyles } from './ui.jsx';
import { newIdempotencyKey } from '../api/client.js';
import { lookupRecipient, sendMoney } from '../state/ledger.js';
import { fonts, spacing } from '../theme/tokens.js';

/**
 * Send money, native. Mirrors the web wallet (apps/web/src/pages/wallet.js):
 *   1. type an ID / @handle / email: the account owner's name appears under the box,
 *   2. "Review transfer" shows who will be paid and asks for a yes,
 *   3. the receipt. It never shows the sender's remaining balance (it is shared and screenshotted).
 * Money moves only in step 3's request, to the canonical KPT- id that was confirmed, with one idempotency key
 * per reviewed transfer so a retry after a dropped connection cannot debit twice.
 */
const CHECK_DELAY_MS = 450;

function formatWhen(iso) {
  const date = new Date(iso);
  const d = Number.isFinite(date.getTime()) ? date : new Date();
  try {
    return d.toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return d.toLocaleString();
  }
}

export default function SendMoney({ onClose, onSent }) {
  const { colors } = useStyles();
  const [step, setStep] = useState('form'); // form | confirm | done
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [check, setCheck] = useState({ state: 'idle', message: '' }); // idle | busy | ok | bad
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(null); // { owner, amount, key } for the transfer under review
  const [receipt, setReceipt] = useState(null);
  const seq = useRef(0);
  const timer = useRef(null);
  const checked = useRef({ query: '', owner: null });

  useEffect(() => () => clearTimeout(timer.current), []);

  /** Looks up who owns the ID in the box (reusing the last answer when the text has not changed). */
  async function runCheck(raw) {
    clearTimeout(timer.current);
    const query = raw.trim();
    if (!query) {
      seq.current += 1;
      checked.current = { query: '', owner: null };
      setCheck({ state: 'idle', message: '' });
      return null;
    }
    if (checked.current.owner && checked.current.query === query) return checked.current.owner;
    const id = seq.current + 1;
    seq.current = id;
    setCheck({ state: 'busy', message: 'Checking account…' });
    try {
      const owner = await lookupRecipient(query);
      if (id !== seq.current) return null; // the box changed while we were asking
      checked.current = { query, owner };
      setCheck({ state: 'ok', message: `✓ ${owner.full_name} (${owner.kapita_id})` });
      return owner;
    } catch (err) {
      if (id !== seq.current) return null;
      setCheck({ state: 'bad', message: errorMessage(err, 'Could not check this account. Try again.') });
      return null;
    }
  }

  function onChangeTo(text) {
    setTo(text);
    setError('');
    clearTimeout(timer.current);
    if (checked.current.query !== text.trim()) {
      seq.current += 1;
      checked.current = { query: '', owner: null };
      setCheck({ state: 'idle', message: '' });
    }
    if (text.trim().length >= 3) timer.current = setTimeout(() => runCheck(text), CHECK_DELAY_MS);
  }

  async function review() {
    setError('');
    const value = Number(amount);
    if (!to.trim()) { setError('Enter a Kapita ID, @handle or email.'); return; }
    if (!Number.isFinite(value) || value <= 0) { setError('Enter an amount greater than zero.'); return; }
    setBusy(true);
    const owner = await runCheck(to);
    setBusy(false);
    if (!owner) { setError('We could not find that account. Check the ID and try again.'); return; }
    setPending({ owner, amount: value, key: newIdempotencyKey() });
    setStep('confirm');
  }

  async function send() {
    if (!pending) return;
    setError('');
    setBusy(true);
    try {
      const result = await sendMoney(pending.owner.kapita_id, pending.amount, undefined, pending.key);
      setReceipt(result);
      setStep('done');
      onSent?.();
    } catch (err) {
      setError(errorMessage(err, 'Transfer failed. Check your connection and try again.'));
    } finally {
      setBusy(false);
    }
  }

  const checkColor = check.state === 'ok' ? colors.emeraldDark : check.state === 'bad' ? colors.danger : colors.muted;

  if (step === 'done' && receipt) {
    const rows = [
      ['To', receipt.recipient_name || 'Recipient'],
      ['Date', formatWhen(receipt.created_at)],
      ['Reference', receipt.reference],
      ['Status', 'Successful'],
      Number(receipt.fee) > 0 ? ['Transfer fee', naira(receipt.fee)] : null,
      receipt.total !== undefined ? ['Total debited', naira(receipt.total)] : null,
      // No balance row, on purpose: a receipt is shared and must not reveal what is left in the wallet.
    ].filter(Boolean);
    const shareText = ['theKapita transfer receipt', `Amount: ${naira(receipt.amount)}`, ...rows.map(([k, v]) => `${k}: ${v}`)].join('\n');
    return (
      <View style={{ gap: spacing.md }}>
        <View style={{ alignItems: 'center', gap: 4 }}>
          <Text style={{ fontSize: 40 }}>✅</Text>
          <Text style={{ color: colors.ink, fontFamily: fonts.heading, fontSize: 18, fontWeight: '700' }}>Transfer successful</Text>
          <Text style={{ color: colors.ink, fontFamily: fonts.heading, fontSize: 30, fontWeight: '800' }}>{naira(receipt.amount)}</Text>
        </View>
        <Card>
          {rows.map(([k, v]) => (
            <View key={k} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md }}>
              <Text style={{ color: colors.muted, fontSize: 13 }}>{k}</Text>
              <Text style={{ color: colors.ink, fontWeight: '600', fontSize: 13, flexShrink: 1, textAlign: 'right' }}>{v}</Text>
            </View>
          ))}
        </Card>
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          <Btn style={{ flex: 1 }} variant="ghost" title="Share" onPress={() => Share.share({ message: shareText }).catch(() => {})} />
          <Btn style={{ flex: 1 }} title="Done" onPress={onClose} />
        </View>
      </View>
    );
  }

  if (step === 'confirm' && pending) {
    const { owner } = pending;
    return (
      <View style={{ gap: spacing.md }}>
        <View style={{ alignItems: 'center', gap: 2 }}>
          <Text style={{ color: colors.muted, fontSize: 12, fontWeight: '600', letterSpacing: 0.5 }}>YOU ARE SENDING</Text>
          <Text style={{ color: colors.ink, fontFamily: fonts.heading, fontSize: 30, fontWeight: '800' }}>{naira(pending.amount)}</Text>
          <Text style={{ color: colors.muted, fontSize: 12, fontWeight: '600', letterSpacing: 0.5, marginTop: spacing.sm }}>TO</Text>
          <Text accessibilityRole="header" style={{ color: colors.ink, fontFamily: fonts.heading, fontSize: 22, fontWeight: '800', textAlign: 'center' }}>{owner.full_name}</Text>
          <Text style={{ color: colors.muted, fontSize: 13 }}>{[owner.handle ? `@${owner.handle}` : '', owner.kapita_id].filter(Boolean).join(' · ')}</Text>
        </View>
        <Text style={{ color: colors.muted, fontSize: 12, textAlign: 'center' }}>Check that this is the person you mean. Transfers cannot be undone.</Text>
        <ErrorBox message={error} />
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          <Btn style={{ flex: 1 }} variant="ghost" title="Back" disabled={busy} onPress={() => { setError(''); setStep('form'); }} />
          <Btn style={{ flex: 1 }} title={`Send ${naira(pending.amount)}`} busy={busy} onPress={send} />
        </View>
      </View>
    );
  }

  return (
    <View style={{ gap: spacing.md }}>
      <View>
        <Field label="Recipient" value={to} onChangeText={onChangeTo} onBlur={() => runCheck(to)} placeholder="Kapita ID, @handle or email"
          autoCapitalize="none" autoCorrect={false} />
        {check.message ? <Text accessibilityLiveRegion="polite" style={{ color: checkColor, fontSize: 13, fontWeight: '600', marginTop: 6 }}>{check.message}</Text> : null}
      </View>
      <Field label="Amount (₦)" value={amount} onChangeText={(t) => setAmount(t.replace(/[^0-9.]/g, ''))} keyboardType="decimal-pad" placeholder="0.00" />
      <ErrorBox message={error} />
      <Btn title="Review transfer" onPress={review} busy={busy} disabled={!to.trim() || !amount} />
    </View>
  );
}
