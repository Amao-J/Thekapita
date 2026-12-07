import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Appearance, useColorScheme } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { colors as lightColors } from './tokens.js';

const ThemeContext = createContext(null);
const THEME_PREFERENCE_KEY = 'app-theme-preference';

const darkColors = {
  ...lightColors,
  background: '#101418',
  surface: '#171D22',
  card: '#20282F',
  field: '#151B20',
  ink: '#F3F5F7',
  muted: '#A4AFBA',
  border: '#354049',
  emeraldDark: '#51DCA7',
  primary: '#00D084',
  onPrimary: '#10251B',
  errorSurface: '#3B2024',
  errorBorder: '#67333A',
  successSurface: '#18382D',
  successBorder: '#286448',
};

const lightThemeColors = {
  ...lightColors,
  background: '#FFFFFF',
  card: '#FFFFFF',
  field: '#FFFFFF',
  primary: lightColors.ink,
  onPrimary: lightColors.white,
  errorSurface: '#FEF2F2',
  errorBorder: '#FECACA',
  successSurface: '#F0FDF4',
  successBorder: '#BBF7D0',
};

const validPreferences = new Set(['system', 'light', 'dark']);

export function ThemeProvider({ children }) {
  const systemScheme = useColorScheme();
  const [preference, setPreferenceState] = useState('system');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    SecureStore.getItemAsync(THEME_PREFERENCE_KEY)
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

    await SecureStore.setItemAsync(THEME_PREFERENCE_KEY, nextPreference);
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
