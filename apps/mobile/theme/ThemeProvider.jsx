import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Appearance, Platform, useColorScheme } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { colors as lightColors } from './tokens.js';

const ThemeContext = createContext(null);
const THEME_PREFERENCE_KEY = 'app-theme-preference';

// The web's dark theme (apps/web/css/theme.css), so the app matches it when the phone is in dark mode.
const darkColors = {
  ...lightColors,
  background: '#0b0f14',
  surface: '#111822',
  card: '#1a2432',
  field: '#111822',
  ink: '#f8fafc',
  muted: '#94a3b8',
  border: '#243042',
  emeraldDark: '#34e5a2',
  primary: '#00d084',
  onPrimary: '#0b0f14',
  errorSurface: '#3B2024',
  errorBorder: '#67333A',
  successSurface: '#10281f',
  successBorder: '#1f5a40',
};

// Light theme: the web's primary buttons are emerald with dark text (css/auth.css .btn-auth, haven.css .btn-submit-primary).
const lightThemeColors = {
  ...lightColors,
  background: '#FFFFFF',
  card: '#FFFFFF',
  field: '#FFFFFF',
  primary: lightColors.emerald,
  onPrimary: lightColors.ink,
  errorSurface: '#FEF2F2',
  errorBorder: '#FECACA',
  successSurface: '#F0FDF4',
  successBorder: '#BBF7D0',
};

const validPreferences = new Set(['system', 'light', 'dark']);

const webThemeStorage = {
  getItem: async (key) => {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  },
  setItem: async (key, value) => {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
  },
};

export function ThemeProvider({ children }) {
  const systemScheme = useColorScheme();
  const [preference, setPreferenceState] = useState('system');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    const getItem = Platform.OS === 'web'
      ? webThemeStorage.getItem
      : SecureStore.getItemAsync;
    getItem(THEME_PREFERENCE_KEY)
      .then((saved) => {
        if (!active || !saved) return;
        if (!validPreferences.has(saved)) {
          console.warn('Ignoring invalid saved theme preference.');
          return;
        }
        setPreferenceState(saved);
        Appearance.setColorScheme(saved === 'system' ? 'unspecified' : saved);
      })
      .catch((error) => {
        console.error('Failed to restore theme preference:', error);
      })
      .finally(() => {
        if (active) setReady(true);
      });

    return () => {
      active = false;
    };
  }, []);

  const setPreference = useCallback(async (nextPreference) => {
    if (!validPreferences.has(nextPreference)) {
      throw new Error(`Unsupported theme preference: ${nextPreference}`);
    }

    if (Platform.OS === 'web') {
      await webThemeStorage.setItem(THEME_PREFERENCE_KEY, nextPreference);
    } else {
      await SecureStore.setItemAsync(THEME_PREFERENCE_KEY, nextPreference);
    }
    setPreferenceState(nextPreference);
    Appearance.setColorScheme(nextPreference === 'system' ? 'unspecified' : nextPreference);
  }, []);

  const scheme = preference === 'system' ? (systemScheme === 'dark' ? 'dark' : 'light') : preference;
  const themeColors = scheme === 'dark' ? darkColors : lightThemeColors;
  const value = useMemo(
    () => ({ colors: themeColors, preference, setPreference, scheme, isDark: scheme === 'dark', ready }),
    [themeColors, preference, setPreference, scheme, ready],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used inside ThemeProvider.');
  return context;
}
