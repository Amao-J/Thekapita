import { Alert, Switch, View } from 'react-native';
import { Text } from '../Text.jsx';
import { Btn, errorMessage, useStyles } from '../ui.jsx';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { authorizedRequest } from '../../state/session.js';
import { pickPhotos, uploadPhoto } from '../../state/photos.js';
import { fonts, spacing } from '../../theme/tokens.js';

export const CATEGORIES = [
  { value: 'buka', label: 'Authentic Local Buka' },
  { value: 'fine', label: 'Fine Dining Restaurant' },
  { value: 'grill', label: 'Grills & Suya Spot' },
  { value: 'bakery', label: 'Bakery & Pastries' },
];

export const vendorApi = ENDPOINTS.food.vendor;
export const call = (path, method, body) => authorizedRequest(path, method ? { method, body } : undefined);
export const fail = (err) => Alert.alert('Something went wrong', errorMessage(err));
export const confirmDelete = (title, onYes) => Alert.alert(title, undefined, [
  { text: 'Cancel', style: 'cancel' },
  { text: 'Delete', style: 'destructive', onPress: onYes },
]);

/** Picks one photo and uploads it. Resolves to the saved fields, or null if nothing was picked. */
export async function pickAndUpload(issueUrl, confirmUrl) {
  const { photos, skipped } = await pickPhotos(1);
  if (!photos.length) {
    if (skipped) Alert.alert('Unsupported photo', 'Use a JPEG, PNG or WebP picture.');
    return null;
  }
  return uploadPhoto(photos[0], {
    issue: (spec) => call(issueUrl, 'POST', spec),
    confirm: (key) => call(confirmUrl, 'POST', { key }),
  });
}

export function Heading({ children }) {
  const { colors } = useStyles();
  return <Text accessibilityRole="header" style={{ color: colors.ink, fontFamily: fonts.heading, fontSize: 17, fontWeight: '700' }}>{children}</Text>;
}

export function Muted({ children, style }) {
  const { colors } = useStyles();
  return <Text style={[{ color: colors.muted, fontSize: 12 }, style]}>{children}</Text>;
}

export function Toggle({ label, value, onChange, showLabel = false }) {
  const { colors } = useStyles();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md }}>
      {showLabel ? <Text style={{ color: colors.ink, fontSize: 13, flex: 1 }}>{label}</Text> : null}
      <Switch value={value} onValueChange={onChange} accessibilityLabel={label} trackColor={{ true: colors.emerald, false: colors.border }} />
    </View>
  );
}

export function Small({ title, onPress, variant = 'ghost', disabled }) {
  return <Btn title={title} onPress={onPress} variant={variant} disabled={disabled} style={{ minHeight: 36, paddingHorizontal: 12, borderRadius: 10 }} />;
}
