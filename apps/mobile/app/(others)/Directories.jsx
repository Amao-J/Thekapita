import { useCallback, useEffect, useState } from 'react';
import { Alert, Linking, Platform, Pressable, View } from 'react-native';
import { Text } from '../../components/Text.jsx';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { authorizedRequest } from '../../state/session.js';
import {
  Badge, Btn, Card, Empty, ErrorBox, Field, Loading, Pills, Screen, Sheet, Tabs, errorMessage, useLoad, useStyles,
} from '../../components/ui.jsx';
import { spacing } from '../../theme/tokens.js';

/**
 * Directories, native. Same API as apps/web/src/pages/directory.js: search verified businesses and professionals,
 * call or navigate to them, read and leave reviews, save, report, and list your own business (reviewed before it goes live).
 */
const CATEGORIES = [
  { value: 'all', label: 'All' }, { value: 'businesses', label: 'Businesses' }, { value: 'hospitals', label: 'Health' },
  { value: 'schools', label: 'Education' }, { value: 'government', label: 'Government' }, { value: 'restaurants', label: 'Food' },
];
const REPORT_ISSUES = ['Wrong phone number', 'Wrong address', 'Closed or no longer exists', 'Inappropriate content', 'Duplicate listing', 'Other'];

const stars = (n) => '★'.repeat(Math.round(n || 0)) + '☆'.repeat(5 - Math.round(n || 0));

export default function DirectoriesScreen() {
  const [tab, setTab] = useState('browse');
  return (
    <Screen title="Directories">
      <Tabs tabs={[{ value: 'browse', label: 'Find' }, { value: 'saved', label: 'Saved' }, { value: 'mine', label: 'My business' }]} value={tab} onChange={setTab} />
      {tab === 'browse' ? <Browse /> : tab === 'saved' ? <Saved /> : <Mine />}
    </Screen>
  );
}

function ListingCard({ l, onOpen }) {
  const { colors } = useStyles();
  return (
    <Card onPress={() => onOpen(l.id)}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md }}>
        <Text style={{ color: colors.ink, fontWeight: '800', fontSize: 16, flex: 1 }}>{l.name}</Text>
        {l.is_verified ? <Badge text="✓ Verified" /> : null}
      </View>
      <Text style={{ color: colors.muted, fontSize: 13 }}>{l.category_label}{l.city ? ` · ${l.city}` : ''}</Text>
      <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 13 }}>{l.address}</Text>
      {l.rating ? <Text style={{ color: '#B54708', fontSize: 13 }}>{stars(l.rating)} <Text style={{ color: colors.muted }}>{l.rating.toFixed(1)} ({l.review_count})</Text></Text> : null}
    </Card>
  );
}

function Browse() {
  const [category, setCategory] = useState('all');
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState(null);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      if (term.trim()) {
        const res = await authorizedRequest(`${ENDPOINTS.directory.search}?q=${encodeURIComponent(term.trim())}`);
        setRows(category === 'all' ? res.results : res.results.filter((r) => r.category === category));
      } else {
        const qs = new URLSearchParams({ limit: '60' });
        if (category !== 'all') qs.set('category', category);
        setRows(await authorizedRequest(`${ENDPOINTS.directory.listings}?${qs}`));
      }
    } catch (err) { setError(errorMessage(err)); }
    finally { setLoading(false); }
  }, [category, term]);
  useEffect(() => { load(); }, [load]);

  return (
    <>
      <Field placeholder='Try "pharmacy in Surulere" or "bank"' value={q} onChangeText={setQ} returnKeyType="search" onSubmitEditing={() => setTerm(q)} />
      <Pills options={CATEGORIES} value={category} onChange={setCategory} />
      <ErrorBox message={error} onRetry={load} />
      {loading ? <Loading /> : null}
      {!loading && !error && rows.length === 0 ? <Empty icon="🔎" title="No results" hint="Try a different word or category." /> : null}
      {rows.map((l) => <ListingCard key={l.id} l={l} onOpen={setOpenId} />)}
      <Detail id={openId} onClose={() => setOpenId(null)} />
    </>
  );
}

