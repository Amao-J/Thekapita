import { useRef, useState } from 'react';
import { Linking, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Text } from '../Text.jsx';
import { Btn, Loading, useStyles } from '../ui.jsx';
import { spacing } from '../../theme/tokens.js';

/** Scan & pay: reads another person's theKapita ID QR code (the raw `KPT-XXXXXX` text, as on the website). */
export default function Scanner({ onFound }) {
  const { colors } = useStyles();
  const [permission, requestPermission] = useCameraPermissions();
  const [hint, setHint] = useState('Point the camera at a QR code from theKapita.');
  const handled = useRef(false);

  function onScanned({ data }) {
    if (handled.current) return;
    const match = /KPT-[A-F0-9]{6}/i.exec(String(data || ''));
    if (!match) { setHint("That QR code isn't from theKapita. Try again."); return; }
    handled.current = true; // one scan only: the camera keeps firing until the sheet closes
    onFound(match[0].toUpperCase());
  }

  if (!permission) return <Loading />;
  if (!permission.granted) {
    return (
      <View style={{ gap: spacing.md, alignItems: 'center' }}>
        <Text style={{ fontSize: 36 }}>📷</Text>
        <Text style={{ color: colors.ink, textAlign: 'center' }}>theKapita needs the camera to read a QR code.</Text>
        {permission.canAskAgain
          ? <Btn style={{ alignSelf: 'stretch' }} title="Allow camera" onPress={requestPermission} />
          : <Btn style={{ alignSelf: 'stretch' }} title="Open phone settings" onPress={() => Linking.openSettings()} />}
      </View>
    );
  }
  return (
    <View style={{ gap: spacing.md }}>
      <View style={{ height: 320, borderRadius: 20, overflow: 'hidden', backgroundColor: '#000' }}>
        <CameraView style={{ flex: 1 }} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={onScanned} />
      </View>
      <Text accessibilityLiveRegion="polite" style={{ color: colors.muted, textAlign: 'center', fontSize: 13 }}>{hint}</Text>
    </View>
  );
}
