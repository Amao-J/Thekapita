import { useEffect, useRef, useState } from 'react';
import { Stack, useRouter } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { ActivityIndicator, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { getCurrentUser, isAuthenticated, restoreSession, subscribe } from '../state/session.js';
import LegalGate from '../components/LegalGate.jsx';
import { ThemeProvider, useTheme } from '../theme/ThemeProvider.jsx';
import { routeForNotification } from '../navigation/routes.js';

/**
 * Tapping a push notification (app open, in the background, or launching the app) opens what it is about: the receipt
 * for money events, otherwise the module. Only while signed in; a tap while signed out lands on the landing page.
 */
function NotificationRouter({ enabled }) {
  const router = useRouter();
  const last = Notifications.useLastNotificationResponse();
  const handled = useRef(null);

  useEffect(() => {
    if (!enabled || !last) return;
    const id = last.notification.request.identifier;
    if (handled.current === id) return;
    handled.current = id;
    const href = routeForNotification(last.notification.request.content.data);
    if (href) setTimeout(() => router.push(href), 0); // after the navigator has mounted on a cold start
  }, [enabled, last, router]);

  return null;
}

function RootContent() {
  const [booting, setBooting] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [legal, setLegal] = useState(null);   // set while the user still owes a Terms/Privacy acceptance
  const { colors, isDark, ready: themeReady } = useTheme();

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

  if (booting || !themeReady) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background }}>
        <ActivityIndicator size="large" color={colors.emerald} />
      </View>
    );
  }

  return (
    <>
    <StatusBar style={isDark ? 'light' : 'dark'} />
    {legal ? <LegalGate legal={legal} /> : null}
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
    </>
  );
}

export default function RootLayout() {
  return (
    <ThemeProvider>
      <RootContent />
    </ThemeProvider>
  );
}
