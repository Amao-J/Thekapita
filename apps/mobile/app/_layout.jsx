import { useEffect, useState } from 'react';
import { Stack } from 'expo-router';
import { ActivityIndicator, View } from 'react-native';
import { getCurrentUser, isAuthenticated, restoreSession, subscribe } from '../state/session.js';
import LegalGate from '../components/LegalGate.jsx';
import { colors } from '../theme/tokens.js';

export default function RootLayout() {
  const [booting, setBooting] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [legal, setLegal] = useState(null);   // set while the user still owes a Terms/Privacy acceptance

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

  if (booting) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.white }}>
        <ActivityIndicator size="large" color={colors.emerald} />
      </View>
    );
  }

  return (
    <>
    {legal ? <LegalGate legal={legal} /> : null}
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="index" />
      <Stack.Protected guard={!authenticated}>
        <Stack.Screen name="(auth)" />
      </Stack.Protected>
      <Stack.Protected guard={authenticated}>
        <Stack.Screen name="(tabs)" />
      </Stack.Protected>
    </Stack>
    </>
  );
}
