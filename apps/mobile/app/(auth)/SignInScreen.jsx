import { useEffect, useMemo, useState } from 'react';
import { Ionicons } from '@react-native-vector-icons/ionicons';
import * as AppleAuthentication from 'expo-apple-authentication';

import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { Text, TextInput } from '../../components/Text.jsx';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { validateRegisterForm } from '@thekapita/shared/validators';
import { ApiError } from '../../api/client.js';
import {
  login,
  loginWithApple,
  loginWithGoogle,
  register,
} from '../../state/session.js';
import {
  declineBiometric,
  enableBiometric,
  getBiometricInfo,
  isBiometricEnabled,
  signInWithBiometric,
  wasBiometricDeclined,
} from '../../state/biometric.js';
import { HOME, LANDING } from '../../navigation/routes.js';
import { radii, spacing, typography } from '../../theme/tokens.js';
import { useTheme } from '../../theme/ThemeProvider.jsx';
import Animated, {
  FadeInDown,
  FadeOutUp,
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

export default function SignInScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const router = useRouter();
  const params = useLocalSearchParams();   // ForgotPasswordScreen hands back the identifier after a reset
  const [authMode, setAuthMode] = useState(params.mode === 'signup' ? 'signup' : 'signin');
  const [identifier, setIdentifier] = useState(typeof params.identifier === 'string' ? params.identifier : '');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [appleAvailable, setAppleAvailable] = useState(false);
  const [bio, setBio] = useState({ available: false, label: 'Fingerprint', enabled: false });

  const [tabsWidth, setTabsWidth] = useState(0);

const indicatorX = useSharedValue(0);

const tabWidth = Math.max(0, (tabsWidth - spacing.xs * 2) / 2);

useEffect(() => {
  indicatorX.value = withTiming(
    authMode === 'signup' ? tabWidth : 0,
    { duration: 320 }
  );
}, [authMode, tabWidth, indicatorX]);

useEffect(() => {
  if (Platform.OS !== 'ios') return;
  AppleAuthentication.isAvailableAsync().then(setAppleAvailable, () => {
    setError('Sign in with Apple is unavailable on this device.');
  });
}, []);

const indicatorStyle = useAnimatedStyle(() => ({
  transform: [{ translateX: indicatorX.value }],
}));

  async function handleBiometricSignIn() {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      const signedIn = await signInWithBiometric();
      if (signedIn) router.replace(HOME);
    } catch (err) {
      setError(err.message);
      setBio((b) => ({ ...b, enabled: false }));
    } finally {
      setBusy(false);
    }
  }

  // Returning people with biometric sign-in on are asked for their fingerprint as soon as this screen opens.
  useEffect(() => {
    let active = true;
    (async () => {
      const [info, enabled] = await Promise.all([getBiometricInfo(), isBiometricEnabled()]);
      if (!active) return;
      setBio({ ...info, enabled: info.available && enabled });
      if (info.available && enabled && params.mode !== 'signup') handleBiometricSignIn();
    })();
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** After a password sign-in or sign-up, offer to use the fingerprint next time (once; "Not now" is remembered). */
  async function offerBiometric(id, pwd) {
    try {
      const [info, enabled, declined] = await Promise.all([getBiometricInfo(), isBiometricEnabled(), wasBiometricDeclined()]);
      if (!info.available || enabled || declined) return;
      Alert.alert(
        `Use ${info.label.toLowerCase()} to sign in?`,
        'Next time you can sign in to theKapita with a touch instead of typing your password. You can turn this off in Profile.',
        [
          { text: 'Not now', style: 'cancel', onPress: () => declineBiometric() },
          { text: 'Turn on', onPress: () => enableBiometric(id, pwd).catch(() => {}) },
        ],
      );
    } catch {
      // never block sign-in on this
    }
  }

  async function handleGoogleSignIn() {
    setError(null);
    // Loaded lazily: the native module is missing in Expo Go, and a top-level import would crash this whole route.
    let google;
    try {
      google = require('@react-native-google-signin/google-signin');
    } catch {
      setError('Google sign-in needs a development build and is not available in Expo Go.');
      return;
    }
    const { GoogleSignin, isCancelledResponse, isSuccessResponse } = google;
    const webClientId = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID;
    const iosClientId = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID;
    const iosUrlScheme = process.env.EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME;
    if (!webClientId || (Platform.OS === 'ios' && (!iosClientId || !iosUrlScheme))) {
      setError('Google sign-in is not configured for this build.');
      return;
    }

    setBusy(true);
    try {
      GoogleSignin.configure({
        webClientId,
        ...(Platform.OS === 'ios' ? { iosClientId } : {}),
      });
      if (Platform.OS === 'android') {
        await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
      }
      const response = await GoogleSignin.signIn();
      if (isCancelledResponse(response)) return;
      if (!isSuccessResponse(response) || !response.data.idToken) {
        throw new Error('Google did not return an identity token.');
      }
      await loginWithGoogle(response.data.idToken);
      router.replace(HOME);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not sign in with Google. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function handleAppleSignIn() {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      const credential = await AppleAuthentication.signInAsync({
        requestedScopes: [
          AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
          AppleAuthentication.AppleAuthenticationScope.EMAIL,
        ],
      });
      if (!credential.identityToken) {
        throw new Error('Apple did not return an identity token.');
      }
      const fullName = [
        credential.fullName?.givenName,
        credential.fullName?.familyName,
      ].filter(Boolean).join(' ');
      await loginWithApple(credential.identityToken, fullName);
      router.replace(HOME);
    } catch (err) {
      if (err?.code !== 'ERR_REQUEST_CANCELED') {
        setError(err instanceof ApiError ? err.message : 'Could not sign in with Apple. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmit() {
    setError(null);

    if (authMode === 'signup') {
      const { valid, errors } = validateRegisterForm({ fullName, email, phone, password });
      if (!valid) {
        console.log("error?",errors)
        setError(Object.values(errors)[0]);
        return;
      }
    }

    setBusy(true);
    try {
      if (authMode === 'signup') {
        await register({
          fullName: fullName.trim(),
          email: email.trim(),
          phone: phone.trim(),
          password,
        });
        router.replace(HOME);
        offerBiometric(email.trim(), password);
      } else {
        await login(identifier.trim(), password);
        router.replace(HOME);
        offerBiometric(identifier.trim(), password);
      }
    } catch (err) {
      console.log(err)
      setError(err instanceof ApiError ? err.message : 'Could not reach theKapita. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.wrapper}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back to welcome"
            hitSlop={10}
            style={styles.backLink}
            onPress={() => (router.canGoBack() ? router.back() : router.replace(LANDING))}
          >
            <Text style={styles.backLinkText}>‹ Back</Text>
          </Pressable>
          <View style={styles.header}>
            <Text style={styles.brandTitle}>
              <Text style={styles.brandPrefix}>the</Text>Kapita
              <Text style={styles.brandDot}>.</Text>
            </Text>
            <Text style={styles.subtitle}>One App. One Identity. One Wallet</Text>
          </View>

          <Animated.View
  layout={LinearTransition.duration(350)}
  style={styles.card}
>
            <View
  style={styles.authTabs}
  onLayout={(event) => setTabsWidth(event.nativeEvent.layout.width)}
>
  <Animated.View
    pointerEvents="none"
    style={[
      styles.authTabIndicator,
      { width: tabWidth },
      indicatorStyle,
    ]}
  />

  <Pressable
    style={styles.authTab}
    accessibilityRole="tab"
    accessibilityState={{ selected: authMode === 'signin' }}
    onPress={() => {
      setAuthMode('signin');
      setError(null);
    }}
  >
    <Text
      style={[
        styles.authTabText,
        authMode === 'signin' && styles.authTabTextActive,
      ]}
    >
      Sign In
    </Text>
  </Pressable>

  <Pressable
    style={styles.authTab}
    accessibilityRole="tab"
    accessibilityState={{ selected: authMode === 'signup' }}
    onPress={() => {
      setAuthMode('signup');
      setError(null);
    }}
  >
    <Text
      style={[
        styles.authTabText,
        authMode === 'signup' && styles.authTabTextActive,
      ]}
    >
      Create Account
    </Text>
  </Pressable>
            </View>

            {/* <Text style={styles.title}>
              {authMode === 'signup' ? 'Create your account' : 'Welcome back'}
            </Text>
            <Text style={styles.cardSubtitle}>
              {authMode === 'signup'
                ? 'One identity for every theKapita module'
                : 'Sign in to your account on theKapita'}
            </Text> */}

            {error ? (
              <View style={styles.errorBanner} accessibilityRole="alert">
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : null}

            {authMode === 'signup' ? (
               <Animated.View
    key="signup-fields"
    entering={FadeInDown.duration(250)}
    exiting={FadeOutUp.duration(150)}
    layout={LinearTransition.duration(300)}
  >
                <Text style={styles.label}>Full legal name</Text>
                <TextInput
                  style={styles.input}
                  value={fullName}
                  onChangeText={setFullName}
                  placeholder="e.g. Chris Omolu"
                  placeholderTextColor={colors.muted}
                  autoCapitalize="words"
                  returnKeyType="next"
                  accessibilityLabel="Full legal name"
                />

                <Text style={styles.label}>Email address</Text>
                <TextInput
                  style={styles.input}
                  value={email}
                  onChangeText={setEmail}
                  placeholder="you@example.com"
                  placeholderTextColor={colors.muted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="email-address"
                  returnKeyType="next"
                  accessibilityLabel="Email address"
                />

                <Text style={styles.label}>Phone number</Text>
                <TextInput
                  style={styles.input}
                  value={phone}
                  onChangeText={setPhone}
                  placeholder="e.g. 08012345678"
                  placeholderTextColor={colors.muted}
                  keyboardType="phone-pad"
                  returnKeyType="next"
                  accessibilityLabel="Phone number"
                />
              </Animated.View>
            ) : (
               <Animated.View
    key="signin-fields"
    entering={FadeInDown.duration(250)}
    exiting={FadeOutUp.duration(150)}
    layout={LinearTransition.duration(300)}
  >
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
                  returnKeyType="next"
                  accessibilityLabel="Email or theKapita ID"
                />
              </Animated.View>
            )}

            <Text style={styles.label}>Password</Text>
            <TextInput
              style={styles.input}
              value={password}
              onChangeText={setPassword}
              placeholder="Enter your password"
              placeholderTextColor={colors.muted}
              secureTextEntry
              returnKeyType="go"
              autoCapitalize="none"
              onSubmitEditing={handleSubmit}
              accessibilityLabel="Password"
            />

            {authMode === 'signin' ? (
              <Pressable
                style={styles.forgotLink}
                onPress={() =>
                  router.push({
                    pathname: '/(auth)/ForgotPasswordScreen',
                    params: { identifier: identifier.trim() },
                  })
                }
                accessibilityRole="link"
                accessibilityLabel="Forgot password"
                hitSlop={8}
              >
                <Text style={styles.forgotLinkText}>Forgot password?</Text>
              </Pressable>
            ) : null}

            <Pressable
              style={[styles.button, busy && styles.buttonDisabled]}
              onPress={handleSubmit}
              disabled={busy}
              accessibilityRole="button"
            >
            {busy ? (
              <ActivityIndicator color={colors.onPrimary} />
            ) : (
              <Text style={styles.buttonText}>
                {authMode === 'signup' ? 'Create Account' : 'Sign In'}
              </Text>
            )}
            </Pressable>
            {authMode === 'signin' && bio.enabled ? (
              <Pressable
                style={[styles.bioButton, busy && styles.buttonDisabled]}
                onPress={handleBiometricSignIn}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel={`Sign in with ${bio.label}`}
              >
                <Ionicons name="finger-print" size={22} color={colors.emeraldDark} />
                <Text style={styles.bioButtonText}>Sign in with {bio.label}</Text>
              </Pressable>
            ) : null}
            {Platform.OS !== 'web' ? (
              <View style={styles.alternateConnectBoxesContainer}>
                {Platform.OS === 'ios' && appleAvailable ? (
                  <AppleAuthentication.AppleAuthenticationButton
                    buttonType={AppleAuthentication.AppleAuthenticationButtonType.SIGN_IN}
                    buttonStyle={AppleAuthentication.AppleAuthenticationButtonStyle.BLACK}
                    cornerRadius={radii.md}
                    style={styles.appleSignInButton}
                    onPress={handleAppleSignIn}
                  />
                ) : null}
                <Pressable
                  style={[
                    styles.alternateConnectBoxes,
                    !appleAvailable && styles.googleSignInButtonFullWidth,
                    busy && styles.buttonDisabled,
                  ]}
                  onPress={handleGoogleSignIn}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel="Continue with Google"
                >
                  {busy ? (
                    <ActivityIndicator color={colors.ink} />
                  ) : (
                    <View style={styles.alternateConnectBoxesInnerView}>
                      <Ionicons name="logo-google" size={21} color="#4285F4" />
                      <Text style={styles.googleSignInText}>Continue with Google</Text>
                    </View>
                  )}
                </Pressable>
              </View>
            ) : null}

          </Animated.View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function createStyles(colors) {
  return StyleSheet.create({
  backLink: {
    alignSelf: 'flex-start',
    paddingVertical: spacing.sm,
    marginBottom: spacing.sm,
  },
  backLinkText: {
    color: colors.ink,
    fontSize: 15,
    fontWeight: '700',
  },
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: spacing.xl,
  },
  wrapper: {
    width: '100%',
    maxWidth: 440,
    alignSelf: 'center',
  },
  header: {
    alignItems: 'center',
    marginBottom: spacing.xl,
  },
  brandTitle: {
    color: colors.ink,
    fontSize: 32,
    fontWeight: '700',
  },
  brandPrefix: {
    color: colors.ink,
    fontSize:20
  },
  brandDot: {
    color: colors.emerald,
  },
  subtitle: {
    ...typography.body,
    color: colors.muted,
    marginTop: spacing.xs,
    textAlign: 'center',
  },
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
  authTabs: {
    backgroundColor: colors.surface,
  borderRadius: radii.md,
  flexDirection: 'row',
  marginBottom: spacing.lg,
  padding: spacing.xs,
  position: 'relative',
  overflow: 'hidden',
  },
  authTab: {
   alignItems: 'center',
  borderRadius: radii.sm,
  flex: 1,
  justifyContent: 'center',
  minHeight: 40,
  paddingHorizontal: spacing.sm,
  paddingVertical: spacing.sm,
  zIndex: 1,
  },
  authTabIndicator: {
  position: 'absolute',
  left: spacing.xs,
  top: spacing.xs,
  bottom: spacing.xs,
  backgroundColor: colors.card,
  borderRadius: radii.sm,
  elevation: 2,
  shadowColor: colors.ink,
  shadowOffset: { width: 0, height: 1 },
  shadowOpacity: 0.1,
  shadowRadius: 3,
},
  authTabActive: {
    backgroundColor: colors.card,
    elevation: 2,
    shadowColor: colors.ink,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 3,
  },
  authTabText: {
    color: colors.muted,
    fontSize: 14,
    fontWeight: '700',
  },
  authTabTextActive: {
    color: colors.ink,
  },
  title: {
    ...typography.h2,
    color: colors.ink,
  },
  cardSubtitle: {
    ...typography.body,
    color: colors.muted,
    marginBottom: spacing.lg,
    marginTop: spacing.xs,
  },
  label: {
    ...typography.label,
    color: colors.ink,
    marginBottom: spacing.xs,
    marginTop: spacing.md,
  },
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
  bioButton: {
    alignItems: 'center',
    borderColor: colors.emerald,
    borderRadius: radii.md,
    borderWidth: 1,
    flexDirection: 'row',
    gap: spacing.sm,
    justifyContent: 'center',
    marginTop: spacing.md,
    minHeight: 48,
  },
  bioButtonText: {
    color: colors.emeraldDark,
    fontSize: 15,
    fontWeight: '700',
  },
  forgotLink: {
    alignSelf: 'flex-end',
    marginTop: spacing.sm,
  },
  forgotLinkText: {
    color: colors.emeraldDark,
    fontSize: 13,
    fontWeight: '700',
  },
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
  buttonDisabled: {
    opacity: 0.6,
  },
  buttonText: {
    color: colors.onPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  errorBanner: {
    backgroundColor: colors.errorSurface,
    borderColor: colors.errorBorder,
    borderRadius: radii.sm,
    borderWidth: 1,
    marginBottom: spacing.md,
    padding: spacing.md,
  },
  errorText: {
    color: colors.danger,
    fontSize: 13,
  },
  alternateConnectBoxesContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: spacing.md,
    minHeight: 48,
  },
  alternateConnectBoxes: {
    alignItems: 'center',
    borderColor: colors.muted,
    borderRadius: radii.md,
    borderWidth: 0.5,
    justifyContent: 'center',
    minHeight: 48,
    width: '48%',
  },
  alternateConnectBoxesInnerView: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: spacing.sm,
  },
  appleSignInButton: {
    height: 48,
    width: '48%',
  },
  googleSignInButtonFullWidth: {
    width: '100%',
  },
  googleSignInText: {
    color: colors.ink,
    fontSize: 13,
    fontWeight: '600',
  },
});
}
