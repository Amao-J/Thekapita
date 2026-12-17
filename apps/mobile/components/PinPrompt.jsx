import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Modal, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { Text } from './Text.jsx';
import { ApiError } from '../api/client.js';
import { useTheme } from '../theme/ThemeProvider.jsx';
import { registerPrompt, requestPrompt } from '../state/pinPrompt.js';
import { changePin, resetPin, setPin } from '../state/security.js';

const LEN = 4;
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'];

/**
 * Mounted once in the root layout. Shows the PIN pad for: confirming a payment, creating a PIN, changing it,
 * and resetting a forgotten one (with the account password). See state/security.js for who asks.
 */
export default function PinPrompt() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [req, setReq] = useState(null);
  const resolver = useRef(null);
  const [pin, setPinValue] = useState('');
  const [first, setFirst] = useState(null); // setup/change/reset: the first entry, waiting to be repeated
  const [secret, setSecret] = useState(''); // account password (setup/reset) or current PIN (change)
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => registerPrompt((request, resolve) => {
    resolver.current = resolve;
    setPinValue(''); setFirst(null); setSecret(''); setError(''); setBusy(false);
    setReq(request);
  }), []);

  const finish = useCallback((value) => {
    const r = resolver.current;
    resolver.current = null;
    setReq(null);
    r?.(value);
  }, []);

  const complete = useCallback(async (value) => {
    setError('');
    if (req.kind === 'confirm') {
      setBusy(true);
      try {
        finish(await req.verify(value));
      } catch (err) {
        setBusy(false);
        setPinValue('');
        if (err instanceof ApiError && err.code === 'pin_locked') { setError(err.message); setTimeout(() => finish(null), 2500); }
        else setError(err instanceof ApiError ? err.message : 'Could not verify your PIN.');
      }
      return;
    }
    if (!first) { setFirst(value); setPinValue(''); return; }
    if (first !== value) { setFirst(null); setPinValue(''); setError('The PINs did not match. Start again.'); return; }
    if (!secret) { setFirst(null); setPinValue(''); setError(req.kind === 'change' ? 'Enter your current PIN first.' : 'Enter your account password first.'); return; }
    setBusy(true);
    try {
      if (req.kind === 'setup') await setPin(value, secret);
      else if (req.kind === 'change') await changePin(secret, value);
      else await resetPin(secret, value);
      finish(true);
    } catch (err) {
      setBusy(false); setFirst(null); setPinValue('');
      setError(err instanceof ApiError ? err.message : 'Could not save your PIN.');
    }
  }, [req, first, secret, finish]);

  function press(k) {
    if (busy || !req) return;
    setError('');
    if (k === 'del') { setPinValue((v) => v.slice(0, -1)); return; }
    if (!k || pin.length >= LEN) return;
    const next = pin + k;
    setPinValue(next);
    if (next.length === LEN) complete(next);
  }

  if (!req) return null;
  const confirm = req.kind === 'confirm';
  const title = confirm ? 'Confirm payment'
    : first ? 'Repeat your PIN'
    : { setup: 'Create payment PIN', change: 'New payment PIN', reset: 'Reset payment PIN' }[req.kind];
  const text = confirm ? 'Enter your 4-digit payment PIN.'
    : first ? 'Enter the same 4 digits again.'
    : req.reason || { setup: 'Enter your account password, then choose a 4-digit PIN. Avoid 1234 or repeated digits.', change: 'Enter your current PIN, then choose a new one.', reset: 'Enter your account password, then choose a new PIN. This also turns off fingerprint payments.' }[req.kind];

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => finish(confirm ? null : false)}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.body}>{text}</Text>
          {!confirm && !first ? (
            <TextInput
              style={styles.input}
              value={secret}
              onChangeText={setSecret}
              secureTextEntry
              keyboardType={req.kind === 'change' ? 'number-pad' : 'default'}
              maxLength={req.kind === 'change' ? LEN : 128}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={req.kind === 'change' ? 'Current PIN' : 'Account password'}
              placeholderTextColor={colors.muted}
              accessibilityLabel={req.kind === 'change' ? 'Current PIN' : 'Account password'}
            />
          ) : null}
          <View style={styles.dots}>
            {Array.from({ length: LEN }, (_, i) => <View key={i} style={[styles.dot, i < pin.length && styles.dotOn]} />)}
          </View>
          {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : <View style={{ height: 20 }} />}
          <View style={styles.keys}>
            {KEYS.map((k, i) => (
              <Pressable key={i} disabled={!k} onPress={() => press(k)} style={[styles.key, !k && { opacity: 0 }]} accessibilityRole="button" accessibilityLabel={k === 'del' ? 'Delete' : k}>
                <Text style={styles.keyText}>{k === 'del' ? '⌫' : k}</Text>
              </Pressable>
            ))}
          </View>
          {confirm ? (
            <Pressable onPress={() => { finish(null); resetFromConfirm(); }} style={styles.link}><Text style={styles.linkText}>Forgot PIN?</Text></Pressable>
          ) : null}
          <Pressable onPress={() => finish(confirm ? null : false)} style={styles.link}><Text style={styles.linkText}>Cancel</Text></Pressable>
        </View>
      </View>
    </Modal>
  );
}

// "Forgot PIN?" closes the confirmation (the payment is cancelled, nothing was sent) and opens the reset flow.
function resetFromConfirm() {
  setTimeout(() => requestPrompt({ kind: 'reset' }), 300);
}

function createStyles(colors) {
  return StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: 'rgba(10,14,20,0.72)', justifyContent: 'center', padding: 20 },
    card: { backgroundColor: colors.card, borderRadius: 16, padding: 22, alignItems: 'center' },
    title: { fontSize: 19, fontWeight: '700', color: colors.ink, marginBottom: 6 },
    body: { fontSize: 13.5, lineHeight: 19, color: colors.muted, textAlign: 'center', marginBottom: 12 },
    input: { alignSelf: 'stretch', borderWidth: 1, borderColor: colors.border ?? '#c9ced6', borderRadius: 10, padding: 11, color: colors.ink, marginBottom: 8 },
    dots: { flexDirection: 'row', gap: 14, marginVertical: 12 },
    dot: { width: 14, height: 14, borderRadius: 7, borderWidth: 2, borderColor: colors.emerald },
    dotOn: { backgroundColor: colors.emerald },
    error: { color: colors.danger, fontSize: 13, textAlign: 'center', minHeight: 20 },
    keys: { flexDirection: 'row', flexWrap: 'wrap', alignSelf: 'stretch', justifyContent: 'space-between', rowGap: 10 },
    key: { width: '31%', paddingVertical: 14, borderRadius: 12, backgroundColor: colors.background, alignItems: 'center' },
    keyText: { fontSize: 22, fontWeight: '600', color: colors.ink },
    link: { padding: 10 },
    linkText: { color: colors.muted, fontSize: 13 },
  });
}
