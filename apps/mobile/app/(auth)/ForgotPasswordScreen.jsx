import { useEffect, useMemo, useRef, useState } from 'react';
import { Ionicons } from '@react-native-vector-icons/ionicons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { Text, TextInput } from '../../components/Text.jsx';
import { passwordIssues } from '@thekapita/shared/validators';
import { ApiError } from '../../api/client.js';
import { requestPasswordReset, resetPassword, verifyResetCode } from '../../state/session.js';
import { radii, spacing, typography } from '../../theme/tokens.js';
import { useTheme } from '../../theme/ThemeProvider.jsx';

const CODE_LENGTH = 6;
const RESEND_SECONDS = 60; // matches the server's resend cooldown

const COPY = {
  request: {
    title: 'Forgot your password?',
    subtitle: "Enter your email or theKapita ID and we'll email you a 6-digit code.",
  },
  code: { title: 'Check your email', subtitle: '' },
  password: { title: 'Create a new password', subtitle: 'Use at least 8 characters, including a number.' },
  done: { title: 'Password updated', subtitle: 'You can now sign in with your new password.' },
};

export default function ForgotPasswordScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const router = useRouter();
  const params = useLocalSearchParams();
  const [step, setStep] = useState('request');
  const [identifier, setIdentifier] = useState(typeof params.identifier === 'string' ? params.identifier : '');
  const [code, setCode] = useState('');
  const [resetToken, setResetToken] = useState(null);
  const tokenExpiresAt = useRef(0);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState(null);
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState(0);

  // Resend countdown.
  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  function fail(err) {
    setError(err instanceof ApiError ? err.message : 'Could not reach theKapita. Check your connection and try again.');
  }

  function goBack() {
    if (step === 'code' || step === 'password') {
      setStep('request');
      setCode('');
      setPassword('');
      setConfirm('');
      setResetToken(null);
      setError(null);
      setInfo(null);
    } else if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(auth)/SignInScreen');
    }
  }

  async function sendCode({ resend = false } = {}) {
    if (busy) return;
    setError(null);
    setInfo(null);
    if (!identifier.trim()) {
      setError('Enter your email or theKapita ID.');
      return;
    }
    setBusy(true);
    try {
      await requestPasswordReset(identifier.trim());
      setCooldown(RESEND_SECONDS);
      if (resend) {
        setInfo('If an account matches, a new code is on its way.');
      } else {
        setCode('');
        setStep('code');
      }
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(value = code) {
    if (busy) return;
    setError(null);
    setInfo(null);
    if (!/^\d{6}$/.test(value)) {
      setError('Enter the 6-digit code from your email.');
      return;
    }
    setBusy(true);
    try {
      const res = await verifyResetCode(identifier.trim(), value);
      setResetToken(res.reset_token);
      tokenExpiresAt.current = Date.now() + (res.expires_in ?? 600) * 1000;
      setStep('password');
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  function onChangeCode(text) {
    const digits = text.replace(/\D/g, '').slice(0, CODE_LENGTH);
    setCode(digits);
    if (digits.length === CODE_LENGTH) submitCode(digits);
  }

  async function submitPassword() {
    if (busy) return;
    setError(null);
    const issues = passwordIssues(password);
    if (issues.length) {
      setError(issues.join(' '));
      return;
    }
    if (password !== confirm) {
      setError('The two passwords do not match.');
      return;
    }
    if (Date.now() > tokenExpiresAt.current) {
      setStep('request');
      setPassword('');
      setConfirm('');
      setError('Your reset session expired. Please request a new code.');
      return;
    }
    setBusy(true);
    try {
      await resetPassword(resetToken, password);
      setPassword('');
      setConfirm('');
      setResetToken(null);
      setStep('done');
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  const copy = COPY[step];
  const subtitle = step === 'code' ? `We sent a 6-digit code to the email on this account. It expires in 10 minutes.` : copy.subtitle;

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.wrapper}>
          {step !== 'done' ? (
            <Pressable
              style={styles.back}
              onPress={goBack}
              accessibilityRole="button"
              accessibilityLabel={step === 'request' ? 'Back to sign in' : 'Start over'}
              hitSlop={8}
            >
              <Ionicons name="arrow-back" size={22} color={colors.ink} />
              <Text style={styles.backText}>{step === 'request' ? 'Sign in' : 'Start over'}</Text>
            </Pressable>
          ) : null}

          <View style={styles.card}>
            {step === 'done' ? (
              <View style={styles.successIcon}>
                <Ionicons name="checkmark" size={32} color={colors.onPrimary} />
              </View>
            ) : null}
            <Text style={styles.title} accessibilityRole="header">{copy.title}</Text>
            <Text style={styles.subtitle}>{subtitle}</Text>

            {error ? (
              <View style={styles.errorBanner} accessibilityRole="alert">
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : null}
            {info ? (
              <View style={styles.infoBanner} accessibilityRole="alert">
                <Text style={styles.infoText}>{info}</Text>
              </View>
            ) : null}

            {step === 'request' ? (
              <>
                <Text style={styles.label}>Email or theKapita ID</Text>
                <TextInput
                  style={styles.input}
                  value={identifier}
                  onChangeText={setIdentifier}
                  placeholder="e.g. name@example.com or KPT-883902"
                  placeholderTextColor={colors.muted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="email-address"
                  returnKeyType="send"
                  onSubmitEditing={() => sendCode()}
                  accessibilityLabel="Email or theKapita ID"
                />
                <PrimaryButton label="Send reset code" busy={busy} onPress={() => sendCode()} />
              </>
            ) : null}

            {step === 'code' ? (
              <>
                <Text style={styles.label}>6-digit code</Text>
                <TextInput
                  style={[styles.input, styles.codeInput]}
                  value={code}
                  onChangeText={onChangeCode}
                  placeholder="000000"
                  placeholderTextColor={colors.border}
                  keyboardType="number-pad"
                  maxLength={CODE_LENGTH}
                  autoFocus
                  autoCorrect={false}
                  textContentType="oneTimeCode"
                  autoComplete="one-time-code"
                  returnKeyType="done"
                  onSubmitEditing={() => submitCode()}
                  accessibilityLabel="6-digit reset code"
                />
                <PrimaryButton label="Verify code" busy={busy} onPress={() => submitCode()} />
                <Pressable
                  style={styles.textButton}
                  onPress={() => sendCode({ resend: true })}
                  disabled={busy || cooldown > 0}
                  accessibilityRole="button"
                >
                  <Text style={[styles.textButtonLabel, (busy || cooldown > 0) && styles.textButtonDisabled]}>
                    {cooldown > 0 ? `Resend code in ${cooldown}s` : "Didn't get it? Resend code"}
                  </Text>
                </Pressable>
              </>
            ) : null}

            {step === 'password' ? (
              <>
                <Text style={styles.label}>New password</Text>
                <View>
                  <TextInput
                    style={[styles.input, styles.passwordInput]}
                    value={password}
                    onChangeText={setPassword}
                    placeholder="Enter a new password"
                    placeholderTextColor={colors.muted}
                    secureTextEntry={!showPassword}
                    autoCapitalize="none"
                    autoCorrect={false}
                    textContentType="newPassword"
                    autoComplete="new-password"
                    returnKeyType="next"
                    accessibilityLabel="New password"
                  />
                  <Pressable
                    style={styles.eye}
                    onPress={() => setShowPassword((v) => !v)}
                    accessibilityRole="button"
                    accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
                    hitSlop={8}
                  >
                    <Ionicons name={showPassword ? 'eye-off-outline' : 'eye-outline'} size={20} color={colors.muted} />
                  </Pressable>
                </View>

                <Text style={styles.label}>Confirm new password</Text>
                <TextInput
                  style={styles.input}
                  value={confirm}
                  onChangeText={setConfirm}
                  placeholder="Re-enter the new password"
                  placeholderTextColor={colors.muted}
                  secureTextEntry={!showPassword}
                  autoCapitalize="none"
                  autoCorrect={false}
                  textContentType="newPassword"
                  autoComplete="new-password"
                  returnKeyType="go"
                  onSubmitEditing={submitPassword}
                  accessibilityLabel="Confirm new password"
                />
                <PrimaryButton label="Update password" busy={busy} onPress={submitPassword} />
              </>
            ) : null}

            {step === 'done' ? (
              <PrimaryButton
                label="Back to sign in"
                onPress={() =>
                  router.replace({ pathname: '/(auth)/SignInScreen', params: { identifier: identifier.trim() } })
                }
              />
            ) : null}
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function PrimaryButton({ label, onPress, busy = false }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <Pressable
      style={[styles.button, busy && styles.buttonDisabled]}
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
    >
      {busy ? <ActivityIndicator color={colors.onPrimary} /> : <Text style={styles.buttonText}>{label}</Text>}
    </Pressable>
  );
}

function createStyles(colors) {
  return StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { flexGrow: 1, justifyContent: 'center', padding: spacing.xl },
  wrapper: { width: '100%', maxWidth: 440, alignSelf: 'center' },
  back: { alignItems: 'center', alignSelf: 'flex-start', flexDirection: 'row', gap: spacing.xs, marginBottom: spacing.lg },
  backText: { color: colors.ink, fontSize: 14, fontWeight: '600' },
  card: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radii.lg,
    borderWidth: 1,
    elevation: 3,
    padding: spacing.xl,
    shadowColor: colors.ink,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.08,
    shadowRadius: 12,
  },
  successIcon: {
    alignItems: 'center',
    alignSelf: 'center',
    backgroundColor: colors.primary,
    borderRadius: radii.pill,
    height: 64,
    justifyContent: 'center',
    marginBottom: spacing.lg,
    width: 64,
  },
  title: { ...typography.h2, color: colors.ink },
  subtitle: { ...typography.body, color: colors.muted, marginBottom: spacing.sm, marginTop: spacing.xs },
  label: { ...typography.label, color: colors.ink, marginBottom: spacing.xs, marginTop: spacing.md },
  input: {
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderRadius: radii.md,
    borderWidth: 1,
    color: colors.ink,
    fontSize: 15,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
  },
  codeInput: { fontSize: 28, fontWeight: '700', letterSpacing: 10, paddingVertical: spacing.md, textAlign: 'center' },
  passwordInput: { paddingRight: 44 },
  eye: { position: 'absolute', right: spacing.md, top: 0, bottom: 0, justifyContent: 'center' },
  button: {
    alignItems: 'center',
    backgroundColor: colors.primary,
    borderRadius: radii.md,
    justifyContent: 'center',
    marginTop: spacing.xl,
    minHeight: 48,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  buttonDisabled: { opacity: 0.6 },
  buttonText: { color: colors.onPrimary, fontSize: 15, fontWeight: '700' },
  textButton: { alignItems: 'center', marginTop: spacing.lg, paddingVertical: spacing.xs },
  textButtonLabel: { color: colors.emeraldDark, fontSize: 14, fontWeight: '700' },
  textButtonDisabled: { color: colors.muted },
  errorBanner: {
    backgroundColor: colors.errorSurface,
    borderColor: colors.errorBorder,
    borderRadius: radii.sm,
    borderWidth: 1,
    marginTop: spacing.md,
    padding: spacing.md,
  },
  errorText: { color: colors.danger, fontSize: 13 },
  infoBanner: {
    backgroundColor: colors.successSurface,
    borderColor: colors.successBorder,
    borderRadius: radii.sm,
    borderWidth: 1,
    marginTop: spacing.md,
    padding: spacing.md,
  },
  infoText: { color: colors.emeraldDark, fontSize: 13 },
});
}
