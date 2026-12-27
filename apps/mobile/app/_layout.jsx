import { useEffect, useRef, useState } from 'react';
import { Stack, useRouter } from 'expo-router';
import { ActivityIndicator, Alert, AppState, Keyboard, Platform, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useFonts } from 'expo-font';
import {
  BricolageGrotesque_400Regular,
  BricolageGrotesque_500Medium,
  BricolageGrotesque_600SemiBold,
  BricolageGrotesque_700Bold,
  BricolageGrotesque_800ExtraBold,
} from '@expo-google-fonts/bricolage-grotesque';
import {
  Montserrat_400Regular,
  Montserrat_500Medium,
  Montserrat_600SemiBold,
  Montserrat_700Bold,
  Montserrat_800ExtraBold,
} from '@expo-google-fonts/montserrat';
import {
  checkIdle, consumeIdleNotice, getCurrentUser, isAuthenticated, noteActivity, restoreSession, subscribe,
} from '../state/session.js';
import LegalGate from '../components/LegalGate.jsx';
import PinPrompt from '../components/PinPrompt.jsx';
import { ThemeProvider, useTheme } from '../theme/ThemeProvider.jsx';
import { routeForNotification } from '../navigation/routes.js';

/**
 * Tapping a push notification (app open, in the background, or launching the app) opens what it is about: the receipt
 * for money events, otherwise the module. Only while signed in; a tap while signed out lands on the landing page.
 */
function NativeNotificationRouter({ enabled }) {
  const router = useRouter();
  const handled = useRef(null);

  useEffect(() => {
    if (!enabled || Platform.OS === 'web') return undefined;

    let notifications;
    try {
      notifications = require('expo-notifications');
    } catch {
      return undefined;
    }

    const handleResponse = (response) => {
      if (!response) return;
      const id = response.notification.request.identifier;
      if (handled.current === id) return;
      handled.current = id;
      const href = routeForNotification(response.notification.request.content.data);
      if (href) setTimeout(() => router.push(href), 0);
    };

    let subscription;
    try {
      subscription = notifications.addNotificationResponseReceivedListener(handleResponse);
      notifications.getLastNotificationResponseAsync()
        .then(handleResponse)
        .catch(() => {});
    } catch {
      return undefined;
    }

    return () => subscription?.remove();
  }, [enabled, router]);

  return null;
}

function NotificationRouter({ enabled }) {
  if (Platform.OS === 'web') return null;
  return <NativeNotificationRouter enabled={enabled} />;
}

function RootContent() {
  const [booting, setBooting] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [legal, setLegal] = useState(null);   // set while the user still owes a Terms/Privacy acceptance
  const { colors, isDark, ready: themeReady } = useTheme();
  // The website's fonts. If they cannot load, carry on with the system font rather than blocking the app.
  const [fontsLoaded, fontError] = useFonts({
    BricolageGrotesque_400Regular, BricolageGrotesque_500Medium, BricolageGrotesque_600SemiBold,
    BricolageGrotesque_700Bold, BricolageGrotesque_800ExtraBold,
    Montserrat_400Regular, Montserrat_500Medium, Montserrat_600SemiBold, Montserrat_700Bold, Montserrat_800ExtraBold,
  });

  useEffect(() => {
    const timer = setInterval(checkIdle, 15000);
    const appState = AppState.addEventListener('change', (next) => { if (next === 'active') checkIdle(); });
    const keyboard = [Keyboard.addListener('keyboardDidShow', noteActivity), Keyboard.addListener('keyboardDidHide', noteActivity)];
    const showNotice = () => {
      if (consumeIdleNotice()) Alert.alert('Signed out', 'You were signed out after 10 minutes of inactivity.');
    };
    const unsubscribeNotice = subscribe(showNotice);
    return () => {
      clearInterval(timer);
      appState.remove();
      keyboard.forEach((k) => k.remove());
      unsubscribeNotice();
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    const unsubscribe = subscribe(() => {
      if (mounted) {
        setAuthenticated(isAuthenticated());
        const l = getCurrentUser()?.legal;
        setLegal(isAuthenticated() && l && !l.accepted ? l : null);
      }
    });

    restoreSession()
      .then(() => {
        if (mounted) {
          setAuthenticated(isAuthenticated());
          const l = getCurrentUser()?.legal;
          setLegal(isAuthenticated() && l && !l.accepted ? l : null);
          setBooting(false);
        }
      })
      .catch((error) => {
        console.error('Failed to restore mobile session:', error);
        if (mounted) {
          setBooting(false);
        }
      });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  if (booting || !themeReady || !(fontsLoaded || fontError)) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background }}>
        <ActivityIndicator size="large" color={colors.emerald} />
      </View>
    );
  }

  return (
    // Sees every touch without claiming it, to reset the inactivity timer.
    <View style={{ flex: 1 }} onStartShouldSetResponderCapture={() => { noteActivity(); return false; }}>
    <StatusBar style={isDark ? 'light' : 'dark'} />
    {legal ? <LegalGate legal={legal} /> : null}
    {authenticated ? <PinPrompt /> : null}
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="index" />
      <Stack.Protected guard={!authenticated}>
        <Stack.Screen name="(auth)" />
      </Stack.Protected>
      <Stack.Protected guard={authenticated}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="(others)" />
      </Stack.Protected>
    </Stack>
    <NotificationRouter enabled={authenticated} />
    </View>
  );
}

export default function RootLayout() {
  return (
    <ThemeProvider>
      <RootContent />
    </ThemeProvider>
  );
}
