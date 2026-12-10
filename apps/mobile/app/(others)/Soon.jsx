import { useMemo } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../../components/Text.jsx';
import ScreenHeader from '../../components/ScreenHeader.jsx';
import { HOME } from '../../navigation/routes.js';
import { radii, spacing } from '../../theme/tokens.js';
import { useTheme } from '../../theme/ThemeProvider.jsx';

const INFO = {
  talent: { title: 'Talent', icon: '💼', blurb: 'Jobs and hiring on one trusted identity.' },
  brain: { title: 'Brain AI', icon: '🤖', blurb: 'Ask theKapita anything about your money, bills and bookings.' },
  stays: { title: 'Stays', icon: '🏨', blurb: 'Book verified hotels and short lets.' },
  handy: { title: 'Handy', icon: '🔧', blurb: 'Hire skilled artisans, paid safely through escrow.' },
};

/** Modules that are announced but not built anywhere yet: a real screen instead of a tap that does nothing. */
export default function SoonScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { id } = useLocalSearchParams();
  const router = useRouter();
  const info = INFO[String(id)] || { title: 'Coming soon', icon: '✨', blurb: 'This part of theKapita is on its way.' };
  return (
    <View style={styles.screen}>
      <ScreenHeader title={info.title} />
      <View style={styles.body}>
        <Text style={styles.icon}>{info.icon}</Text>
        <Text style={styles.badge}>COMING SOON</Text>
        <Text style={styles.title}>{info.title}</Text>
        <Text style={styles.blurb}>{info.blurb}</Text>
        <Pressable style={styles.button} onPress={() => router.replace(HOME)} accessibilityRole="button">
          <Text style={styles.buttonText}>Back to Home</Text>
        </Pressable>
      </View>
    </View>
  );
}

function createStyles(colors) {
  return StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  body: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xxl, gap: spacing.md },
  icon: { fontSize: 54 },
  badge: { fontSize: 11, fontWeight: '800', letterSpacing: 0.6, color: colors.emeraldDark, backgroundColor: colors.successSurface, paddingHorizontal: spacing.md, paddingVertical: 5, borderRadius: radii.pill, overflow: 'hidden' },
  title: { fontSize: 28, fontWeight: '800', color: colors.ink },
  blurb: { fontSize: 15, lineHeight: 23, color: colors.muted, textAlign: 'center', maxWidth: 320 },
  button: { marginTop: spacing.lg, backgroundColor: colors.primary, borderRadius: radii.pill, paddingVertical: 16, paddingHorizontal: 36 },
  buttonText: { color: colors.onPrimary, fontWeight: '700', fontSize: 15 },
});
}
