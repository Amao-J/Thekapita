/**
 * Push notifications (Expo). Registers this install's Expo push token with the backend so it can send
 * "you received money", "withdrawal sent", split-bill updates, etc.
 *
 * Needs a development/production build on a real device (Expo Go cannot receive remote push on Android, and
 * simulators have no push token). Everything here fails quietly: no permission, no device, no network
 * -> the app simply doesn't get push, the in-app inbox and email still work.
 *
 * authorizedRequest is passed in (not imported) so this file doesn't depend on session.js, which calls it.
 */
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import { Platform } from 'react-native';
import { ENDPOINTS } from '@thekapita/shared/endpoints';

let currentToken = null;

export async function registerForPush(authorizedRequest) {
  try {
    if (Platform.OS === 'web') return null;
    if (Constants.executionEnvironment === 'storeClient') return null;
    if (!Device.isDevice) return null;

    let Notifications;
    try {
      Notifications = require('expo-notifications');
    } catch {
      return null;
    }

    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true,
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });

    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', {
        name: 'Account activity',
        importance: Notifications.AndroidImportance.HIGH,
      });
    }
    let { status } = await Notifications.getPermissionsAsync();
    if (status !== 'granted') ({ status } = await Notifications.requestPermissionsAsync());
    if (status !== 'granted') return null;

    const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
    const { data: token } = await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined);
    await authorizedRequest(ENDPOINTS.notifications.devices, {
      method: 'POST',
      body: { token, platform: Platform.OS },
    });
    currentToken = token;
    return token;
  } catch (err) {
    console.warn('Push registration skipped:', err?.message || err);
    return null;
  }
}

/** Call BEFORE the session is cleared, so the old account stops getting this phone's notifications. */
export async function unregisterPush(authorizedRequest) {
  if (!currentToken) return;
  try {
    await authorizedRequest(ENDPOINTS.notifications.removeDevice, { method: 'POST', body: { token: currentToken } });
  } catch {
    // Offline at logout: the token moves to the next account that registers it anyway.
  }
  currentToken = null;
}
