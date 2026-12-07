import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import ScreenHeader from '../../components/ScreenHeader.jsx';
import { getCurrentUser, logout } from '../../state/session.js';
import { openModule, webUrl } from '../../navigation/routes.js';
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

  async function changeTheme(nextPreference) {
    setThemeError('');
    try {
      await setPreference(nextPreference);
    } catch (error) {
      console.error('Failed to save theme preference:', error);
      setThemeError('Could not save your appearance setting. Please try again.');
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

        <View style={styles.card}>
          <LinkRow styles={styles} label="Notifications" onPress={() => openModule(router, 'notifications')} />
          <LinkRow styles={styles} label="Wallet" onPress={() => openModule(router, 'wallet')} />
          <LinkRow styles={styles} label="Terms of Service" onPress={() => Linking.openURL(webUrl('terms.html'))} />
          <LinkRow styles={styles} label="Manage account on the web" onPress={() => Linking.openURL(webUrl('profile.html'))} />
        </View>

        <Pressable style={styles.signOut} onPress={() => logout()} accessibilityRole="button">
          <Text style={styles.signOutText}>Sign out</Text>
        </Pressable>
      </ScrollView>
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
  signOut: { borderRadius: radii.pill, paddingVertical: 16, alignItems: 'center', borderWidth: 1, borderColor: colors.errorBorder, backgroundColor: colors.errorSurface },
  signOutText: { color: colors.danger, fontWeight: '800', fontSize: 15 },
});
}
