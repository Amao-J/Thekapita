import { useEffect, useState } from 'react';
import { Share, View } from 'react-native';
import { Text } from '../Text.jsx';
import { Btn, Loading, useStyles } from '../ui.jsx';
import QrCode from '../QrCode.jsx';
import { getCurrentUser, hydrateProfile } from '../../state/session.js';
import { fonts, spacing } from '../../theme/tokens.js';

/** Receive money: a QR code for your theKapita ID (the same one the website shows) to scan, plus the ID to share. */
export default function Receive() {
  const { colors } = useStyles();
  const [user, setUser] = useState(getCurrentUser());

  useEffect(() => {
    if (!user?.kapita_id) hydrateProfile().then(setUser).catch(() => {});
  }, [user?.kapita_id]);

  if (!user?.kapita_id) return <Loading />;
  const handle = user.handle ? `@${String(user.handle).replace(/^@/, '')}` : '';
  const share = () => Share.share({ message: `Send me money on theKapita: ${user.kapita_id}${handle ? ` (${handle})` : ''}` }).catch(() => {});

  return (
    <View style={{ alignItems: 'center', gap: spacing.md }}>
      <View style={{ backgroundColor: '#ffffff', padding: 14, borderRadius: 20, borderWidth: 1, borderColor: colors.border }}>
        <QrCode value={user.kapita_id} size={190} label={`QR code containing theKapita ID ${user.kapita_id}`} />
      </View>
      <Text style={{ color: colors.ink, fontFamily: fonts.heading, fontSize: 20, fontWeight: '700' }}>{user.full_name}</Text>
      <Text selectable style={{ color: colors.muted, fontSize: 14 }}>{[handle, user.kapita_id].filter(Boolean).join(' · ')}</Text>
      <Btn style={{ alignSelf: 'stretch' }} variant="ghost" title="Share my theKapita ID" onPress={share} />
    </View>
  );
}
