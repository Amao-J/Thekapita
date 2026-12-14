// import { View, Text, StyleSheet, FlatList, Pressable } from 'react-native';
// import { getCurrentUser, logout } from '../../state/session.js';
// import { colors, spacing, radii, typography } from '../../theme/tokens.js';

// // Placeholder module list — apps/web's src/pages/app.js reads these from
// // data-* attributes on hand-authored HTML; a real shared module registry
// // (in packages/shared, the way endpoints.js already works) is the natural
// // next step so web and mobile show the same launcher grid from one list
// // instead of two.
// const MODULES = [
//   { id: 'wallet', title: 'Pay', desc: 'Wallet, transfers & bills' },
//   { id: 'market', title: 'Market', desc: 'Buy & sell, escrowed' },
//   { id: 'ride', title: 'Ride', desc: 'Coming soon' },
//   { id: 'eats', title: 'Eats', desc: 'Coming soon' },
// ];

// export default function HomeScreen({ navigation }) {
//   const user = getCurrentUser();

//   return (
//     <View style={styles.container}>
//       <View style={styles.header}>
//         <View>
//           <Text style={styles.greeting}>Hi{user?.full_name ? `, ${user.full_name.split(' ')[0]}` : ''} 👋</Text>
//           <Text style={styles.subtitle}>What would you like to do?</Text>
//         </View>
//         <Pressable onPress={logout}>
//           <Text style={styles.logout}>Sign out</Text>
//         </Pressable>
//       </View>

//       <FlatList
//         data={MODULES}
//         keyExtractor={(item) => item.id}
//         numColumns={2}
//         columnWrapperStyle={{ gap: spacing.md }}
//         contentContainerStyle={{ gap: spacing.md }}
//         renderItem={({ item }) => (
//           <Pressable
//             style={styles.card}
//             onPress={() => {
//               if (item.id === 'wallet') navigation.navigate('Wallet');
//               // Other modules route to a shared "ComingSoon" screen once
//               // one exists — see the Building Plan's mobile section for
//               // why this avoids the vanilla scaffold's dead-route bug.
//             }}
//           >
//             <Text style={styles.cardTitle}>{item.title}</Text>
//             <Text style={styles.cardDesc}>{item.desc}</Text>
//           </Pressable>
//         )}
//       />
//     </View>
//   );
// }

// const styles = StyleSheet.create({
//   container: { flex: 1, backgroundColor: colors.surface, padding: spacing.lg },
//   header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: spacing.xl },
//   greeting: { ...typography.h2, color: colors.ink },
//   subtitle: { ...typography.body, color: colors.muted },
//   logout: { color: colors.emeraldDark, fontSize: 13, fontWeight: '600' },
//   card: {
//     flex: 1,
//     backgroundColor: colors.white,
//     borderRadius: radii.lg,
//     borderWidth: 1,
//     borderColor: colors.border,
//     padding: spacing.lg,
//     minHeight: 100,
//   },
//   cardTitle: { ...typography.label, color: colors.ink, fontSize: 16, marginBottom: spacing.xs },
//   cardDesc: { ...typography.caption, color: colors.muted },
// });




