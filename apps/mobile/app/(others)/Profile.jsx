import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '../../components/Text.jsx';
import ScreenHeader from '../../components/ScreenHeader.jsx';
import { Btn, ErrorBox, Field, Sheet } from '../../components/ui.jsx';
import { closeAccount, getCurrentUser, login, logout } from '../../state/session.js';
import { openModule, openWeb } from '../../navigation/routes.js';
import { disableBiometric, enableBiometric, getBiometricInfo, isBiometricEnabled } from '../../state/biometric.js';
import { radii, spacing } from '../../theme/tokens.js';
import { useTheme } from '../../theme/ThemeProvider.jsx';

function Row({ styles, label, value }) {
  if (!value) return null;
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue} selectable>{value}</Text>
    </View>
  );
}

function LinkRow({ styles, label, onPress }) {
  return (
    <Pressable style={styles.link} onPress={onPress} accessibilityRole="button">
      <Text style={styles.linkText}>{label}</Text>
      <Text style={styles.chevron}>›</Text>
    </Pressable>
  );
}

export default function ProfileScreen() {
  const router = useRouter();
  const { colors, preference, setPreference } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const user = getCurrentUser() || {};
  const [themeError, setThemeError] = useState('');
  const [bio, setBio] = useState({ available: false, label: 'Fingerprint', enabled: false });

  useEffect(() => {
    Promise.all([getBiometricInfo(), isBiometricEnabled()]).then(([info, enabled]) => setBio({ ...info, enabled: info.available && enabled }));
  }, []);

  const [askPassword, setAskPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [bioError, setBioError] = useState('');
  const [bioBusy, setBioBusy] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);

  function toggleBiometric() {
    if (bio.enabled) {
      disableBiometric().then(() => setBio((b) => ({ ...b, enabled: false })));
      return;
    }
    setPassword(''); setBioError(''); setAskPassword(true);
  }

  // The password is needed once, to keep it behind the fingerprint for the next sign-in on this device.
  async function confirmBiometric() {
    setBioError(''); setBioBusy(true);
    try {
      const identifier = user.email || user.kapita_id;
      await login(identifier, password); // proves the password is right before it is stored
      const ok = await enableBiometric(identifier, password);
      if (ok) { setBio((b) => ({ ...b, enabled: true })); setAskPassword(false); }
    } catch (err) {
      setBioError(err?.status === 401 || err?.status === 400 ? 'That password is not right.' : 'Could not turn it on. Please try again.');
    } finally { setBioBusy(false); }
  }

  async function changeTheme(nextPreference) {
    setThemeError('');
    try {
      await setPreference(nextPreference);
    } catch (error) {
      console.error('Failed to save theme preference:', error);
      setThemeError('Could not save your appearance setting. Please try again.');
    }
  }

  function confirmDeleteAccount() {
    Alert.alert(
      'Delete account?',
      'Close and erase your profile? Your wallet must be empty. Your append-only financial ledger and transaction records will be retained. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete account', style: 'destructive', onPress: deleteAccount },
      ],
    );
  }

  async function deleteAccount() {
    setDeleteBusy(true);
    try {
      await closeAccount();
    } catch (error) {
      Alert.alert('Could not delete account', error?.message || 'Please try again.');
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <View style={styles.screen}>
      <ScreenHeader title="Profile" />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.avatar}><Text style={styles.avatarText}>{(user.full_name || 'K').trim().charAt(0).toUpperCase()}</Text></View>
        <Text style={styles.name}>{user.full_name || 'Your account'}</Text>

        <View style={styles.card}>
          <Row styles={styles} label="Email" value={user.email} />
          <Row styles={styles} label="Phone" value={user.phone} />
          <Row styles={styles} label="theKapita ID" value={user.kapita_id} />
          <Row styles={styles} label="Handle" value={user.handle ? `@${user.handle}` : ''} />
        </View>

        <View style={styles.card}>
          <Text style={styles.themeTitle}>Appearance</Text>
          <Text style={styles.themeDescription}>Choose your preferred app theme.</Text>
          <View style={styles.themeOptions}>
            {[
              ['system', 'System'],
              ['light', 'Light'],
              ['dark', 'Dark'],
            ].map(([mode, label]) => {
              const selected = preference === mode;
              return (
                <Pressable
                  key={mode}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  onPress={() => changeTheme(mode)}
                  style={[styles.themeOption, selected && styles.themeOptionSelected]}
                >
                  <Text style={[styles.themeOptionText, selected && styles.themeOptionTextSelected]}>{label}</Text>
                </Pressable>
              );
            })}
          </View>
          {themeError ? <Text style={styles.themeError}>{themeError}</Text> : null}
        </View>

        {bio.available ? (
          <View style={styles.card}>
            <Pressable style={styles.link} onPress={toggleBiometric} accessibilityRole="switch" accessibilityState={{ checked: bio.enabled }}>
              <View style={{ flex: 1 }}>
                <Text style={styles.linkText}>{bio.label} sign-in</Text>
                <Text style={styles.themeDescription}>{bio.enabled ? 'On. Sign in with a touch.' : 'Sign in without typing your password.'}</Text>
              </View>
              <Text style={[styles.linkText, { color: bio.enabled ? colors.emeraldDark : colors.muted }]}>{bio.enabled ? 'On' : 'Off'}</Text>
            </Pressable>
          </View>
        ) : null}

        <View style={styles.card}>
          <LinkRow styles={styles} label="Notifications" onPress={() => openModule(router, 'notifications')} />
          <LinkRow styles={styles} label="Wallet" onPress={() => openModule(router, 'wallet')} />
          <LinkRow styles={styles} label="Terms of Service" onPress={() => openWeb('terms.html')} />
          <LinkRow styles={styles} label="Privacy Policy" onPress={() => openWeb('privacy.html')} />
        </View>

        <View style={styles.card}>
          <Text style={styles.deleteTitle}>Delete account</Text>
          <Text style={styles.deleteDescription}>
            Withdraw or transfer your wallet balance before closing your account. Your append-only financial records will be retained.
          </Text>
          <Btn
            title="Delete account"
            onPress={confirmDeleteAccount}
            busy={deleteBusy}
            variant="danger"
          />
        </View>

        <Pressable style={styles.signOut} onPress={() => logout()} accessibilityRole="button">
          <Text style={styles.signOutText}>Sign out</Text>
        </Pressable>
      </ScrollView>
      <Sheet visible={askPassword} title={`Turn on ${bio.label.toLowerCase()} sign-in`} onClose={() => setAskPassword(false)}
        footer={<Btn title="Turn on" onPress={confirmBiometric} busy={bioBusy} disabled={!password} />}>
        <Text style={styles.themeDescription}>Enter your password once. After that you can sign in on this device with a touch.</Text>
        <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" />
        <ErrorBox message={bioError} />
      </Sheet>
    </View>
  );
}

