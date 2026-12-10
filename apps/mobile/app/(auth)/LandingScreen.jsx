import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated as RNAnimated,
  FlatList,
  ImageBackground,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { Text } from '../../components/Text.jsx';
import { useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@react-native-vector-icons/ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SIGN_IN, openWeb } from '../../navigation/routes.js';
import { fonts } from '../../theme/tokens.js';

/**
 * First screen before signing in. It is the website's mobile view (apps/web/landingpage.html, `.mobile-app`):
 * a dark splash with the logo and a spinner, then full-bleed photo slides with a chip, headline and one line of copy,
 * progress dots, a "Next / Get Started" pill and "Skip". Colours, copy and photos are the same as the web.
 * It is always dark, like the web version, whatever the app theme is.
 */
const EMERALD = '#00d084';
const INK = '#0b0f14';
const SPLASH_MS = 2400;

const SLIDES = [
  { icon: 'apps', chip: 'Welcome', lead: ['One super app.', 'Every '], em: 'essential.', copy: 'Wallet, food, home, shopping and rides. One verified identity.', img: 'https://images.unsplash.com/photo-1744880034743-7d75853080ea?q=80&w=1000&auto=format&fit=crop', fallback: ['#00805a', '#0b1220'] },
  { icon: 'wallet', chip: 'Wallet', lead: ['Money, '], em: 'simplified.', copy: 'Send, split and hold funds in escrow.', img: 'https://images.unsplash.com/photo-1563013544-824ae1b704d3?q=80&w=1000&auto=format&fit=crop', fallback: ['#00805a', '#0b1220'] },
  { icon: 'flash', chip: 'Bills', lead: ['Pay bills in '], em: 'seconds.', copy: 'Airtime, data, power and TV. Instant receipts.', img: 'https://images.unsplash.com/photo-1675542389698-cb2ed09511fa?q=80&w=1000&auto=format&fit=crop', fallback: ['#1e3a5f', '#0b1220'] },
  { icon: 'restaurant', chip: 'Restaurant', lead: ['Hungry? '], em: 'Sorted.', copy: 'Order, reserve and track your food live.', img: 'https://images.unsplash.com/photo-1763048443535-1243379234e2?q=80&w=1000&auto=format&fit=crop', fallback: ['#7c2d12', '#0b1220'] },
  { icon: 'home', chip: 'Haven', lead: ['Find a home, '], em: 'safely.', copy: 'Verified property, protected by escrow.', img: 'https://images.unsplash.com/photo-1658872180512-7ee222963246?q=80&w=1000&auto=format&fit=crop', fallback: ['#0f766e', '#0b1220'] },
  { icon: 'storefront', chip: 'Marketplace', lead: ['Shop with '], em: 'confidence.', copy: 'Verified merchants and buyer protection.', img: 'https://images.unsplash.com/photo-1783343982687-4c169ab0cf23?q=80&w=1000&auto=format&fit=crop', fallback: ['#4c1d95', '#0b1220'] },
  { icon: 'cube', chip: 'Logistics', lead: ['Rides and parcels, '], em: 'on time.', copy: 'Live tracking with OTP delivery.', img: 'https://plus.unsplash.com/premium_photo-1661962991947-515784607187?q=80&w=1000&auto=format&fit=crop', fallback: ['#334155', '#0b1220'] },
];

// The splash plays once per app launch; coming back to this screen from Sign in goes straight to the slides.
let splashPlayed = false;

function Brand({ size, prefixSize, style }) {
  return (
    <Text style={[{ color: '#fff', fontFamily: fonts.heading, fontSize: size, fontWeight: '800', letterSpacing: -size / 30 }, style]}>
      <Text style={{ fontSize: prefixSize, fontWeight: '500' }}>the</Text>Kapita<Text style={{ color: EMERALD }}>.</Text>
    </Text>
  );
}

