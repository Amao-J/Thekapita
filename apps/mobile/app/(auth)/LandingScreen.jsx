import { Link } from 'expo-router';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@react-native-vector-icons/ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SIGN_IN, webUrl } from '../../navigation/routes.js';
import { radii, spacing, typography } from '../../theme/tokens.js';
import { useTheme } from '../../theme/ThemeProvider.jsx';

export default function LandingScreen() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const styles = createStyles(colors);

  return (
    <ScrollView
      contentContainerStyle={[
        styles.screen,
        { paddingTop: insets.top + spacing.xl, paddingBottom: insets.bottom + spacing.xl },
      ]}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.badge}>
        <Text style={styles.badgeText}>THE UNIFIED SUPER-APP ECOSYSTEM</Text>
      </View>

      <View style={styles.hero}>
        <Text style={styles.brand}>
          <Text style={styles.brandPrefix}>the</Text>Kapita<Text style={styles.brandDot}>.</Text>
        </Text>
        <Text style={styles.title}>One Super App.{'\n'}Every everyday essential.</Text>
        <Text style={styles.subtitle}>
          Wallet, bills, rides, food, marketplace, and more — united by one trusted identity.
        </Text>
      </View>

      <View style={styles.showcase}>
        <View style={styles.showcaseHeader}>
          <View>
            <Text style={styles.showcaseEyebrow}>MADE FOR EVERYDAY</Text>
            <Text style={styles.showcaseTitle}>Life, a little simpler.</Text>
          </View>
          <View style={styles.sparkle}>
            <Ionicons name="sparkles" size={19} color={colors.emeraldDark} />
          </View>
        </View>
        <View style={styles.serviceGrid}>
          <ServiceCard styles={styles} colors={colors} icon="wallet-outline" label="Wallet" tint="#E7FFF4" />
          <ServiceCard styles={styles} colors={colors} icon="car-outline" label="Rides" tint="#EFF6FF" />
          <ServiceCard styles={styles} colors={colors} icon="fast-food-outline" label="Food" tint="#FFF7ED" />
          <ServiceCard
            styles={styles}
            colors={colors}
            icon="receipt-outline"
            label="Bills & Pay"
            tint="#F5F3FF"
            onPress={() => Linking.openURL(webUrl('bills.html'))}
          />
          <ServiceCard
            styles={styles}
            colors={colors}
            icon="home-outline"
            label="Haven"
            tint="#EFF6FF"
            onPress={() => Linking.openURL(webUrl('haven.html'))}
          />
        </View>
      </View>

      <View style={styles.actions}>
        <Link href={{ pathname: SIGN_IN, params: { mode: 'signup' } }} asChild>
          <Pressable accessibilityRole="button" style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]}>
            <Text style={styles.buttonText}>Get started</Text>
          </Pressable>
        </Link>
        <Link href={{ pathname: SIGN_IN, params: { mode: 'signin' } }} asChild>
          <Pressable accessibilityRole="button" style={({ pressed }) => [styles.secondary, pressed && styles.buttonPressed]}>
            <Text style={styles.secondaryText}>I already have an account</Text>
          </Pressable>
        </Link>
        <Text style={styles.legal}>
          By continuing you agree to our{' '}
          <Text style={styles.legalLink} onPress={() => Linking.openURL(webUrl('terms.html'))}>Terms of Service</Text>.
        </Text>
      </View>
    </ScrollView>
  );
}

function ServiceCard({ styles, colors, icon, label, tint, onPress }) {
  const content = (
    <>
      <View style={[styles.serviceIcon, { backgroundColor: tint }]}>
        <Ionicons name={icon} size={22} color={colors.ink} />
      </View>
      <Text style={styles.serviceLabel}>{label}</Text>
      {onPress ? <Ionicons name="open-outline" size={16} color={colors.muted} /> : null}
    </>
  );

  if (!onPress) return <View style={styles.serviceCard}>{content}</View>;

  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={label}
      accessibilityHint={`Opens ${label} on the web`}
      onPress={onPress}
      style={({ pressed }) => [styles.serviceCard, pressed && styles.serviceCardPressed]}
    >
      {content}
    </Pressable>
  );
}

function createStyles(colors) {
  return StyleSheet.create({
  screen: {
    paddingHorizontal: spacing.xxl,
    paddingTop: spacing.xl,
    paddingBottom: spacing.xl,
    gap: spacing.xl,
    backgroundColor: colors.background,
  },
  badge: {
    alignSelf: 'flex-start',
    borderRadius: radii.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.successSurface,
  },
  badgeText: {
    color: colors.emeraldDark,
    fontSize: 11,
    fontWeight: '700',
  },
  hero: {
    gap: spacing.lg,
  },
  brand: {
    ...typography.h2,
  },
  brandPrefix: {
    color: colors.emerald,
  },
  brandDot: {
    color: colors.emerald,
  },
  title: {
    ...typography.h1,
    fontSize: 36,
    lineHeight: 42,
  },
  subtitle: {
    ...typography.body,
    color: colors.muted,
    lineHeight: 24,
  },
  showcase: {
    borderRadius: radii.lg,
    padding: spacing.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    gap: spacing.lg,
  },
  showcaseHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  showcaseEyebrow: {
    color: colors.emeraldDark,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
  },
  showcaseTitle: {
    color: colors.ink,
    fontSize: 17,
    fontWeight: '700',
    marginTop: spacing.xs,
  },
  sparkle: {
    width: 40,
    height: 40,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.successSurface,
  },
  serviceGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  serviceCard: {
    flexGrow: 1,
    flexBasis: '46%',
    minHeight: 82,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    backgroundColor: colors.card,
  },
  serviceCardPressed: {
    opacity: 0.75,
  },
  serviceIcon: {
    width: 42,
    height: 42,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.md,
  },
  serviceLabel: {
    flex: 1,
    color: colors.ink,
    fontSize: 14,
    fontWeight: '700',
  },
  actions: {
    gap: spacing.md,
  },
  secondary: {
    alignItems: 'center',
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: 16,
  },
  secondaryText: {
    color: colors.ink,
    fontSize: 15,
    fontWeight: '700',
  },
  legal: {
    textAlign: 'center',
    color: colors.muted,
    fontSize: 12,
    lineHeight: 18,
  },
  legalLink: {
    color: colors.emeraldDark,
    fontWeight: '700',
  },
  button: {
    alignItems: 'center',
    borderRadius: radii.pill,
    backgroundColor: colors.primary,
    paddingVertical: 18,
  },
  buttonPressed: {
    opacity: 0.85,
  },
  buttonText: {
    color: colors.onPrimary,
    fontSize: 16,
    fontWeight: '700',
  },
});
}
