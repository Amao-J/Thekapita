import { Stack } from 'expo-router';

/** Sub-app and utility screens that sit on top of the tab bar. Only reachable when signed in (see app/_layout.jsx). */
export default function OthersLayout() {
  return (
    <Stack screenOptions={{ headerShown: false, animation: 'slide_from_right' }}>
      <Stack.Screen name="Marketplace" />
      <Stack.Screen name="Bills" />
      <Stack.Screen name="FoodVendor" />
      <Stack.Screen name="Haven" />
      <Stack.Screen name="Care" />
      <Stack.Screen name="Directories" />
      <Stack.Screen name="Soon" />
      <Stack.Screen name="Profile" />
      <Stack.Screen name="Notifications" />
    </Stack>
  );
}