function Saved() {
  const saved = useLoad(() => authorizedRequest(ENDPOINTS.directory.bookmarks), []);
  const [openId, setOpenId] = useState(null);
  if (saved.loading) return <Loading />;
  if (saved.error) return <ErrorBox message={saved.error} onRetry={saved.reload} />;
  if (!saved.data?.length) return <Empty icon="🔖" title="Nothing saved yet" hint="Open a listing and tap Save to keep it here." />;
  return (
    <>
      {saved.data.map((l) => <ListingCard key={l.id} l={l} onOpen={setOpenId} />)}
      <Detail id={openId} onClose={() => { setOpenId(null); saved.reload(); }} />
    </>
  );
}

function Detail({ id, onClose }) {
  const { colors } = useStyles();
  const [l, setL] = useState(null);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try { setL(await authorizedRequest(ENDPOINTS.directory.listing(id))); } catch (err) { setError(errorMessage(err)); }
  }, [id]);
  useEffect(() => {
    setL(null); setError(''); setRating(0); setComment(''); setSaved(false);
    if (id != null) load();
  }, [id, load]);

  if (id == null) return null;

  async function toggleSave() {
    try { const r = await authorizedRequest(ENDPOINTS.directory.bookmark(id), { method: 'POST' }); setSaved(r.bookmarked); }
    catch (err) { Alert.alert('Could not save', errorMessage(err)); }
  }
  async function review() {
    setBusy(true); setError('');
    try { await authorizedRequest(ENDPOINTS.directory.reviews(id), { method: 'POST', body: { rating, comment: comment.trim() } }); setRating(0); setComment(''); await load(); }
    catch (err) { setError(errorMessage(err, 'Could not post your review.')); }
    finally { setBusy(false); }
  }
  function report() {
    Alert.alert('Report this listing', 'What is wrong?', [
      ...REPORT_ISSUES.slice(0, 4).map((issue) => ({ text: issue, onPress: async () => {
        try { await authorizedRequest(ENDPOINTS.directory.reports, { method: 'POST', body: { listing_id: id, issue_type: issue } }); Alert.alert('Thanks', 'We will review it.'); }
        catch (err) { Alert.alert('Could not send report', errorMessage(err)); }
      } })),
      { text: 'Cancel', style: 'cancel' },
    ]);
  }
  const navigate = () => Linking.openURL(Platform.select({ ios: `maps:0,0?q=${encodeURIComponent(`${l.name} ${l.address}`)}`, default: `geo:0,0?q=${encodeURIComponent(`${l.name} ${l.address}`)}` })).catch(() => {});

  return (
    <Sheet visible title={l?.name || 'Loading…'} onClose={onClose}>
      {!l && !error ? <Loading /> : null}
      {l ? (
        <>
          <Text style={{ color: colors.muted }}>{l.category_label}{l.city ? ` · ${l.city}` : ''}</Text>
          {l.is_verified ? <Badge text="✓ Verified" /> : null}
          {l.rating ? <Text style={{ color: '#B54708' }}>{stars(l.rating)} <Text style={{ color: colors.muted }}>{l.rating.toFixed(1)} ({l.review_count})</Text></Text> : null}
          {l.description ? <Text style={{ color: colors.ink, lineHeight: 21 }}>{l.description}</Text> : null}
          <Text style={{ color: colors.ink }}>📍 {l.address}</Text>
          {l.hours ? <Text style={{ color: colors.ink }}>🕒 {l.hours}</Text> : null}
          {l.services?.length ? <Text style={{ color: colors.muted }}>Services: {l.services.join(', ')}</Text> : null}
          {l.attribution ? <Text style={{ color: colors.muted, fontSize: 11 }}>{l.attribution}</Text> : null}
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <Btn style={{ flex: 1 }} title="Call" onPress={() => Linking.openURL(`tel:${l.phone}`).catch(() => {})} />
            <Btn style={{ flex: 1 }} variant="ghost" title="Directions" onPress={navigate} />
          </View>
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <Btn style={{ flex: 1 }} variant="ghost" title={saved ? 'Saved ✓' : 'Save'} onPress={toggleSave} />
            <Btn style={{ flex: 1 }} variant="ghost" title="Report" onPress={report} />
          </View>
          <Text style={{ color: colors.ink, fontWeight: '800', fontSize: 16, marginTop: spacing.sm }}>Reviews</Text>
          {l.reviews.length === 0 ? <Text style={{ color: colors.muted }}>No reviews yet. Be the first.</Text> : l.reviews.map((r) => (
            <Card key={r.id}><Text style={{ color: '#B54708' }}>{stars(r.rating)}</Text><Text style={{ color: colors.ink, fontWeight: '700' }}>{r.author}</Text>{r.comment ? <Text style={{ color: colors.muted }}>{r.comment}</Text> : null}</Card>
          ))}
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            {[1, 2, 3, 4, 5].map((n) => (
              <Pressable key={n} onPress={() => setRating(n)} accessibilityRole="button" accessibilityLabel={`${n} star${n > 1 ? 's' : ''}`}><Text style={{ fontSize: 30, color: n <= rating ? '#F5A623' : colors.border }}>★</Text></Pressable>
            ))}
          </View>
          <Field placeholder="Share your experience (optional)" value={comment} onChangeText={setComment} multiline />
          <Btn title="Post review" onPress={review} busy={busy} disabled={!rating} />
        </>
      ) : null}
      <ErrorBox message={error} />
    </Sheet>
  );
}