function createStyles(colors) {
  return StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.xl, gap: spacing.lg, alignItems: 'stretch' },
  avatar: { alignSelf: 'center', width: 72, height: 72, borderRadius: 36, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: colors.onPrimary, fontSize: 30, fontWeight: '800' },
  name: { textAlign: 'center', fontSize: 22, fontWeight: '800', color: colors.ink },
  card: { backgroundColor: colors.card, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.border, padding: spacing.lg },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.lg, paddingVertical: 13, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  rowLabel: { color: colors.muted, fontSize: 13, fontWeight: '600' },
  rowValue: { color: colors.ink, fontSize: 13, fontWeight: '700', flexShrink: 1, textAlign: 'right' },
  link: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 15, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  linkText: { fontSize: 15, fontWeight: '600', color: colors.ink },
  chevron: { fontSize: 22, color: colors.muted },
  themeTitle: { color: colors.ink, fontSize: 15, fontWeight: '800' },
  themeDescription: { color: colors.muted, fontSize: 13, marginTop: spacing.xs, marginBottom: spacing.md },
  themeOptions: { flexDirection: 'row', gap: spacing.sm },
  themeOption: { flex: 1, alignItems: 'center', borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, paddingVertical: spacing.md },
  themeOptionSelected: { backgroundColor: colors.primary, borderColor: colors.primary },
  themeOptionText: { color: colors.ink, fontSize: 13, fontWeight: '700' },
  themeOptionTextSelected: { color: colors.onPrimary },
  themeError: { color: colors.danger, fontSize: 12, marginTop: spacing.sm },
  deleteTitle: { color: colors.danger, fontSize: 15, fontWeight: '800' },
  deleteDescription: { color: colors.muted, fontSize: 13, lineHeight: 19, marginTop: spacing.xs, marginBottom: spacing.md },
  signOut: { borderRadius: radii.pill, paddingVertical: 16, alignItems: 'center', borderWidth: 1, borderColor: colors.errorBorder, backgroundColor: colors.errorSurface },
  signOutText: { color: colors.danger, fontWeight: '800', fontSize: 15 },
});
}
