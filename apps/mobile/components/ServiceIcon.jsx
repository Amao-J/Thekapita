import { LinearGradient } from 'expo-linear-gradient';
import { View } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

const backgrounds = {
  rides: ['#dcfce7', '#bbf7d0'],
  bills: ['#dbeafe', '#bfdbfe'],
  eats: ['#fef3c7', '#fde68a'],
  directory: ['#d1fae5', '#a7f3d0'],
  haven: ['#e0f2fe', '#bae6fd'],
  market: ['#ede9fe', '#ddd6fe'],
  care: ['#fee2e2', '#fecaca'],
  counsel: ['#fef3c7', '#fde68a'],
  talent: ['#e0e7ff', '#c7d2fe'],
  brain: ['#121212', '#1e293b'],
  stays: ['#ffe4e6', '#fecdd3'],
  handy: ['#fef9c3', '#fef08a'],
};

function Illustration({ id }) {
  switch (id) {
    case 'wallet':
      return (
        <>
          <Path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h12.5v15H6a2.5 2.5 0 0 1-2.5-2.5v-10z" fill="none" stroke="#121212" strokeWidth="1.8" strokeLinejoin="round" />
          <Path d="M3.5 8H17a2 2 0 0 1 2 2v7a3 3 0 0 1-3 3H6" fill="none" stroke="#121212" strokeWidth="1.8" strokeLinecap="round" />
          <Rect x="14" y="11" width="6" height="5" rx="1.5" fill="none" stroke="#121212" strokeWidth="1.8" />
          <Circle cx="17" cy="13.5" r="0.9" fill="#121212" />
        </>
      );
    case 'rides':
      return (
        <>
          <Rect x="15" y="7" width="10" height="4" rx="2" fill="#121212" />
          <Path d="m9 19 3-8h16l3 8v9H9v-9z" fill="#00b874" />
          <Path d="M12.5 12.5h15l2 5.5h-19l2-5.5z" fill="#121212" />
          <Circle cx="13.5" cy="23.5" r="2" fill="#fef08a" />
          <Circle cx="26.5" cy="23.5" r="2" fill="#fef08a" />
          <Rect x="16.5" y="22.5" width="7" height="2" rx="1" fill="#064e3b" />
          <Rect x="10.5" y="28" width="4.5" height="3.5" rx="1.5" fill="#121212" />
          <Rect x="25" y="28" width="4.5" height="3.5" rx="1.5" fill="#121212" />
        </>
      );
    case 'bills':
      return (
        <>
          <Path d="M10 7h20v26l-3.3-2.2-3.3 2.2-3.4-2.2-3.3 2.2-3.4-2.2L10 33V7z" fill="#2563eb" />
          <Rect x="14" y="12" width="12" height="2.5" rx="1.2" fill="#fff" />
          <Rect x="14" y="17" width="8" height="2.5" rx="1.2" fill="#93c5fd" />
          <Circle cx="25" cy="24" r="4.5" fill="#00d084" />
          <Path d="m23.5 24 1.1 1.1 2.2-2.2" stroke="#121212" strokeWidth="1.6" fill="none" strokeLinecap="round" />
        </>
      );
    case 'eats':
      return (
        <>
          <Path d="M8 19c0-6.2 5.4-10.5 12-10.5S32 12.8 32 19H8z" fill="#d97706" />
          <Rect x="7" y="20.5" width="26" height="3.2" rx="1.6" fill="#10b981" />
          <Rect x="8" y="25" width="24" height="4.5" rx="2.2" fill="#b45309" />
          <Circle cx="15" cy="14" r="1.2" fill="#fef3c7" />
          <Circle cx="20" cy="12.5" r="1.2" fill="#fef3c7" />
          <Circle cx="25" cy="14" r="1.2" fill="#fef3c7" />
        </>
      );
    case 'directory':
      return (
        <>
          <Path d="M20 6c-6.1 0-11 4.7-11 10.6C9 24.2 20 34 20 34s11-9.8 11-17.4C31 10.7 26.1 6 20 6z" fill="#059669" />
          <Circle cx="20" cy="16.5" r="5.5" fill="#fff" />
          <Path d="m17.6 16.5 1.7 1.7 3.3-3.3" stroke="#059669" strokeWidth="2" fill="none" strokeLinecap="round" />
        </>
      );
    case 'haven':
      return (
        <>
          <Path d="M20 7 6 18.5h4V32h20V18.5h4L20 7z" fill="#0284c7" />
          <Path d="m20 7 14 11.5h-4L20 10.2 10 18.5H6L20 7z" fill="#0369a1" />
          <Rect x="17" y="22" width="6" height="10" rx="1" fill="#f8fafc" />
          <Rect x="12.5" y="18" width="4" height="4" rx="0.8" fill="#fef08a" />
          <Rect x="23.5" y="18" width="4" height="4" rx="0.8" fill="#fef08a" />
        </>
      );
    case 'market':
      return (
        <>
          <Path d="m9 14 2 19h18l2-19H9z" fill="#7c3aed" />
          <Path d="M14 14v-3a6 6 0 0 1 12 0v3" stroke="#121212" strokeWidth="3" fill="none" strokeLinecap="round" />
          <Circle cx="16" cy="21" r="1.5" fill="#ddd6fe" />
          <Circle cx="24" cy="21" r="1.5" fill="#ddd6fe" />
        </>
      );
    case 'care':
      return (
        <>
          <Rect x="7" y="12" width="26" height="20" rx="5" fill="#dc2626" />
          <Path d="M15 12V9.5A2.5 2.5 0 0 1 17.5 7h5A2.5 2.5 0 0 1 25 9.5V12" stroke="#991b1b" strokeWidth="2.4" fill="none" />
          <Rect x="18.2" y="16" width="3.6" height="12" rx="1.2" fill="#fff" />
          <Rect x="14" y="20.2" width="12" height="3.6" rx="1.2" fill="#fff" />
        </>
      );
    case 'counsel':
      return (
        <>
          <Rect x="18.5" y="8" width="3" height="22" rx="1.5" fill="#92400e" />
          <Rect x="12" y="30" width="16" height="3" rx="1.5" fill="#78350f" />
          <Rect x="9" y="11" width="22" height="2.6" rx="1.3" fill="#b45309" />
          <Path d="m11 13.5-3.5 7h7l-3.5-7zm18 0-3.5 7h7l-3.5-7z" fill="#d97706" />
          <Path d="M7.5 20.5a3.5 3.5 0 0 0 7 0h-7zm18 0a3.5 3.5 0 0 0 7 0h-7z" fill="#78350f" />
        </>
      );
    case 'talent':
      return (
        <>
          <Path d="M15 12V9.5A2.5 2.5 0 0 1 17.5 7h5A2.5 2.5 0 0 1 25 9.5V12" stroke="#3730a3" strokeWidth="2.4" fill="none" />
          <Rect x="7" y="12" width="26" height="20" rx="4.5" fill="#4f46e5" />
          <Path d="M7 19h26v3H7z" fill="#3730a3" />
          <Rect x="17.5" y="18" width="5" height="5" rx="1.2" fill="#fbbf24" />
        </>
      );
    case 'brain':
      return (
        <>
          <Path d="m20 7 2.8 8.2L31 18l-8.2 2.8L20 29l-2.8-8.2L9 18l8.2-2.8L20 7z" fill="#00d084" />
          <Path d="m29 25 1.2 3.3 3.3 1.2-3.3 1.2L29 34l-1.2-3.3-3.3-1.2 3.3-1.2L29 25z" fill="#6ee7b7" />
          <Circle cx="11" cy="10" r="1.8" fill="#34d399" />
        </>
      );
    case 'stays':
      return (
        <>
          <Rect x="7" y="20" width="26" height="9" rx="2.5" fill="#e11d48" />
          <Path d="M9 13a3 3 0 0 1 3-3h16a3 3 0 0 1 3 3v7H9v-7z" fill="#fb7185" />
          <Rect x="11.5" y="14.5" width="7" height="4.5" rx="1.5" fill="#fff" />
          <Rect x="21.5" y="14.5" width="7" height="4.5" rx="1.5" fill="#fff" />
          <Rect x="9" y="29" width="3" height="3.5" rx="1" fill="#881337" />
          <Rect x="28" y="29" width="3" height="3.5" rx="1" fill="#881337" />
        </>
      );
    case 'handy':
      return (
        <>
          <Path d="M26.5 9.5a6.5 6.5 0 0 0-8.4 8.4l-8.6 8.6a2.5 2.5 0 0 0 3.5 3.5l8.6-8.6a6.5 6.5 0 0 0 8.4-8.4l-3.8 3.8-3.5-3.5 3.8-3.8z" fill="#ca8a04" />
          <Circle cx="11.5" cy="28.5" r="1.2" fill="#fef9c3" />
        </>
      );
    default:
      return null;
  }
}

export default function ServiceIcon({ id, size = 54, showBackground = true, style }) {
  const iconSize = showBackground ? 34 : size;
  const shape = (
    <Svg width={iconSize} height={iconSize} viewBox="0 0 40 40">
      <Illustration id={id} />
    </Svg>
  );

  if (!showBackground) return <View style={style}>{shape}</View>;

  return (
    <LinearGradient
      colors={backgrounds[id] || ['#e6fdf4', '#bbf7d0']}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={[{ width: size, height: size, borderRadius: 16, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }, style]}
    >
      {shape}
    </LinearGradient>
  );
}
