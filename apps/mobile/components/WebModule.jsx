import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import ScreenHeader from './ScreenHeader.jsx';
import { HOME, webUrl } from '../navigation/routes.js';
import { radii, spacing } from '../theme/tokens.js';
import { useTheme } from '../theme/ThemeProvider.jsx';

/**
 * Screen for a module whose full experience is on the web app today. It is a real destination (Home, the inbox and
 * push taps all land here) that explains the module and hands off to its web page, so no tap on Home is a dead end.
 * When a module gets a native screen, replace its route file and drop it from this component's callers.
 */
export default function WebModule({ title, icon, tint = '#E6FDF4', blurb, bullets = [], webPage, webLabel = 'Open on the web' }) {
  const router = useRouter();
  const { colors } = useTheme();
  const styles = createStyles(colors);
  return (
    <View style={styles.screen}>
      <ScreenHeader title={title} />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={[styles.iconWrap, { backgroundColor: tint }]}><Text style={styles.icon}>{icon}</Text></View>
        <Text style={styles.h1}>{title}</Text>
        <Text style={styles.blurb}>{blurb}</Text>
        {bullets.length > 0 && (
          <View style={styles.card}>
            {bullets.map((b) => (
              <View key={b} style={styles.bulletRow}>
                <Text style={styles.tick}>✓</Text>
                <Text style={styles.bulletText}>{b}</Text>
              </View>
            ))}
          </View>
        )}
        <Text style={styles.note}>
          The full {title} experience is on theKapita web app for now. You may need to sign in there with the same account.
        </Text>
        <Pressable
          accessibilityRole="button"
          style={({ pressed }) => [styles.primary, pressed && styles.pressed]}
          onPress={() => Linking.openURL(webUrl(webPage))}
        >
          <Text style={styles.primaryText}>{webLabel}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={styles.secondary} onPress={() => router.replace(HOME)}>
          <Text style={styles.secondaryText}>Back to Home</Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}

function createStyles(colors) {
  return StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.xl, gap: spacing.lg },
  iconWrap: { width: 64, height: 64, borderRadius: radii.lg, alignItems: 'center', justifyContent: 'center' },
  icon: { fontSize: 30 },
  h1: { fontSize: 28, fontWeight: '800', color: colors.ink, letterSpacing: -0.6 },
  blurb: { fontSize: 15, lineHeight: 23, color: colors.muted },
  card: { backgroundColor: colors.card, borderRadius: radii.lg, padding: spacing.lg, gap: spacing.md, borderWidth: 1, borderColor: colors.border },
  bulletRow: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
  tick: { color: colors.emeraldDark, fontWeight: '800', marginTop: 1 },
  bulletText: { flex: 1, fontSize: 14, color: colors.ink, lineHeight: 20 },
  note: { fontSize: 12, color: colors.muted, lineHeight: 18 },
  primary: { backgroundColor: colors.primary, borderRadius: radii.pill, paddingVertical: 17, alignItems: 'center' },
  primaryText: { color: colors.onPrimary, fontWeight: '800', fontSize: 16 },
  secondary: { borderRadius: radii.pill, paddingVertical: 15, alignItems: 'center', borderWidth: 1, borderColor: colors.border },
  secondaryText: { color: colors.ink, fontWeight: '700', fontSize: 15 },
  pressed: { opacity: 0.85 },
});
}
