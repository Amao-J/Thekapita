// import React from "react";
// import { Text,View } from "react-native";

// export default function Rides(){
// return (<View>
// <Text>rides</Text>
// </View>)
// }

import React, { createContext, useContext, useMemo, useRef, useState } from 'react';
import { Alert, Modal, ScrollView, StatusBar, StyleSheet, Pressable, View } from 'react-native';
import { Text, TextInput } from '../../components/Text.jsx';

import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { goBack, openModule, openWeb } from '../../navigation/routes.js';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { newIdempotencyKey } from '../../api/client.js';
import { authorizedRequest } from '../../state/session.js';
import { withPin } from '../../state/security.js';
import { canAfford, refreshBalanceQuietly, useWalletBalance } from '../../state/ledger.js';
import { Sheet, errorMessage } from '../../components/ui.jsx';
import RideTracker from '../../components/RideTracker.jsx';
import MyRides from '../../components/MyRides.jsx';
import { useTheme } from '../../theme/ThemeProvider.jsx';

/**
 * theKapita Ride & Courier
 * Native Expo conversion of the supplied ride.html.
 *
 * Booking, cancelling, the driver and live status are real (POST /rides/book, GET/POST /rides/{ref}); fares are the
 * server's table. Parcel & courier has no backend yet (the website's is a demo too), so it says so instead of faking it.
 */

const RideThemeContext = createContext(null);

function useRideTheme() {
  const context = useContext(RideThemeContext);
  if (!context) throw new Error('Ride components must be rendered inside RideThemeContext.');
  return context;
}

// `type` and `price` mirror the server's fare table (Backend app/api.py RIDE_FARES). The server charges its own fare;
// the booking screen shows the fare it returns. No ETA or arrival time is shown: nothing provides one yet.
const RIDE_OPTIONS = [
  { name: 'theKapita Go', type: 'kapita_go', passengers: 4, description: 'Affordable compact everyday rides', price: 2200, icon: '' },
  { name: 'theKapita Comfort', type: 'kapita_comfort', passengers: 4, description: 'Top-rated drivers & newer spacious cars', price: 3500, icon: '' },
  { name: 'theKapita Keke Express', type: 'kapita_keke_express', passengers: 3, description: 'Fast traffic-beating local commutes', price: 1200, icon: '' },
  { name: 'theKapita Executive', type: 'kapita_executive', passengers: 4, description: 'Luxury SUVs for business meetings', price: 6500, icon: '' },
];

const money = (amount) => `₦${Number(amount).toLocaleString('en-NG')}`;

function AppButton({ title, onPress, secondary = false, disabled = false, style }) {
  const { styles } = useRideTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.button,
        secondary && styles.secondaryButton,
        disabled && styles.disabledButton,
        pressed && !disabled && styles.pressed,
        style,
      ]}
    >
      <Text style={[styles.buttonText, secondary && styles.secondaryButtonText]}>
        {title}
      </Text>
    </Pressable>
  );
}

function SectionHeading({ title, subtitle }) {
  const { styles } = useRideTheme();
  return (
    <View style={styles.sectionHeading}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {!!subtitle && (
        <Text style={styles.sectionSubtitle}>{subtitle}</Text>
      )}
    </View>
  );
}

function Field({
  value,
  onChangeText,
  placeholder,
  multiline = false,
  keyboardType,
}) {
  const { styles, colors } = useRideTheme();
  return (
    <TextInput
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={colors.muted}
      multiline={multiline}
      keyboardType={keyboardType}
      style={[styles.field, multiline && styles.multilineField]}
    />
  );
}

