import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'expo-router';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { Text } from '../../components/Text.jsx';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import ScreenHeader from '../../components/ScreenHeader.jsx';
import { authorizedRequest } from '../../state/session.js';
import { routeForNotification } from '../../navigation/routes.js';
import { radii, spacing } from '../../theme/tokens.js';
import { useTheme } from '../../theme/ThemeProvider.jsx';

function ago(iso) {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m`;
  if (mins < 1440) return `${Math.round(mins / 60)}h`;
  return `${Math.round(mins / 1440)}d`;
}

export default function NotificationsScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const router = useRouter();
  const [items, setItems] = useState(null);
  const [unread, setUnread] = useState(0);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const inbox = await authorizedRequest(`${ENDPOINTS.notifications.inbox}?limit=50`);
      setItems(inbox.items);
      setUnread(inbox.unread);
      setError('');
    } catch (e) {
      setError(e?.message || 'Could not load notifications.');
      setItems((current) => current ?? []);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function markRead(ids) {
    try {
      await authorizedRequest(ENDPOINTS.notifications.read, { method: 'POST', body: ids ? { ids } : {} });
    } catch { /* read state is cosmetic; the next load corrects it */ }
  }

  function open(n) {
    if (!n.read) {
      setItems((list) => list.map((x) => (x.id === n.id ? { ...x, read: true } : x)));
      setUnread((u) => Math.max(0, u - 1));
      markRead([n.id]);
    }
    const href = routeForNotification(n.data);
    if (href) router.push(href);
  }

  function markAll() {
    setItems((list) => list.map((x) => ({ ...x, read: true })));
    setUnread(0);
    markRead(null);
  }

  return (
    <View style={styles.screen}>
      <ScreenHeader
        title="Notifications"
        right={unread > 0 ? (
          <Pressable onPress={markAll} accessibilityRole="button"><Text style={styles.markAll}>Mark all read</Text></Pressable>
        ) : null}
      />
      {items === null ? (
        <ActivityIndicator style={styles.loading} color={colors.emerald} />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(n) => String(n.id)}
          contentContainerStyle={items.length ? styles.list : styles.emptyWrap}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} tintColor={colors.emerald} />}
          ListEmptyComponent={(
            <View style={styles.empty}>
              <Text style={styles.emptyTitle}>{error ? 'Could not load' : "You're all caught up"}</Text>
              <Text style={styles.emptyText}>{error || 'Receipts and alerts will appear here.'}</Text>
            </View>
          )}
          renderItem={({ item: n }) => (
            <Pressable onPress={() => open(n)} style={({ pressed }) => [styles.item, !n.read && styles.unread, pressed && styles.pressed]} accessibilityRole="button">
              {!n.read && <View style={styles.dot} />}
              <View style={styles.itemBody}>
                <View style={styles.itemTop}>
                  <Text style={styles.itemTitle} numberOfLines={1}>{n.title}</Text>
                  <Text style={styles.time}>{ago(n.created_at)}</Text>
                </View>
                <Text style={styles.itemText} numberOfLines={2}>{n.body}</Text>
                {n.data?.receipt ? <Text style={styles.cta}>View receipt ›</Text> : null}
              </View>
            </Pressable>
          )}
        />
      )}
    </View>
  );
}

function createStyles(colors) {
  return StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  loading: { marginTop: 48 },
  markAll: { color: colors.emeraldDark, fontWeight: '700', fontSize: 12 },
  list: { padding: spacing.lg, gap: spacing.sm },
  emptyWrap: { flexGrow: 1, justifyContent: 'center' },
  empty: { alignItems: 'center', padding: spacing.xxl, gap: spacing.sm },
  emptyTitle: { fontSize: 18, fontWeight: '800', color: colors.ink },
  emptyText: { color: colors.muted, textAlign: 'center' },
  item: { flexDirection: 'row', gap: spacing.md, padding: spacing.lg, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  unread: { backgroundColor: colors.successSurface, borderColor: colors.successBorder },
  pressed: { opacity: 0.85 },
  dot: { width: 9, height: 9, borderRadius: 5, backgroundColor: colors.emerald, marginTop: 6 },
  itemBody: { flex: 1, gap: 3 },
  itemTop: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md },
  itemTitle: { flex: 1, fontSize: 15, fontWeight: '800', color: colors.ink },
  time: { fontSize: 12, color: colors.muted },
  itemText: { fontSize: 13, lineHeight: 19, color: colors.muted },
  cta: { marginTop: 4, fontSize: 12, fontWeight: '800', color: colors.emeraldDark },
});
}
