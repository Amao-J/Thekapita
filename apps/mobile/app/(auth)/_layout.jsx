import { Stack } from "expo-router";
import React from "react";

export default function TabLayout() {


  return (
    <>
      <Stack
        screenOptions={{
          headerShown: false, // or true if you want headers
        }}
      >
        <Stack.Screen name="LandingScreen" />
        <Stack.Screen name="SignInScreen" />
        <Stack.Screen name="ForgotPasswordScreen" />
      </Stack>
    </>

  );
}