export default function Rides() {
  const { colors, isDark } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const router = useRouter();
  const [service, setService] = useState('ride');
  const [pickup, setPickup] = useState('');
  const [destination, setDestination] = useState('');
  const [selectedRide, setSelectedRide] = useState(0);
  const [tracking, setTracking] = useState(null); // the booking being followed in the tracker sheet
  const [booking, setBooking] = useState(false);
  const [rideVersion, setRideVersion] = useState(0);
  const rideKey = useRef({ signature: '', key: '' });
  const [menuVisible, setMenuVisible] = useState(false);
  const wallet = useWalletBalance(); // the real wallet balance (was a made-up ₦245,500.00)
  const [networkOffline, setNetworkOffline] = useState(false);

  const ride = RIDE_OPTIONS[selectedRide];

  // One idempotency key per distinct request, reused if the same request is retried after a dropped connection,
  // so the same ride can never be booked (and charged) twice.
  const keyFor = () => {
    const signature = `${ride.type}|${pickup.trim()}|${destination.trim()}`;
    if (rideKey.current.signature !== signature) rideKey.current = { signature, key: newIdempotencyKey() };
    return rideKey.current.key;
  };

  const bookRide = async () => {
    setBooking(true);
    try {
      const rideKey = keyFor();
      const result = await withPin((pinHeaders) => authorizedRequest(ENDPOINTS.rides.book, {
        method: 'POST',
        headers: { 'Idempotency-Key': rideKey, ...pinHeaders },
        body: { pickup: pickup.trim(), destination: destination.trim(), ride_type: ride.type },
      }));
      refreshBalanceQuietly(); // the fare is charged when a driver is assigned
      setRideVersion((v) => v + 1);
      setTracking(result);
    } catch (err) {
      if (err?.status === 402) {
        Alert.alert('Not enough in your wallet', err.message, [
          { text: 'Not now', style: 'cancel' },
          { text: 'Add money', onPress: () => openModule(router, 'wallet') },
        ]);
      } else {
        Alert.alert('Could not book your ride', errorMessage(err, 'Please check your connection and try again.'));
      }
    } finally {
      setBooking(false);
    }
  };

  const requestRide = () => {
    if (!pickup.trim() || !destination.trim()) {
      Alert.alert('Missing location', 'Enter both pickup and destination locations.');
      return;
    }
    const enough = canAfford(ride.price);
    Alert.alert(
      `Book ${ride.name}?`,
      enough === false
        ? `The fare is ${money(ride.price)}, which is more than your wallet balance. You can add money first.`
        : `The fare of ${money(ride.price)} is charged from your wallet when a driver is assigned.`,
      [
        { text: 'Cancel', style: 'cancel' },
        enough === false
          ? { text: 'Add money', onPress: () => openModule(router, 'wallet') }
          : { text: 'Book ride', onPress: bookRide },
      ]
    );
  };

  const switchService = (next) => {
    setService(next);
    setMenuVisible(false);
  };

  return (
   <RideThemeContext.Provider value={{ styles, colors }}>
   <SafeAreaView style={styles.safe} edges={[]}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={colors.background} />

      <View style={styles.header}>
        <View style={styles.headerInnerContainer}>
            <Pressable
            onPress={() => goBack(router)}
            style={styles.headerBack}
            >
            <Text style={styles.backGlyph}>‹</Text>
            </Pressable>

            <View style={styles.headerBrand}>
            <Text style={styles.brand}>theKapita</Text>
            <Text style={styles.brandAccent}>Ride & Courier</Text>
            </View>

            <Pressable
            onPress={() => setMenuVisible(true)}
            style={styles.menuButton}
            >
            <Text style={styles.menuGlyph}>☰</Text>
            </Pressable>
        </View>
      </View>
            {networkOffline && (
        <View style={styles.networkBanner}>
          <Text style={styles.networkText}>
            No network connection. Some features may be unavailable.
          </Text>
          <Pressable onPress={() => setNetworkOffline(false)}>
            <Text style={styles.dismiss}>×</Text>
          </Pressable>
        </View>
      )}

      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.topNav}>
          {[
            { id: 'ride', label: '  Book Ride' },
            { id: 'logistics', label: '  Parcel' },
            { id: 'tracking', label: '  My Rides' },
          ].map((item) => (
            <Pressable
              key={item.id}
              onPress={() => switchService(item.id)}
              style={[
                styles.topNavItem,
                service === item.id && styles.topNavActive,
              ]}
            >
              <Text
                style={[
                  styles.topNavText,
                  service === item.id && styles.topNavTextActive,
                ]}
              >
                {item.label}
              </Text>
            </Pressable>
          ))}
        </View>

        <View style={styles.modeToggle}>
          <Pressable
            onPress={() => switchService('ride')}
            style={[
              styles.modeButton,
              service === 'ride' && styles.modeButtonActive,
            ]}
          >
            <Text
              style={[
                styles.modeText,
                service === 'ride' && styles.modeTextActive,
              ]}
            >
                Ride Hailing
            </Text>
          </Pressable>

          <Pressable
            onPress={() => switchService('logistics')}
            style={[
              styles.modeButton,
              service === 'logistics' && styles.modeButtonActive,
            ]}
          >
            <Text
              style={[
                styles.modeText,
                service === 'logistics' && styles.modeTextActive,
              ]}
            >
                Parcel & Courier
            </Text>
          </Pressable>
        </View>

        {service === 'ride' && (
          <>
            <SectionHeading
              title="Where would you like to go?"
              subtitle="Enter your pickup and destination."
            />

            <View style={styles.locationCard}>
              <View style={styles.routeRail}>
                <View style={styles.originDot} />
                <View style={styles.routeLine} />
                <View style={styles.destinationDot} />
              </View>

              <View style={styles.locationFields}>
                <View style={styles.inputWithIcon}>
                  <Text style={styles.fieldIcon}>◎</Text>
                  <View style={styles.flex}>
                    <Field
                      value={pickup}
                      onChangeText={setPickup}
                      placeholder="Pickup Location"
                    />
                  </View>
                </View>

                <View style={styles.inputWithIcon}>
                  <Text style={styles.fieldIcon}>⌖</Text>
                  <View style={styles.flex}>
                    <Field
                      value={destination}
                      onChangeText={setDestination}
                      placeholder="Where are you going?"
                    />
                  </View>
                </View>
              </View>

              <Pressable
                style={styles.swapButton}
                onPress={() => {
                  setPickup(destination);
                  setDestination(pickup);
                }}
                accessibilityLabel="Swap pickup and destination"
              >
                <Text style={styles.swapGlyph}>⇅</Text>
              </Pressable>
            </View>

            <SectionHeading
              title="Choose your ride"
              subtitle="Select the vehicle that works best for you."
            />

            {RIDE_OPTIONS.map((item, index) => (
              <Pressable
                key={item.name}
                onPress={() => setSelectedRide(index)}
                style={[
                  styles.optionCard,
                  selectedRide === index && styles.optionSelected,
                ]}
              >
                <View style={styles.vehicleIcon}>
                  <Text style={styles.vehicleEmoji}>{item.icon}</Text>
                </View>

                <View style={styles.optionInfo}>
                  <Text style={styles.optionName}>
                    {item.name}
                    <Text style={styles.passengers}>
                      {' '}· {item.passengers} seats
                    </Text>
                  </Text>
                  <Text style={styles.optionDescription}>
                    {item.description}
                  </Text>
                </View>

                <View style={styles.optionPrice}>
                  <Text style={styles.price}>{money(item.price)}</Text>
                  <View
                    style={[
                      styles.radio,
                      selectedRide === index && styles.radioSelected,
                    ]}
                  >
                    {selectedRide === index && (
                      <View style={styles.radioInner} />
                    )}
                  </View>
                </View>
              </Pressable>
            ))}

            <AppButton
              title={`Request ${ride.name}  •  ${money(ride.price)}`}
              onPress={requestRide}
              disabled={booking}
              style={styles.primaryAction}
            />
          </>
        )}
                {service === 'logistics' && (
          <>
            <SectionHeading
              title="Parcel & courier"
              subtitle="Door-to-door deliveries are coming soon."
            />
            <View style={styles.locationCard}>
              <View style={styles.locationFields}>
                <Text style={styles.splitTitle}>Not available yet</Text>
                <Text style={styles.splitDescription}>
                  We are still building parcel dispatch, so there is nothing to book here for now. Taxi rides work today.
                  Businesses can already create deliveries with the Logistics API dashboard.
                </Text>
              </View>
            </View>
            <AppButton title="Book a ride instead" onPress={() => switchService('ride')} style={styles.primaryAction} />
            <AppButton
              title="Logistics API dashboard"
              secondary
              onPress={() => openWeb('logistics_business_api_dashboard.html')}
            />
          </>
        )}

        {service === 'tracking' && (
          <>
            <SectionHeading
              title="My rides"
              subtitle="Tap a ride to follow it live."
            />
            <MyRides version={rideVersion} onOpen={setTracking} />
          </>
        )}
      </ScrollView>

      <Sheet visible={Boolean(tracking)} title="Your ride" onClose={() => setTracking(null)}>
        {tracking ? <RideTracker booking={tracking} onClose={() => setTracking(null)} onChanged={() => setRideVersion((v) => v + 1)} /> : null}
      </Sheet>

      <Modal
        visible={menuVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setMenuVisible(false)}
      >
        <Pressable
          style={styles.modalOverlay}
          onPress={() => setMenuVisible(false)}
        >
          <Pressable style={styles.menuSheet} onPress={() => {}}>
            <Text style={styles.menuSheetTitle}>
              theKapita services
            </Text>

            <View style={styles.walletBalance}>
              <Text style={styles.balanceLabel}>
                Available Wallet Balance
              </Text>
              <Text style={styles.balanceAmount}>{wallet.display}</Text>
            </View>

            <Pressable
              style={styles.menuRow}
              onPress={() => switchService('ride')}
            >
              <Text style={styles.menuRowText}>
                🚕  Book a Taxi Ride
              </Text>
            </Pressable>

            <Pressable
              style={styles.menuRow}
              onPress={() => switchService('logistics')}
            >
              <Text style={styles.menuRowText}>
                📦  Parcel & Courier (soon)
              </Text>
            </Pressable>

            <Pressable
              style={styles.menuRow}
              onPress={() => switchService('tracking')}
            >
              <Text style={styles.menuRowText}>
                📍  My Rides
              </Text>
            </Pressable>

            <Pressable
              style={styles.menuRow}
              onPress={() => {
                setMenuVisible(false);
                openModule(router, 'wallet');
              }}
            >
              <Text style={styles.menuRowText}>
                💳  theKapita Pay Wallet
              </Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </SafeAreaView>
    </RideThemeContext.Provider>
  );
}