function Mine() {
  const { colors } = useStyles();
  const mine = useLoad(() => authorizedRequest(ENDPOINTS.directory.mine), []);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', category: 'businesses', phone: '', address: '', city: '', hours: '', description: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));
  const valid = form.name.trim().length >= 2 && form.phone.trim().length >= 7 && form.address.trim().length >= 3;

  async function submit() {
    setBusy(true); setError('');
    try {
      await authorizedRequest(ENDPOINTS.directory.listings, { method: 'POST', body: { ...form, name: form.name.trim(), phone: form.phone.trim(), address: form.address.trim(), city: form.city.trim(), hours: form.hours.trim(), description: form.description.trim() } });
      setAdding(false);
      Alert.alert('Business submitted', 'It will appear in the directory after review.');
      mine.reload();
    } catch (err) { setError(errorMessage(err, 'Could not submit your business.')); }
    finally { setBusy(false); }
  }

  return (
    <>
      <Btn title="+ List my business" onPress={() => setAdding(true)} />
      {mine.loading ? <Loading /> : null}
      <ErrorBox message={mine.error} onRetry={mine.reload} />
      {!mine.loading && !mine.error && !mine.data?.length ? <Empty icon="🏪" title="No listings yet" hint="Add your business so customers can find and call you." /> : null}
      {(mine.data || []).map((l) => (
        <Card key={l.id}>
          <Text style={{ color: colors.ink, fontWeight: '800' }}>{l.name}</Text>
          <Text style={{ color: colors.muted, fontSize: 13 }}>{l.category_label} · {l.bookmark_count} saved</Text>
          <Badge text={l.status_label} tone={l.status === 'approved' ? 'good' : l.status === 'rejected' ? 'bad' : 'warn'} />
        </Card>
      ))}
      <Sheet visible={adding} title="List my business" onClose={() => setAdding(false)} footer={<Btn title="Submit for review" onPress={submit} busy={busy} disabled={!valid} />}>
        <Field label="Business name" value={form.name} onChangeText={set('name')} />
        <Pills options={CATEGORIES.slice(1)} value={form.category} onChange={set('category')} />
        <Field label="Phone" value={form.phone} onChangeText={set('phone')} keyboardType="phone-pad" />
        <Field label="Address" value={form.address} onChangeText={set('address')} />
        <Field label="City" value={form.city} onChangeText={set('city')} />
        <Field label="Opening hours" value={form.hours} onChangeText={set('hours')} placeholder="Mon–Sat 8am–6pm" />
        <Field label="About" value={form.description} onChangeText={set('description')} multiline />
        <ErrorBox message={error} />
      </Sheet>
    </>
  );
}
