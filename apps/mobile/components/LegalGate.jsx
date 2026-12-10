import { useMemo, useState } from 'react';
import * as WebBrowser from 'expo-web-browser';
import { ActivityIndicator, Modal, Pressable, StyleSheet, View } from 'react-native';
import { Text } from './Text.jsx';
import { acceptLegal, logout } from '../state/session.js';
import { ApiError } from '../api/client.js';
import { useTheme } from '../theme/ThemeProvider.jsx';

/**
 * Blocking Terms of Service / Privacy Policy prompt. Rendered by the root layout whenever the signed-in
 * user hasn't accepted the CURRENT versions. Can't be dismissed (Android back is a no-op) except by signing out.
 */
export default function LegalGate({ legal }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const open = (url) => /^https?:\/\//.test(url || '') && WebBrowser.openBrowserAsync(url).catch(() => {});

  const accept = async () => {
    setBusy(true);
    setError('');
    try {
      await acceptLegal(legal);
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 409
          ? 'We updated these documents. Please review them and agree again.'
          : e instanceof ApiError ? e.message : 'Could not save your agreement. Check your connection and try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible animationType="fade" transparent onRequestClose={() => {}}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <Text style={styles.title}>Terms of Service & Privacy Policy</Text>
          <Text style={styles.body}>To keep using theKapita, please review and agree to our Terms of Service and Privacy Policy.</Text>
          <Pressable style={styles.row} onPress={() => setChecked((v) => !v)} accessibilityRole="checkbox" accessibilityState={{ checked }}>
            <View style={[styles.box, checked && styles.boxOn]}>{checked ? <Text style={styles.tick}>✓</Text> : null}</View>
            <Text style={styles.rowText}>
              I have read and agree to the{' '}
              <Text style={styles.link} onPress={() => open(legal.terms_url)}>Terms of Service</Text>
              {' '}and{' '}
              <Text style={styles.link} onPress={() => open(legal.privacy_url)}>Privacy Policy</Text>
            </Text>
          </Pressable>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <Pressable style={[styles.go, (!checked || busy) && styles.goOff]} disabled={!checked || busy} onPress={accept}>
            {busy ? <ActivityIndicator color={colors.onPrimary} /> : <Text style={styles.goText}>Agree and continue</Text>}
          </Pressable>
          <Pressable onPress={() => logout()} style={styles.out}><Text style={styles.outText}>Sign out instead</Text></Pressable>
        </View>
      </View>
    </Modal>
  );
}

function createStyles(colors) {
  return StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(10,14,20,0.72)', justifyContent: 'center', padding: 20 },
  card: { backgroundColor: colors.card, borderRadius: 16, padding: 22 },
  title: { fontSize: 20, fontWeight: '700', marginBottom: 8, color: colors.ink },
  body: { fontSize: 14, lineHeight: 20, color: colors.muted, marginBottom: 14 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginVertical: 12 },
  box: { width: 22, height: 22, borderRadius: 5, borderWidth: 2, borderColor: '#888', alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  boxOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  tick: { color: colors.onPrimary, fontWeight: '800', fontSize: 14 },
  rowText: { flex: 1, fontSize: 14, lineHeight: 20, color: colors.ink },
  link: { color: colors.emerald, fontWeight: '700' },
  error: { color: colors.danger, fontSize: 13, marginBottom: 8 },
  go: { backgroundColor: colors.primary, borderRadius: 10, padding: 14, alignItems: 'center' },
  goOff: { opacity: 0.45 },
  goText: { color: colors.onPrimary, fontWeight: '700', fontSize: 15 },
  out: { padding: 12, alignItems: 'center' },
  outText: { color: colors.muted, fontSize: 13 },
});
}
