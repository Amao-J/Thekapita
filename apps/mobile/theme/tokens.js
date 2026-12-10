/**
 * Pulled directly from apps/web/css/style.css and theme.css (not invented) so mobile matches the real brand:
 *   --emerald #00d084 (primary)     --emerald-dark #008755 (pressed / dots / links)
 *   --black #121212 (ink)           --surface-gray #f8fafc      --border-color #cbd5e1
 * Muted text is slate (#64748b: the web's search icon and placeholder colour). The dark palette is theme.css.
 *
 * If the web palette changes, update here too. There is no automated check that the two stay in sync.
 */
export const colors = {
  emerald: '#00d084',
  emeraldDark: '#008755',
  ink: '#121212',
  muted: '#64748b',
  border: '#cbd5e1',
  surface: '#f8fafc',
  white: '#ffffff',
  danger: '#ff6b6b',
  warning: '#ffd93d',
};

/** Web fonts: --font-heading and --font-body. Loaded in app/_layout.jsx; applied by components/Text.jsx. */
export const fonts = { heading: 'Bricolage Grotesque', body: 'Montserrat' };

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 };

export const radii = { sm: 8, md: 12, lg: 16, pill: 999 };

export const typography = {
  h1: { fontFamily: fonts.heading, fontSize: 28, fontWeight: '700' },
  h2: { fontFamily: fonts.heading, fontSize: 20, fontWeight: '700' },
  body: { fontSize: 15, fontWeight: '400' },
  label: { fontSize: 13, fontWeight: '600' },
  caption: { fontSize: 12, fontWeight: '400' },
};
