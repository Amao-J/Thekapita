import { createContext, useContext } from 'react';
import { StyleSheet, Text as RNText, TextInput as RNTextInput } from 'react-native';
import { fonts } from '../theme/tokens.js';

/**
 * Text and TextInput that use the website's fonts: Montserrat for body copy and Bricolage Grotesque for headings.
 *
 * React Native cannot pick a weight out of a custom font family, so each weight is its own loaded font file. These
 * wrappers read the usual `fontWeight` from a style and swap in the matching file, so screens keep writing
 * `fontWeight: '800'` as before. Ask for the heading face with `fontFamily: fonts.heading` (the `typography.h1/h2`
 * tokens already do). Fonts are loaded in app/_layout.jsx; until then (or if loading fails) the system font is used.
 */
const BODY = {
  400: 'Montserrat_400Regular',
  500: 'Montserrat_500Medium',
  600: 'Montserrat_600SemiBold',
  700: 'Montserrat_700Bold',
  800: 'Montserrat_800ExtraBold',
};
const HEADING = {
  400: 'BricolageGrotesque_400Regular',
  500: 'BricolageGrotesque_500Medium',
  600: 'BricolageGrotesque_600SemiBold',
  700: 'BricolageGrotesque_700Bold',
  800: 'BricolageGrotesque_800ExtraBold',
};

function weightOf(fontWeight) {
  if (fontWeight === 'bold') return 700;
  const n = Number(fontWeight);
  if (!Number.isFinite(n)) return 400;
  if (n <= 400) return 400;
  if (n >= 800) return 800;
  return Math.round(n / 100) * 100;
}

/** The loaded font file for a style, or null to leave the style alone (a specific font was asked for, or none applies). */
export function fontFor(style) {
  const flat = StyleSheet.flatten(style) || {};
  const family = flat.fontFamily;
  if (family && family !== fonts.heading) return null; // someone chose a specific font: respect it
  return (family === fonts.heading ? HEADING : BODY)[weightOf(flat.fontWeight)];
}

const InsideText = createContext(false);

export function Text({ style, children, ...props }) {
  const nested = useContext(InsideText);
  const flat = StyleSheet.flatten(style) || {};
  // A Text inside another Text keeps inheriting the parent's face unless it asks for its own weight or family.
  const own = !nested || flat.fontWeight !== undefined || flat.fontFamily !== undefined;
  const file = own ? fontFor(style) : null;
  return (
    <RNText {...props} style={file ? [style, { fontFamily: file, fontWeight: 'normal' }] : style}>
      <InsideText.Provider value>{children}</InsideText.Provider>
    </RNText>
  );
}

export function TextInput({ style, ...props }) {
  const file = fontFor(style);
  return <RNTextInput {...props} style={file ? [style, { fontFamily: file, fontWeight: 'normal' }] : style} />;
}