function Splash({ opacity, hidden }) {
  const pop = useRef(new RNAnimated.Value(0)).current;
  const spin = useRef(new RNAnimated.Value(0)).current;
  const insets = useSafeAreaInsets();
  useEffect(() => {
    RNAnimated.timing(pop, { toValue: 1, duration: 900, useNativeDriver: true }).start();
    const loop = RNAnimated.loop(RNAnimated.timing(spin, { toValue: 1, duration: 800, easing: (t) => t, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [pop, spin]);
  const popStyle = { opacity: pop, transform: [{ translateY: pop.interpolate({ inputRange: [0, 1], outputRange: [14, 0] }) }, { scale: pop.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) }] };
  return (
    <RNAnimated.View pointerEvents={hidden ? 'none' : 'auto'} style={[StyleSheet.absoluteFill, styles.splash, { opacity }]}>
      <LinearGradient colors={['rgba(0,208,132,0.30)', 'rgba(11,15,20,0)']} style={styles.splashGlow} />
      <RNAnimated.View style={popStyle}><Brand size={46} prefixSize={22} /></RNAnimated.View>
      <RNAnimated.Text style={[styles.tagline, popStyle]}>One super app. Every essential.</RNAnimated.Text>
      <RNAnimated.View
        accessibilityRole="progressbar"
        accessibilityLabel="Loading"
        style={[styles.spinner, { transform: [{ rotate: spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }] }]}
      />
      <Text style={[styles.splashFoot, { bottom: 36 + insets.bottom }]}>LOADING YOUR WORLD</Text>
    </RNAnimated.View>
  );
}

function SlideBody({ slide, active, bottom }) {
  const t = useRef(new RNAnimated.Value(active ? 1 : 0)).current;
  useEffect(() => {
    RNAnimated.timing(t, { toValue: active ? 1 : 0, duration: 600, delay: active ? 100 : 0, useNativeDriver: true }).start();
  }, [active, t]);
  return (
    <RNAnimated.View style={[styles.slideBody, { bottom, opacity: t, transform: [{ translateY: t.interpolate({ inputRange: [0, 1], outputRange: [22, 0] }) }] }]}>
      <View style={styles.chip}>
        <View style={styles.chipIcon}><Ionicons name={slide.icon} size={16} color="#121212" /></View>
        <Text style={styles.chipText}>{slide.chip}</Text>
      </View>
      <Text style={styles.h2}>
        {slide.lead.map((line, i) => (i === 0 ? line : `\n${line}`)).join('')}
        <Text style={{ color: EMERALD }}>{slide.em}</Text>
      </Text>
      <Text style={styles.copy}>{slide.copy}</Text>
    </RNAnimated.View>
  );
}

export default function LandingScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const listRef = useRef(null);
  const [index, setIndex] = useState(0);
  const [ready, setReady] = useState(splashPlayed);
  const fade = useRef(new RNAnimated.Value(splashPlayed ? 1 : 0)).current;
  const last = SLIDES.length - 1;

  useEffect(() => {
    if (splashPlayed) return undefined;
    const id = setTimeout(() => {
      splashPlayed = true;
      setReady(true);
      RNAnimated.timing(fade, { toValue: 1, duration: 700, useNativeDriver: true }).start();
    }, SPLASH_MS);
    return () => clearTimeout(id);
  }, [fade]);

  const onScroll = useCallback((e) => {
    const i = Math.round(e.nativeEvent.contentOffset.x / width);
    if (i >= 0 && i <= last) setIndex((prev) => (prev === i ? prev : i));
  }, [width, last]);

  const goSignIn = (mode) => router.push({ pathname: SIGN_IN, params: { mode } });
  const next = () => {
    if (index >= last) goSignIn('signup');
    else listRef.current?.scrollToOffset({ offset: (index + 1) * width, animated: true });
  };

  const controlsHeight = 176 + insets.bottom;

  return (
    <View style={styles.root}>
      <StatusBar style="light" />
      <View style={[StyleSheet.absoluteFill, { opacity: 1 }]}>
        <RNAnimated.View style={[StyleSheet.absoluteFill, { opacity: fade }]}>
          <FlatList
            ref={listRef}
            data={SLIDES}
            keyExtractor={(s) => s.chip}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            onScroll={onScroll}
            scrollEventThrottle={16}
            getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
            renderItem={({ item, index: i }) => (
              <View style={{ width }}>
                <LinearGradient colors={item.fallback} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
                <ImageBackground source={{ uri: item.img }} style={StyleSheet.absoluteFill} resizeMode="cover" />
                <LinearGradient
                  colors={['rgba(8,11,16,0.55)', 'rgba(8,11,16,0.05)', 'rgba(8,11,16,0.55)', 'rgba(8,11,16,0.97)']}
                  locations={[0, 0.28, 0.58, 1]}
                  style={StyleSheet.absoluteFill}
                />
                <SlideBody slide={item} active={index === i} bottom={controlsHeight} />
              </View>
            )}
          />

          <View pointerEvents="box-none" style={[styles.top, { paddingTop: 18 + insets.top }]}>
            <Brand size={20} prefixSize={12} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Skip introduction"
              onPress={() => goSignIn('signin')}
              style={[styles.skip, index === last && { opacity: 0 }]}
              disabled={index === last}
            >
              <Text style={styles.skipText}>Skip</Text>
            </Pressable>
          </View>

          <View style={[styles.controls, { paddingBottom: 28 + insets.bottom }]}>
            <View style={styles.dots}>
              {SLIDES.map((s, i) => <View key={s.chip} style={[styles.dot, i === index && styles.dotActive]} />)}
            </View>
            <Pressable accessibilityRole="button" onPress={next} style={({ pressed }) => [styles.next, pressed && { transform: [{ scale: 0.98 }] }]}>
              <Text style={styles.nextText}>{index === last ? 'Get Started' : 'Next'}</Text>
              <View style={styles.nextArrow}><Ionicons name="arrow-forward" size={22} color={EMERALD} /></View>
            </Pressable>
            {index === last ? (
              <Text style={styles.hint}>
                <Text onPress={() => goSignIn('signin')} style={styles.hintLink}>I already have an account</Text>
                {'  ·  '}
                <Text onPress={() => openWeb('terms.html')} style={styles.hintLink}>Terms</Text>
              </Text>
            ) : (
              <Text style={styles.hint}>Swipe to explore</Text>
            )}
          </View>
        </RNAnimated.View>
      </View>

      <Splash opacity={RNAnimated.subtract(1, fade)} hidden={ready} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: INK },
  splash: { alignItems: 'center', justifyContent: 'center', backgroundColor: INK },
  splashGlow: { position: 'absolute', top: 0, left: 0, right: 0, height: '60%' },
  tagline: { marginTop: 10, fontSize: 13, fontWeight: '600', color: 'rgba(255,255,255,0.6)' },
  spinner: { marginTop: 44, width: 34, height: 34, borderRadius: 17, borderWidth: 3, borderColor: 'rgba(255,255,255,0.12)', borderTopColor: EMERALD },
  splashFoot: { position: 'absolute', fontSize: 11, fontWeight: '600', letterSpacing: 1.2, color: 'rgba(255,255,255,0.35)' },
  top: { position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 24 },
  skip: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 100, backgroundColor: 'rgba(255,255,255,0.14)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.2)' },
  skipText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  slideBody: { position: 'absolute', left: 0, right: 0, paddingHorizontal: 28 },
  chip: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: 'rgba(255,255,255,0.14)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.24)', paddingVertical: 6, paddingLeft: 6, paddingRight: 14, borderRadius: 100, marginBottom: 18 },
  chipIcon: { width: 28, height: 28, borderRadius: 14, backgroundColor: EMERALD, alignItems: 'center', justifyContent: 'center' },
  chipText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  h2: { color: '#fff', fontFamily: fonts.heading, fontSize: 38, lineHeight: 40, fontWeight: '800', letterSpacing: -1.2, marginBottom: 10 },
  copy: { color: 'rgba(255,255,255,0.8)', fontSize: 15, lineHeight: 22, maxWidth: 320 },
  controls: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 24 },
  dots: { flexDirection: 'row', justifyContent: 'center', gap: 6, marginBottom: 22 },
  dot: { width: 6, height: 6, borderRadius: 100, backgroundColor: 'rgba(255,255,255,0.3)' },
  dotActive: { width: 24, backgroundColor: EMERALD },
  next: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: EMERALD, borderRadius: 100, paddingVertical: 8, paddingLeft: 28, paddingRight: 8 },
  nextText: { color: '#121212', fontFamily: fonts.heading, fontSize: 16, fontWeight: '800' },
  nextArrow: { width: 48, height: 48, borderRadius: 24, backgroundColor: '#121212', alignItems: 'center', justifyContent: 'center' },
  hint: { textAlign: 'center', marginTop: 14, fontSize: 12, fontWeight: '600', color: 'rgba(255,255,255,0.45)' },
  hintLink: { color: 'rgba(255,255,255,0.85)', fontWeight: '700' },
});