function createStyles(colors) {
  const GREEN = colors.emeraldDark;
  const DARK = colors.ink;
  const MUTED = colors.muted;
  const BORDER = colors.border;
  const BG = colors.background;

  return StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: BG,
    // marginBottom:"0%"
  },
  header: {
    minHeight: 62,
    height:"13%",
    paddingHorizontal: 16,
    backgroundColor: colors.card,
    flexDirection: 'row',
    alignItems: 'flex-end',
    borderBottomWidth: 1,
    borderBottomColor: BORDER,
    // marginTop:50
  },
  headerInnerContainer:{
    flexDirection:"row",
    marginBottom:"2.5%",
    // borderWidth:1,
    // borderColor:"green",
    alignItems:"center"
  },
  headerBack: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backGlyph: {
    fontSize: 30,
    color: DARK,
    lineHeight: 32,
    marginTop: -3,
  },
  headerBrand: {
    flex: 1,
    marginLeft: 10,
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 5,
  },
  brand: {
    color: DARK,
    fontSize: 16,
    fontWeight: '800',
  },
  brandAccent: {
    color: GREEN,
    fontSize: 14,
    fontWeight: '700',
  },
  menuButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuGlyph: {
    fontSize: 21,
    color: DARK,
  },
  networkBanner: {
    backgroundColor: colors.errorSurface,
    paddingHorizontal: 16,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
  },
  networkText: {
    flex: 1,
    color: colors.danger,
    fontSize: 12,
  },
  dismiss: {
    color: colors.danger,
    fontSize: 22,
    paddingHorizontal: 5,
  },
  content: {
    padding: 16,
    paddingBottom: 36,
  },
  topNav: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    padding: 4,
    borderRadius: 14,
    marginBottom: 14,
  },
  topNavItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 11,
    borderRadius: 11,
  },
  topNavActive: {
    backgroundColor: colors.card,
    shadowColor: '#15251c',
    shadowOpacity: 0.07,
    shadowRadius: 5,
    elevation: 2,
  },
  topNavText: {
    fontSize: 11,
    color: MUTED,
    fontWeight: '700',
  },
  topNavTextActive: {
    color: GREEN,
  },
  modeToggle: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderRadius: 13,
    padding: 4,
    marginBottom: 16,
  },
  modeButton: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
  },
  modeButtonActive: {
    backgroundColor: colors.card,
  },
  modeText: {
    color: MUTED,
    fontSize: 12,
    fontWeight: '700',
  },
  modeTextActive: {
    color: GREEN,
  },
  aiBanner: {
    // backgroundColor: '#eaf7f0',
    backgroundColor: colors.card,

    borderColor: BORDER,
    borderWidth: 1,
    borderRadius: 14,
    padding: 13,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 22,
  },
  aiIcon: {
    color: GREEN,
    fontSize: 24,
    fontWeight: '800',
  },
  aiCopy: {
    flex: 1,
  },
  aiTitle: {
    color: DARK,
    fontSize: 12,
    fontWeight: '800',
    marginBottom: 3,
  },
  aiText: {
    color: MUTED,
    fontSize: 11,
    lineHeight: 16,
  },
  aiAction: {
    color: GREEN,
    fontSize: 11,
    fontWeight: '800',
  },
  sectionHeading: {
    marginTop: 8,
    marginBottom: 11,
  },
  sectionTitle: {
    color: DARK,
    fontSize: 18,
    fontWeight: '800',
  },
  sectionSubtitle: {
    color: MUTED,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 4,
  },
  locationCard: {
    backgroundColor: colors.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: BORDER,
    padding: 13,
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 16,
  },
  routeRail: {
    width: 20,
    alignItems: 'center',
    marginRight: 7,
    paddingVertical: 13,
  },
  originDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: GREEN,
  },
  routeLine: {
    width: 1,
    height: 34,
    backgroundColor: BORDER,
    marginVertical: 3,
  },
  destinationDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
    borderWidth: 2,
    borderColor: GREEN,
    backgroundColor: colors.card,
  },
  locationFields: {
    flex: 1,
  },
  inputWithIcon: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 51,
    borderBottomWidth: 1,
    borderBottomColor: BORDER,
  },
  fieldIcon: {
    width: 24,
    color: GREEN,
    fontSize: 18,
    fontWeight: '700',
  },
  flex: {
    flex: 1,
  },
  field: {
    color: DARK,
    fontSize: 13,
    minHeight: 45,
    paddingHorizontal: 0,
    paddingVertical: 10,
  },
  multilineField: {
    minHeight: 80,
    textAlignVertical: 'top',
  },
  swapButton: {
    width: 32,
    height: 32,
    borderRadius: 9,
    backgroundColor: colors.successSurface,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 5,
  },
  swapGlyph: {
    color: GREEN,
    fontSize: 21,
    fontWeight: '700',
  },
  splitBanner: {
    // backgroundColor: '#fff',

    backgroundColor: colors.card,

    borderRadius: 15,
    padding: 13,
    borderWidth: 1,
    borderColor: BORDER,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 22,
  },
  splitIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: colors.successSurface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  splitIconText: {
    color: GREEN,
    fontSize: 24,
    fontWeight: '800',
  },
  splitTitle: {
    color: GREEN,
    fontSize: 13,
    fontWeight: '800',
  },
  splitDescription: {
    color: MUTED,
    fontSize: 11,
    lineHeight: 16,
    marginTop: 3,
  },
  saveBadge: {
    backgroundColor: colors.successSurface,
    color: GREEN,
    overflow: 'hidden',
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 5,
    fontSize: 9,
    fontWeight: '900',
  },
  optionCard: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: 14,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 9,
  },
  optionSelected: {
    borderColor: GREEN,
    backgroundColor: colors.successSurface,
  },
  vehicleIcon: {
    width: 46,
    height: 46,
    borderRadius: 13,
    backgroundColor: colors.successSurface,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 11,
  },
  vehicleEmoji: {
    fontSize: 24,
  },
  optionInfo: {
    flex: 1,
  },
  optionName: {
    color: DARK,
    fontSize: 13,
    fontWeight: '800',
  },
  passengers: {
    color: MUTED,
    fontSize: 11,
    fontWeight: '500',
  },
  optionDescription: {
    color: MUTED,
    fontSize: 10,
    marginTop: 4,
    lineHeight: 14,
  },
  optionEta: {
    color: GREEN,
    fontSize: 10,
    fontWeight: '700',
    marginTop: 4,
  },
  optionPrice: {
    alignItems: 'flex-end',
    marginLeft: 7,
  },
  price: {
    color: DARK,
    fontSize: 14,
    fontWeight: '900',
  },
  arrival: {
    color: MUTED,
    fontSize: 10,
    marginTop: 4,
  },
  radio: {
    width: 17,
    height: 17,
    borderRadius: 9,
    borderWidth: 1.5,
    borderColor: BORDER,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 7,
    alignSelf: 'flex-end',
  },
  radioSelected: {
    borderColor: GREEN,
  },
  radioInner: {
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: GREEN,
  },
  button: {
    backgroundColor: colors.primary,
    borderRadius: 13,
    minHeight: 49,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: {
    color: colors.onPrimary,
    fontSize: 13,
    fontWeight: '800',
  },
  secondaryButton: {
    backgroundColor: colors.successSurface,
    minHeight: 36,
    paddingHorizontal: 10,
    borderRadius: 9,
  },
  secondaryButtonText: {
    color: GREEN,
    fontSize: 11,
  },
  disabledButton: {
    opacity: 0.5,
  },
  pressed: {
    opacity: 0.82,
  },
  primaryAction: {
    marginTop: 12,
    marginBottom: 20,
  },
  packageGrid: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 20,
  },
  packageCard: {
    flex: 1,
    minHeight: 142,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: 13,
    padding: 9,
    alignItems: 'center',
  },
  packageEmoji: {
    fontSize: 23,
    marginBottom: 7,
  },
  packageName: {
    color: DARK,
    fontSize: 11,
    fontWeight: '800',
    textAlign: 'center',
  },
  packageDetail: {
    color: MUTED,
    fontSize: 10,
    marginTop: 5,
    textAlign: 'center',
  },
  packagePrice: {
    color: GREEN,
    fontSize: 12,
    fontWeight: '900',
    marginTop: 8,
  },
  speedCard: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: 13,
    padding: 13,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 9,
  },
  speedTitle: {
    color: DARK,
    fontSize: 12,
    fontWeight: '800',
  },
  speedDetail: {
    color: MUTED,
    fontSize: 10,
    marginTop: 4,
  },
  speedBadge: {
    color: MUTED,
    backgroundColor: colors.surface,
    fontSize: 9,
    fontWeight: '900',
    paddingHorizontal: 7,
    paddingVertical: 5,
    borderRadius: 5,
  },
  expressBadge: {
    color: colors.danger,
    backgroundColor: colors.errorSurface,
  },
  vendorCard: {
    backgroundColor: colors.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: BORDER,
    padding: 12,
    marginTop: 12,
    marginBottom: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  vendorIcon: {
    fontSize: 25,
  },
  vendorTitle: {
    color: DARK,
    fontSize: 11,
    fontWeight: '800',
  },
  vendorText: {
    color: MUTED,
    fontSize: 10,
    lineHeight: 15,
    marginTop: 4,
  },
  trackingCard: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: 16,
    padding: 14,
  },
  trackingHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  liveBadge: {
    backgroundColor: colors.successSurface,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: GREEN,
  },
  liveText: {
    color: GREEN,
    fontSize: 9,
    fontWeight: '900',
  },
  trackingCode: {
    color: MUTED,
    fontSize: 10,
    fontWeight: '700',
  },
  timeline: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginVertical: 28,
  },
  timelineStep: {
    alignItems: 'center',
    width: 72,
  },
  timelineCircleDone: {
    width: 31,
    height: 31,
    borderRadius: 16,
    backgroundColor: GREEN,
    alignItems: 'center',
    justifyContent: 'center',
  },
  timelineCircleActive: {
    width: 31,
    height: 31,
    borderRadius: 16,
    backgroundColor: colors.successSurface,
    borderWidth: 2,
    borderColor: GREEN,
    alignItems: 'center',
    justifyContent: 'center',
  },
  timelineCircle: {
    width: 31,
    height: 31,
    borderRadius: 16,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  timelineCheck: {
    color: colors.onPrimary,
    fontWeight: '900',
  },
  timelineTruck: {
    color: GREEN,
    fontWeight: '900',
  },
  timelineLabel: {
    color: MUTED,
    fontSize: 10,
    marginTop: 7,
  },
  timelineLabelActive: {
    color: GREEN,
    fontSize: 10,
    fontWeight: '800',
    marginTop: 7,
  },
  timelineConnectorActive: {
    flex: 1,
    height: 2,
    backgroundColor: GREEN,
    marginBottom: 17,
  },
  timelineConnector: {
    flex: 1,
    height: 2,
    backgroundColor: BORDER,
    marginBottom: 17,
  },
  driverCard: {
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingTop: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  driverAvatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.successSurface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  driverInitials: {
    color: GREEN,
    fontWeight: '900',
    fontSize: 15,
  },
  driverName: {
    color: DARK,
    fontSize: 13,
    fontWeight: '800',
  },
  rating: {
    color: '#d28b18',
    fontSize: 11,
  },
  driverMeta: {
    color: MUTED,
    fontSize: 10,
    marginTop: 4,
  },
  callButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: colors.successSurface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  callGlyph: {
    color: GREEN,
    fontSize: 18,
  },
  otpCard: {
    backgroundColor: colors.successSurface,
    borderRadius: 12,
    padding: 12,
    marginTop: 16,
    flexDirection: 'row',
    gap: 10,
  },
  otpIcon: {
    color: GREEN,
    fontSize: 21,
    fontWeight: '900',
  },
  otpTitle: {
    color: DARK,
    fontSize: 11,
    fontWeight: '800',
  },
  otpDescription: {
    color: MUTED,
    fontSize: 10,
    lineHeight: 15,
    marginTop: 4,
  },
  otpCode: {
    color: GREEN,
    fontSize: 22,
    fontWeight: '900',
    letterSpacing: 4,
    marginTop: 5,
  },
  demoNote: {
    color: MUTED,
    fontSize: 10,
    lineHeight: 15,
    marginTop: 14,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(8,20,13,0.48)',
    justifyContent: 'flex-end',
    padding: 12,
  },
  modalCard: {
    backgroundColor: colors.card,
    borderRadius: 20,
    padding: 17,
    paddingBottom: 22,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 15,
  },
  modalTitle: {
    color: DARK,
    fontSize: 18,
    fontWeight: '900',
  },
  modalSubtitle: {
    color: MUTED,
    fontSize: 11,
    marginTop: 4,
  },
  closeGlyph: {
    color: MUTED,
    fontSize: 28,
    paddingHorizontal: 5,
    marginTop: -7,
  },
  contactHint: {
    color: MUTED,
    fontSize: 10,
    marginTop: 10,
    marginBottom: 4,
  },
  contactRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: BORDER,
    gap: 10,
  },
  contactAvatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: colors.successSurface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  contactInitials: {
    color: GREEN,
    fontWeight: '900',
  },
  contactName: {
    color: DARK,
    fontSize: 12,
    fontWeight: '800',
  },
  contactEmail: {
    color: MUTED,
    fontSize: 10,
    marginTop: 3,
  },
  addContact: {
    color: GREEN,
    fontSize: 11,
    fontWeight: '800',
  },
  addedContact: {
    color: colors.onPrimary,
    backgroundColor: colors.primary,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 7,
    overflow: 'hidden',
  },
  fareSummary: {
    backgroundColor: colors.surface,
    borderRadius: 11,
    padding: 12,
    marginVertical: 14,
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginVertical: 5,
  },
  summaryLabel: {
    color: MUTED,
    fontSize: 11,
  },
  summaryValue: {
    color: DARK,
    fontSize: 12,
    fontWeight: '800',
  },
  shareValue: {
    color: GREEN,
    fontSize: 12,
    fontWeight: '900',
  },
  menuSheet: {
    backgroundColor: colors.card,
    borderRadius: 18,
    padding: 17,
    marginBottom: 20,
  },
  menuSheetTitle: {
    color: DARK,
    fontSize: 17,
    fontWeight: '900',
    marginBottom: 12,
  },
  walletBalance: {
    backgroundColor: '#10251b',
    borderRadius: 13,
    padding: 14,
    marginBottom: 8,
  },
  balanceLabel: {
    color: '#c4d7cb',
    fontSize: 10,
  },
  balanceAmount: {
    color: '#fff',
    fontSize: 21,
    fontWeight: '900',
    marginTop: 5,
  },
  menuRow: {
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: BORDER,
  },
  menuRowText: {
    color: DARK,
    fontSize: 13,
    fontWeight: '700',
  },
});
}