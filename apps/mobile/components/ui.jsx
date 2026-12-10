import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { Text, TextInput } from './Text.jsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import ScreenHeader from './ScreenHeader.jsx';
import { ApiError, request } from '../api/client.js';
export { request };
import { fonts, radii, spacing } from '../theme/tokens.js';
import { useTheme } from '../theme/ThemeProvider.jsx';

/** Shared building blocks for the native module screens (Bills, Marketplace, Haven, Directories, Care). */

export const naira = (n) =>
  `₦${Number(n || 0).toLocaleString('en-NG', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

export function errorMessage(err, fallback = 'Something went wrong. Please try again.') {
  if (err instanceof ApiError) return err.message || fallback;
  return err?.message?.startsWith('Network') ? 'Could not reach theKapita. Check your connection.' : fallback;
}

/** Runs an async loader on mount / when deps change and exposes {data, loading, error, reload}. */
export function useLoad(loader, deps = []) {
  const [state, setState] = useState({ data: null, loading: true, error: '' });
  const alive = useRef(true);
  const run = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: '' }));
    try {
      const data = await loader();
      if (alive.current) setState({ data, loading: false, error: '' });
    } catch (err) {
      if (alive.current) setState((s) => ({ ...s, loading: false, error: errorMessage(err) }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    alive.current = true;
    run();
    return () => { alive.current = false; };
  }, [run]);
  return { ...state, reload: run };
}

export function useStyles() {
  const { colors } = useTheme();
  return useMemo(() => ({ colors, s: createStyles(colors) }), [colors]);
}

export function Screen({ title, right, children, onRefresh, refreshing = false, scroll = true, footer }) {
  const { colors, s } = useStyles();
  const insets = useSafeAreaInsets();
  return (
    <View style={s.screen}>
      <ScreenHeader title={title} right={right} />
      {scroll ? (
        <ScrollView
          contentContainerStyle={[s.content, { paddingBottom: insets.bottom + spacing.xxl }]}
          keyboardShouldPersistTaps="handled"
          refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.emerald} /> : undefined}
        >
          {children}
        </ScrollView>
      ) : children}
      {footer}
    </View>
  );
}

export function Card({ children, style, onPress }) {
  const { s } = useStyles();
  if (onPress) return <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [s.card, style, pressed && s.pressed]}>{children}</Pressable>;
  return <View style={[s.card, style]}>{children}</View>;
}

export function Btn({ title, onPress, busy, disabled, variant = 'primary', style }) {
  const { colors, s } = useStyles();
  const off = busy || disabled;
  const text = variant === 'primary' ? s.btnText : variant === 'danger' ? s.btnDangerText : s.btnGhostText;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={off}
      style={({ pressed }) => [s.btn, variant === 'ghost' && s.btnGhost, variant === 'danger' && s.btnDanger, off && s.disabled, pressed && s.pressed, style]}
    >
      {busy ? <ActivityIndicator color={variant === 'primary' ? colors.onPrimary : colors.ink} /> : <Text style={text}>{title}</Text>}
    </Pressable>
  );
}

export function Pills({ options, value, onChange }) {
  const { s } = useStyles();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.pills}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable key={o.value} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={() => onChange(o.value)} style={[s.pill, on && s.pillOn]}>
            <Text style={[s.pillText, on && s.pillTextOn]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

export function Tabs({ tabs, value, onChange }) {
  const { s } = useStyles();
  return (
    <View style={s.tabs}>
      {tabs.map((t) => (
        <Pressable key={t.value} accessibilityRole="tab" accessibilityState={{ selected: t.value === value }} onPress={() => onChange(t.value)} style={[s.tab, t.value === value && s.tabOn]}>
          <Text style={[s.tabText, t.value === value && s.tabTextOn]}>{t.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function Field({ label, style, onFocus, onBlur, ...props }) {
  const { colors, s } = useStyles();
  const [focused, setFocused] = useState(false);
  return (
    <View style={style}>
      {label ? <Text style={s.label}>{label}</Text> : null}
      <TextInput
        style={[s.input, focused && { borderColor: colors.ink }]}
        placeholderTextColor={colors.muted}
        accessibilityLabel={label}
        onFocus={(e) => { setFocused(true); onFocus?.(e); }}
        onBlur={(e) => { setFocused(false); onBlur?.(e); }}
        {...props}
      />
    </View>
  );
}

export function ErrorBox({ message, onRetry }) {
  const { s } = useStyles();
  if (!message) return null;
  return (
    <View style={s.error} accessibilityRole="alert">
      <Text style={s.errorText}>{message}</Text>
      {onRetry ? <Text style={s.retry} onPress={onRetry}>Try again</Text> : null}
    </View>
  );
}

export function Loading() {
  const { colors } = useStyles();
  return <View style={{ paddingVertical: spacing.xxl }}><ActivityIndicator color={colors.emerald} /></View>;
}

export function Empty({ icon = '✨', title, hint }) {
  const { s } = useStyles();
  return (
    <View style={s.empty}>
      <Text style={{ fontSize: 34 }}>{icon}</Text>
      <Text style={s.emptyTitle}>{title}</Text>
      {hint ? <Text style={s.emptyHint}>{hint}</Text> : null}
    </View>
  );
}

export function Badge({ text, tone = 'good' }) {
  const { s } = useStyles();
  return <View style={[s.badge, tone === 'warn' && s.badgeWarn, tone === 'bad' && s.badgeBad, tone === 'mute' && s.badgeMute]}><Text style={[s.badgeText, tone === 'warn' && s.badgeWarnText, tone === 'bad' && s.badgeBadText, tone === 'mute' && s.badgeMuteText]}>{text}</Text></View>;
}

/** Bottom sheet style modal with a title and close button. */
export function Sheet({ visible, title, onClose, children, footer }) {
  const { s } = useStyles();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={s.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" />
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={s.sheetWrap}>
          <View style={[s.sheet, { paddingBottom: insets.bottom + spacing.lg }]}>
            <View style={s.sheetHead}>
              <Text style={s.sheetTitle} numberOfLines={1}>{title}</Text>
              <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" hitSlop={10}><Text style={s.close}>✕</Text></Pressable>
            </View>
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: spacing.md, paddingBottom: spacing.lg }}>{children}</ScrollView>
            {footer}
          </View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

function createStyles(colors) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.background },
    content: { padding: spacing.lg, gap: spacing.lg },
    card: { backgroundColor: colors.surface, borderRadius: 20, borderWidth: 1, borderColor: colors.border, padding: spacing.lg, gap: spacing.sm },
    pressed: { opacity: 0.8 },
    disabled: { opacity: 0.5 },
    btn: { minHeight: 50, borderRadius: 14, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.xl },
    btnGhost: { backgroundColor: 'transparent', borderWidth: 1, borderColor: colors.border },
    btnDanger: { backgroundColor: colors.errorSurface, borderWidth: 1, borderColor: colors.errorBorder },
    btnText: { color: colors.onPrimary, fontFamily: fonts.heading, fontWeight: '800', fontSize: 15 },
    btnGhostText: { color: colors.ink, fontFamily: fonts.heading, fontWeight: '700', fontSize: 15 },
    btnDangerText: { color: colors.danger, fontFamily: fonts.heading, fontWeight: '800', fontSize: 15 },
    pills: { gap: spacing.sm, paddingVertical: 2 },
    pill: { paddingHorizontal: 15, paddingVertical: 8, borderRadius: 20, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
    pillOn: { backgroundColor: colors.primary, borderColor: colors.primary },
    pillText: { color: colors.ink, fontSize: 13, fontWeight: '700' },
    pillTextOn: { color: colors.onPrimary },
    tabs: { flexDirection: 'row', backgroundColor: colors.surface, borderRadius: radii.md, padding: spacing.xs },
    tab: { flex: 1, alignItems: 'center', paddingVertical: 10, borderRadius: radii.sm },
    tabOn: { backgroundColor: colors.card, elevation: 1, shadowColor: colors.ink, shadowOpacity: 0.08, shadowRadius: 3, shadowOffset: { width: 0, height: 1 } },
    tabText: { color: colors.muted, fontWeight: '700', fontSize: 13 },
    tabTextOn: { color: colors.ink },
    label: { color: colors.ink, fontSize: 12, fontWeight: '600', marginBottom: spacing.xs },
    input: { backgroundColor: colors.field, borderColor: colors.border, borderWidth: 1, borderRadius: 12, color: colors.ink, fontSize: 14, paddingHorizontal: 14, paddingVertical: 12 },
    error: { backgroundColor: colors.errorSurface, borderColor: colors.errorBorder, borderWidth: 1, borderRadius: radii.sm, padding: spacing.md, gap: 4 },
    errorText: { color: colors.danger, fontSize: 13 },
    retry: { color: colors.danger, fontSize: 13, fontWeight: '800' },
    empty: { alignItems: 'center', paddingVertical: spacing.xxl, gap: spacing.sm },
    emptyTitle: { color: colors.ink, fontFamily: fonts.heading, fontSize: 17, fontWeight: '700' },
    emptyHint: { color: colors.muted, fontSize: 13, textAlign: 'center', maxWidth: 280 },
    badge: { alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 4, borderRadius: radii.pill, backgroundColor: colors.successSurface },
    badgeWarn: { backgroundColor: '#FFF7ED' },
    badgeBad: { backgroundColor: colors.errorSurface },
    badgeMute: { backgroundColor: colors.surface },
    badgeText: { color: colors.emeraldDark, fontSize: 11, fontWeight: '800' },
    badgeWarnText: { color: '#B54708' },
    badgeBadText: { color: colors.danger },
    badgeMuteText: { color: colors.muted },
    backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
    sheetWrap: { width: '100%' },
    sheet: { backgroundColor: colors.background, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: spacing.lg, maxHeight: '90%' },
    sheetHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.md, gap: spacing.md },
    sheetTitle: { flex: 1, color: colors.ink, fontFamily: fonts.heading, fontSize: 19, fontWeight: '700' },
    close: { color: colors.muted, fontSize: 18, fontWeight: '700' },
  });
}
