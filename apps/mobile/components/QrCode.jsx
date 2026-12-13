import { useMemo } from 'react';
import Svg, { Path } from 'react-native-svg';
import QRCode from 'qrcode/lib/core/qrcode'; // the pure-JS core: no canvas, no Node APIs

/** Draws `value` as a QR code (same content as the website's: the raw KPT- id), crisp at any size. */
export default function QrCode({ value, size = 180, color = '#121212', background = '#ffffff', label }) {
  const { path, units } = useMemo(() => {
    const { modules } = QRCode.create(value, { errorCorrectionLevel: 'M' });
    const margin = 2; // quiet zone, in modules
    let d = '';
    for (let row = 0; row < modules.size; row += 1) {
      for (let col = 0; col < modules.size; col += 1) {
        if (modules.data[row * modules.size + col]) d += `M${col + margin} ${row + margin}h1v1h-1z`;
      }
    }
    return { path: d, units: modules.size + margin * 2 };
  }, [value]);
  return (
    <Svg width={size} height={size} viewBox={`0 0 ${units} ${units}`} accessibilityRole="image" accessibilityLabel={label || `QR code for ${value}`}>
      <Path d={`M0 0h${units}v${units}h-${units}z`} fill={background} />
      <Path d={path} fill={color} shapeRendering="crispEdges" />
    </Svg>
  );
}
