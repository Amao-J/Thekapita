import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from './Text.jsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { goBack } from '../navigation/routes.js';
import { fonts, radii, spacing } from '../theme/tokens.js';
import { useTheme } from '../theme/ThemeProvider.jsx';

/** Back button + brand lockup + module name, shared by every screen in app/(others). */
export default function ScreenHeader({ title, right = null }) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const styles = createStyles(colors);
  return (
    <View style={[styles.bar, { paddingTop: insets.top + spacing.sm }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Go back"
        onPress={() => goBack(router)}
        style={({ pressed }) => [styles.back, pressed && styles.pressed]}
        hitSlop={8}
      >
        <Text style={styles.backGlyph}>‹</Text>
      </Pressable>
      <View style={styles.titles}>
        <Text style={styles.brand}>
          <Text style={styles.brandPrefix}>the</Text>Kapita<Text style={styles.dot}>.</Text>
        </Text>
        <Text style={styles.title} numberOfLines={1}>{title}</Text>
      </View>
      {right}
    </View>
  );
}

function createStyles(colors) {
  return StyleSheet.create({
  bar: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg, paddingBottom: spacing.md,
    backgroundColor: colors.background, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border,
  },
  back: {
    width: 38, height: 38, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.surface,
  },
  pressed: { opacity: 0.7 },
  backGlyph: { fontSize: 26, lineHeight: 28, color: colors.ink, marginTop: -2 },
  titles: { flex: 1 },
  brand: { fontFamily: fonts.heading, fontSize: 19, fontWeight: '800', color: colors.ink, letterSpacing: -0.4 },
  brandPrefix: { fontSize: 11, fontWeight: '400' },
  dot: { color: colors.emerald },
  title: { fontSize: 12, fontWeight: '600', color: colors.muted },
});
}