import { useCallback, useEffect, useMemo, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import {
  View,
  StyleSheet,
  ScrollView,
  Pressable,
  Modal,
  Keyboard,
} from 'react-native';
import { Text, TextInput } from '../../components/Text.jsx';
import { Ionicons } from '@react-native-vector-icons/ionicons';

import { authorizedRequest, getCurrentUser, logout } from '../../state/session.js';
import { HOME, openModule } from '../../navigation/routes.js';
import { fonts, spacing, radii, typography } from '../../theme/tokens.js';
import { useTheme } from '../../theme/ThemeProvider.jsx';
import ServiceIcon from '../../components/ServiceIcon.jsx';

const INK = '#121212';
const PLACEHOLDERS = [
  "Search 'Ride to Airport'...",
  "Search 'Order Jollof'...",
  "Search 'Pay Electricity'...",
  'Ask theKapita Brain AI...',
];

const QUICK_ACTIONS = [
  { id: 'wallet', title: 'theKapita Pay' },
  { id: 'bills', title: 'Pay Bills' },
  { id: 'rides', title: 'Book Ride' },
  { id: 'eats', title: 'Order Chow' },
  { id: 'market', title: 'Marketplace' },
];

const MODULES = [
  {
    id: 'rides',
    title: 'Rides',
    desc: 'Ride & Logistics',
  },
  {
    id: 'bills',
    title: 'Bills & Pay',
    desc: 'Utilities & Subs',
  },
  {
    id: 'eats',
    title: 'Eats',
    desc: 'Food & Bukka',
  },
  {
    id: 'haven',
    title: 'Haven',
    desc: 'Real Estate',
  },

  {
    id:'directory',
    title:'Directory',
    desc:'Business Listings',
  },
  {
    id: 'care',
    title: 'Care',
    desc: 'Healthcare',
  },
  {
    id: 'counsel',
    title: 'Counsel',
    desc: 'Legal Directory',
  },
  {
    id: 'talent',
    title: 'Talent',
    desc: 'Jobs & Hiring',
  },
  {
    id: 'brain',
    title: 'Brain AI',
    desc: 'AI Assistant',
  },
  {
    id: 'stays',
    title: 'Stays',
    desc: 'Hospitality',
  },
  {
    id: 'handy',
    title: 'Handy',
    desc: 'Skilled Artisans',
  },
  {
    id: 'market',
    title: 'Market',
    desc: 'Buy & Sell',
  },
  {
    id: 'all',
    title: 'All Apps',
    desc: 'View More',
    icon: '+12',
  },
];

// Where each module id goes lives in navigation/routes.js (one registry for Home, the inbox and push taps).

function IconButton({ styles, icon, label, onPress, badge }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.iconButton,
        pressed && styles.pressed,
      ]}
    >
      <Ionicons name={icon} size={24} color={INK} />
      {badge ? (
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{badge}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

export default function HomeScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const router = useRouter();
  const user = getCurrentUser();
  const firstName = user?.full_name?.trim().split(/\s+/)[0];

  const [search, setSearch] = useState('');
  const [placeholderIndex, setPlaceholderIndex] = useState(0);
  const [activeMenu, setActiveMenu] = useState(null);
  const [unread, setUnread] = useState(0);

  // Real unread count for the bell; refreshed every time Home comes back into view (e.g. after reading the inbox).
  useFocusEffect(
    useCallback(() => {
      let live = true;
      authorizedRequest(`${ENDPOINTS.notifications.inbox}?limit=1`)
        .then((inbox) => live && setUnread(inbox.unread || 0))
        .catch(() => {});   // the badge is cosmetic; offline just hides it
      return () => { live = false; };
    }, []),
  );

  useEffect(() => {
    const timer = setInterval(() => {
      setPlaceholderIndex((current) => (current + 1) % PLACEHOLDERS.length);
    }, 3000);

    return () => clearInterval(timer);
  }, []);

  function openApp(id) {
    setActiveMenu(null);

    if (id === 'all') {
      setActiveMenu('apps');
      return;
    }

    // Every module id resolves through navigation/routes.js; modules without a native screen open their hub screen.
    openModule(router, id);
  }

  function handleSearch() {
    const query = search.trim();

    if (!query) return;

    Keyboard.dismiss();

    // Connect this handler to your search screen or Brain AI API.
    // For now, the input and submit action work without a fake result.
    console.log('theKapita search:', query);
  }

  function handleLogout() {
    setActiveMenu(null);
    logout();
  }

  return (
    <View style={styles.container}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.scrollContent}
      >
        {/* Brand header */}
        <View style={styles.header}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="theKapita home"
            onPress={() => router.replace(HOME)}
          >
            <Text style={styles.brand}>
              <Text style={styles.brandPrefix}>the</Text>
              Kapita<Text style={styles.brandDot}>.</Text>
            </Text>
          </Pressable>

          <View style={styles.headerActions}>
            <IconButton
              styles={styles}
              icon="notifications-outline"
              label="Notifications"
              badge={unread > 0 ? (unread > 99 ? '99+' : String(unread)) : ''}
              onPress={() => openApp('notifications')}
            />

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Account settings"
              style={styles.avatar}
              onPress={() => setActiveMenu('account')}
            >
              <Text style={styles.avatarText}>
                {firstName?.charAt(0)?.toUpperCase() || 'U'}
              </Text>
            </Pressable>
          </View>
        </View>

        {/* Hero and search */}
        <View style={styles.hero}>
          <Text style={styles.greeting}>
            {firstName ? `Good to see you, ${firstName}.` : 'Welcome to theKapita.'}
          </Text>

          <Text style={styles.heroSubtitle}>
            What do you need today?
          </Text>

          <View style={styles.searchBar}>
            <Text style={styles.searchIcon}>⌕</Text>

            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder={PLACEHOLDERS[placeholderIndex]}
              placeholderTextColor="#94A3B8"
              style={styles.searchInput}
              returnKeyType="search"
              onSubmitEditing={handleSearch}
              accessibilityLabel="Search theKapita services"
            />

            {search.length > 0 ? (
              <Pressable
                accessibilityLabel="Clear search"
                onPress={() => setSearch('')}
                hitSlop={8}
              >
                <Text style={styles.clearSearch}>×</Text>
              </Pressable>
            ) : null}

            <Pressable
              accessibilityRole="button"
              onPress={handleSearch}
              style={styles.aiButton}
            >
              <Text style={styles.aiButtonText}>Ask AI</Text>
            </Pressable>
          </View>

          {/* Quick action pills */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.quickActions}
          >
            {QUICK_ACTIONS.map((item) => (
              <Pressable
                key={item.id}
                onPress={() => openApp(item.id)}
                style={({ pressed }) => [
                  styles.quickPill,
                  pressed && styles.pressed,
                ]}
              >
                <ServiceIcon id={item.id} size={20} showBackground={false} />
                <Text style={styles.quickPillText}>{item.title}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>

        {/* Service launcher */}
        <View style={styles.servicesSection}>
          <View style={styles.sectionHeading}>
            <View style={styles.sectionHeadingText}>
              <Text style={styles.sectionTitle}>
                Services & Ecosystem
              </Text>
              <Text style={styles.sectionSubtitle}>
                Everything you need, in one place.
              </Text>
            </View>

            <View style={styles.countTag}>
              <Text style={styles.countTagText}>20+ Apps</Text>
            </View>
          </View>

          <View style={styles.moduleGrid}>
            {MODULES.map((item) => (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                accessibilityLabel={`${item.title}, ${item.desc}`}
                onPress={() => openApp(item.id)}
                style={({ pressed }) => [
                  styles.moduleCard,
                  pressed && styles.moduleCardPressed,
                ]}
              >
                {item.id === 'all' ? (
                  <View style={[styles.moduleIcon, styles.allAppsIcon]}>
                    <Text style={styles.allAppsText}>{item.icon}</Text>
                  </View>
                ) : (
                  <ServiceIcon id={item.id} size={46} style={styles.moduleIconSpacing} />
                )}

                <Text
                  style={styles.moduleTitle}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.8}
                >
                  {item.title}
                </Text>

                <Text style={styles.moduleDescription} numberOfLines={2}>
                  {item.desc}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>

        {/* Account action */}
        <Pressable
          onPress={handleLogout}
          style={styles.signOutButton}
        >
          <Text style={styles.signOutText}>Sign out</Text>
        </Pressable>
      </ScrollView>

      {/* Native notification / app launcher / account panel */}
      <Modal
        visible={activeMenu !== null}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setActiveMenu(null)}
      >
        <Pressable
          style={styles.modalOverlay}
          onPress={() => setActiveMenu(null)}
        >
          <Pressable
            style={styles.modalPanel}
            onPress={(event) => event.stopPropagation()}
          >
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {activeMenu === 'apps'
                  ? 'theKapita Apps'
                  : activeMenu === 'notifications'
                    ? 'Activity & Alerts'
                    : 'Your Account'}
              </Text>

              <Pressable
                onPress={() => setActiveMenu(null)}
                hitSlop={10}
              >
                <Text style={styles.closeButton}>×</Text>
              </Pressable>
            </View>

            {activeMenu === 'apps' ? (
              <View style={styles.launcherGrid}>
                {[
                  { id: 'wallet', title: 'PayS', iconId: 'wallet' },
                  { id: 'bills', title: 'Bills', iconId: 'bills' },
                  { id: 'ride', title: 'Ride', iconId: 'rides' },
                  { id: 'eats', title: 'Eats', iconId: 'eats' },
                  { id: 'market', title: 'Market', iconId: 'market' },
                  { id: 'all', title: 'All Apps', icon: '＋' },
                ].map((item) => (
                  <Pressable
                    key={item.id}
                    style={styles.launcherItem}
                    onPress={() => openApp(item.id)}
                  >
                    {item.iconId ? (
                      <ServiceIcon id={item.iconId} size={42} />
                    ) : (
                      <Text style={styles.launcherEmoji}>{item.icon}</Text>
                    )}
                    <Text style={styles.launcherLabel}>
                      {item.title}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : activeMenu === 'notifications' ? (
              <View style={styles.emptyState}>
                <Text style={styles.emptyIcon}>♧</Text>
                <Text style={styles.emptyTitle}>
                  You're all caught up
                </Text>
                <Text style={styles.emptyDescription}>
                  Your notifications will appear here when available.
                </Text>
              </View>
            ) : (
              <View style={styles.accountPanel}>
                <Text style={styles.accountName}>
                  {user?.full_name || 'Your account'}
                </Text>
                <Text style={styles.accountEmail}>
                  {user?.email || 'Manage your account on theKapita'}
                </Text>

                <Pressable
                  onPress={() => openApp('profile')}
                  style={styles.profileButton}
                  accessibilityRole="button"
                >
                  <Text style={styles.profileButtonText}>View profile</Text>
                </Pressable>

                <Pressable
                  onPress={handleLogout}
                  style={styles.modalSignOut}
                >
                  <Text style={styles.signOutText}>Sign out</Text>
                </Pressable>
              </View>
            )}
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

function createStyles(colors) {
  const INK = colors.ink;
  const MUTED = colors.muted;
  const BORDER = colors.border;
  const SOFT = colors.surface;
  const EMERALD = colors.emerald;
  const EMERALD_DARK = colors.emeraldDark;

  return StyleSheet.create({
  profileButton: {
    marginTop: spacing.md,
    alignItems: 'center',
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: BORDER,
    paddingVertical: 13,
  },
  profileButtonText: {
    color: INK,
    fontSize: 14,
    fontWeight: '700',
  },
  container: {
    flex: 1,
    backgroundColor: colors.background,
    //  paddingTop:"8%"
  },

  scrollContent: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom:90,
  },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 52,
    marginBottom: spacing.xl,
    marginTop:spacing.xl
  },

  brand: {
    fontFamily: fonts.heading,
    fontSize: 30,
    fontWeight: '800',
    color: INK,
    letterSpacing: -0.5,
  },

  brandPrefix: {
    fontSize: 16,
    fontWeight: '400',
  },

  brandDot: {
    color: EMERALD,
  },

  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },

  iconButton: {
    width: 38,
    height: 38,
    borderRadius: 20,
    justifyContent: 'center',
    alignItems: 'center',
    position: 'relative',
  },

  headerIcon: {
    color: INK,
    fontSize: 24,
    fontWeight: '500',
  },

  badge: {
    position: 'absolute',
    right: 1,
    top: 0,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: EMERALD_DARK,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },

  badgeText: {
    color: colors.background,
    fontSize: 10,
    fontWeight: '800',
  },

  avatar: {
    width: 36,
    height: 36,
    borderRadius: 20,
    backgroundColor: EMERALD,
    borderWidth: 2,
    borderColor: EMERALD_DARK,
    justifyContent: 'center',
    alignItems: 'center',
    marginLeft: 3,
  },

  avatarText: {
    color: colors.onPrimary,
    fontSize: 15,
    fontWeight: '800',
  },

  hero: {
    marginTop: spacing.md,
    marginBottom: spacing.xl,
  },

  greeting: {
    ...typography.h2,
    color: INK,
    fontSize: 24,
    lineHeight: 31,
  },

  heroSubtitle: {
    fontFamily: fonts.heading,
    fontSize: 16,
    color: MUTED,
    marginTop: 5,
    marginBottom: 22,
    fontWeight: '500',
  },

  searchBar: {
    width: '100%',
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: BORDER,
    borderRadius: 32,
    paddingLeft: 18,
    paddingRight: 6,
    backgroundColor: colors.card,
    gap: 8,
    // web: box-shadow 0 10px 30px rgba(0,0,0,.04)
    shadowColor: '#000',
    shadowOpacity: 0.04,
    shadowRadius: 15,
    shadowOffset: { width: 0, height: 10 },
    elevation: 2,
  },

  searchIcon: {
    fontSize: 29,
    color: MUTED,
    lineHeight: 32,
  },

  searchInput: {
    flex: 1,
    minWidth: 0,
    color: INK,
    backgroundColor: colors.field,
    fontSize: 14,
    paddingVertical: 10,
  },

  clearSearch: {
    fontSize: 22,
    color: MUTED,
    paddingHorizontal: 3,
  },

  aiButton: {
    backgroundColor: EMERALD,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },

  aiButtonText: {
    color: colors.onPrimary,
    fontSize: 12,
    fontWeight: '800',
  },

  quickActions: {
    flexDirection: 'row',
    gap: 9,
    paddingTop: 17,
    paddingBottom: 5,
  },

  quickPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: SOFT,
    borderWidth: 1,
    borderColor: BORDER,
    paddingLeft: 10,
    paddingRight: 15,
    paddingVertical: 7,
    borderRadius: 20,
  },

  quickPillText: {
    color: INK,
    fontSize: 13,
    fontWeight: '600',
  },

  servicesSection: {
    width: '100%',
  },

  sectionHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 17,
  },

  sectionHeadingText: {
    flex: 1,
  },

  sectionTitle: {
    ...typography.h2,
    color: INK,
    fontSize: 22,
  },

  sectionSubtitle: {
    color: MUTED,
    fontSize: 11,
    marginTop: 4,
  },

  countTag: {
    backgroundColor: colors.successSurface,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 12,
  },

  countTagText: {
    color: EMERALD_DARK,
    fontSize: 10,
    fontWeight: '800',
  },

  moduleGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: 12,
  },

  moduleCard: {
    width: '23.5%',
    minHeight: 108,
    backgroundColor: SOFT,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: 16,
    paddingVertical: 10,
    paddingHorizontal: 6,
    justifyContent: 'center',
    alignItems: 'center',
  },

  moduleCardPressed: {
    backgroundColor: colors.card,
    borderColor: EMERALD_DARK,
    opacity: 0.85,
  },

  moduleIcon: {
    width: 46,
    height: 46,
    borderRadius: 16,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 10,
  },

  moduleIconSpacing: {
    marginBottom: 10,
  },

  moduleTitle: {
    fontFamily: fonts.heading,
    fontSize: 12,
    fontWeight: '700',
    color: INK,
    marginBottom: 2,
    alignSelf: 'stretch',
    textAlign: 'center',
  },

  moduleDescription: {
    fontSize: 10,
    lineHeight: 13,
    color: MUTED,
    alignSelf: 'stretch',
    textAlign: 'center',
  },

  allAppsIcon: {
    backgroundColor: colors.primary,
  },

  allAppsText: {
    color: colors.onPrimary,
    fontWeight: '800',
    fontSize: 17,
  },

  signOutButton: {
    alignSelf: 'center',
    padding: 14,
    marginTop: 24,
  },

  signOutText: {
    color: EMERALD_DARK,
    fontSize: 13,
    fontWeight: '700',
  },

  pressed: {
    opacity: 0.7,
  },

  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(18,18,18,0.38)',
    justifyContent: 'center',
    padding: 22,
  },

  modalPanel: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    backgroundColor: colors.card,
    borderRadius: 22,
    padding: 20,
    borderWidth: 1,
    borderColor: BORDER,
  },

  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 18,
  },

  modalTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: INK,
  },

  closeButton: {
    fontSize: 28,
    color: MUTED,
    paddingHorizontal: 4,
  },

  launcherGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: 18,
  },

  launcherItem: {
    width: '31%',
    alignItems: 'center',
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: SOFT,
  },

  launcherEmoji: {
    fontSize: 27,
    marginBottom: 7,
  },

  launcherLabel: {
    color: INK,
    fontSize: 11,
    fontWeight: '700',
  },

  emptyState: {
    alignItems: 'center',
    paddingVertical: 24,
  },

  emptyIcon: {
    fontSize: 32,
    color: EMERALD_DARK,
    marginBottom: 12,
  },

  emptyTitle: {
    color: INK,
    fontSize: 15,
    fontWeight: '800',
  },

  emptyDescription: {
    textAlign: 'center',
    color: MUTED,
    fontSize: 12,
    lineHeight: 19,
    marginTop: 7,
  },

  accountPanel: {
    paddingVertical: 8,
  },

  accountName: {
    color: INK,
    fontSize: 16,
    fontWeight: '800',
  },

  accountEmail: {
    color: MUTED,
    fontSize: 12,
    marginTop: 5,
  },

  modalSignOut: {
    marginTop: 20,
    backgroundColor: colors.successSurface,
    alignSelf: 'flex-start',
    paddingVertical: 10,
    paddingHorizontal: 15,
    borderRadius: 12,
  },
});
}
