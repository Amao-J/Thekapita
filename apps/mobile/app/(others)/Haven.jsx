import { useCallback, useEffect, useState } from 'react';
import { Alert, Image, Pressable, Text, View } from 'react-native';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { authorizedRequest } from '../../state/session.js';
import {
  Badge, Btn, Card, Empty, ErrorBox, Field, Loading, Pills, Screen, Sheet, Tabs, errorMessage, naira, useLoad, useStyles,
} from '../../components/ui.jsx';
import { spacing } from '../../theme/tokens.js';

/**
 * Haven, native. Same API as apps/web/src/pages/haven.js: live listings with filters, bookmarks, and the signed-in
 * person's own listings (new ones start "pending" until staff approve them).
 */
const INTENTS = [{ value: 'all', label: 'All' }, { value: 'buy', label: 'For sale' }, { value: 'rent', label: 'For rent' }, { value: 'shortlet', label: 'Short-let' }];
const CATEGORIES = [{ value: '', label: 'Any type' }, { value: 'house', label: 'House' }, { value: 'apartment', label: 'Apartment' }, { value: 'commercial', label: 'Commercial' }, { value: 'land', label: 'Land' }];
const TITLE_DOCS = [{ value: 'cofo', label: 'C of O' }, { value: 'gov', label: "Governor's Consent" }, { value: 'deed', label: 'Deed' }, { value: 'survey', label: 'Survey' }, { value: 'receipt', label: 'Family receipt' }];

const price = (p) => `${naira(p.price)}${p.price_period ? ` / ${p.price_period}` : ''}`;
const specs = (p) => [p.bedrooms ? `${p.bedrooms} bed` : '', p.bathrooms ? `${p.bathrooms} bath` : '', p.parking ? `${p.parking} parking` : '', p.area_sqm ? `${p.area_sqm} sqm` : ''].filter(Boolean).join(' · ');

export default function HavenScreen() {
  const [tab, setTab] = useState('browse');
  return (
    <Screen title="Haven">
      <Tabs tabs={[{ value: 'browse', label: 'Browse' }, { value: 'saved', label: 'Saved' }, { value: 'mine', label: 'My listings' }]} value={tab} onChange={setTab} />
      {tab === 'browse' ? <Browse /> : tab === 'saved' ? <Saved /> : <Mine />}
    </Screen>
  );
}

function PropertyCard({ p, onOpen, onToggle }) {
  const { colors } = useStyles();
  return (
    <Pressable onPress={() => onOpen(p)} accessibilityRole="button" accessibilityLabel={p.title}
      style={{ backgroundColor: colors.card, borderRadius: 16, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' }}>
      {p.image_url ? <Image source={{ uri: p.image_url }} style={{ height: 170, backgroundColor: colors.surface }} resizeMode="cover" /> : <View style={{ height: 120, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' }}><Text style={{ fontSize: 36 }}>🏠</Text></View>}
      <View style={{ padding: spacing.lg, gap: 4 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md }}>
          <Text style={{ color: colors.ink, fontWeight: '800', fontSize: 17, flex: 1 }}>{price(p)}</Text>
          {onToggle ? <Text accessibilityRole="button" accessibilityLabel={p.bookmarked ? 'Remove from saved' : 'Save'} onPress={() => onToggle(p)} style={{ fontSize: 22, color: p.bookmarked ? colors.danger : colors.muted }}>{p.bookmarked ? '♥' : '♡'}</Text> : null}
        </View>
        <Text numberOfLines={1} style={{ color: colors.ink, fontWeight: '700' }}>{p.title}</Text>
        <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 13 }}>{p.address}, {p.city}</Text>
        {specs(p) ? <Text style={{ color: colors.muted, fontSize: 13 }}>{specs(p)}</Text> : null}
        <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap', marginTop: 4 }}>
          <Badge text={p.intent_label} tone="mute" />
          {p.title_verified ? <Badge text={`✓ ${p.title_doc_label}`} /> : null}
          {p.agent_verified ? <Badge text="Verified agent" /> : null}
        </View>
      </View>
    </Pressable>
  );
}

function Detail({ p, onClose }) {
  const { colors } = useStyles();
  if (!p) return null;
  return (
    <Sheet visible title={p.title} onClose={onClose}>
      {p.image_url ? <Image source={{ uri: p.image_url }} style={{ height: 220, borderRadius: 16, backgroundColor: colors.surface }} resizeMode="cover" /> : null}
      <Text style={{ color: colors.ink, fontSize: 22, fontWeight: '800' }}>{price(p)}{p.negotiable ? '  · negotiable' : ''}</Text>
      <Text style={{ color: colors.muted }}>{p.address}, {p.city}</Text>
      {specs(p) ? <Text style={{ color: colors.ink, fontWeight: '600' }}>{specs(p)}</Text> : null}
      <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>
        <Badge text={`${p.category_label} · ${p.intent_label}`} tone="mute" />
        <Badge text={p.title_verified ? `✓ ${p.title_doc_label} verified` : `${p.title_doc_label} (not yet verified)`} tone={p.title_verified ? 'good' : 'warn'} />
        {p.agent_verified ? <Badge text="Verified agent" /> : null}
      </View>
      {p.description ? <Text style={{ color: colors.ink, lineHeight: 22 }}>{p.description}</Text> : null}
      <Text style={{ color: colors.muted, fontSize: 12 }}>Purchase payments for verified listings go through escrow, never cash.</Text>
    </Sheet>
  );
}

function useBookmarkToggle(setRows) {
  return useCallback(async (p) => {
    const next = !p.bookmarked;
    setRows((rows) => rows.map((r) => (r.id === p.id ? { ...r, bookmarked: next } : r)));
    try {
      await authorizedRequest(ENDPOINTS.haven.bookmark(p.id), { method: next ? 'POST' : 'DELETE' });
    } catch (err) {
      setRows((rows) => rows.map((r) => (r.id === p.id ? { ...r, bookmarked: !next } : r)));
      Alert.alert('Could not update', errorMessage(err));
    }
  }, [setRows]);
}

function Browse() {
  const [intent, setIntent] = useState('all');
  const [category, setCategory] = useState('');
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null);
  const toggle = useBookmarkToggle(setRows);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const qs = new URLSearchParams({ limit: '60' });
      if (intent !== 'all') qs.set('intent', intent);
      if (category) qs.set('category', category);
      if (term.trim()) qs.set('q', term.trim());
      setRows(await authorizedRequest(`${ENDPOINTS.haven.properties}?${qs}`));
    } catch (err) { setError(errorMessage(err)); }
    finally { setLoading(false); }
  }, [intent, category, term]);
  useEffect(() => { load(); }, [load]);

  return (
    <>
      <Field placeholder="Search by area, city or title" value={q} onChangeText={setQ} returnKeyType="search" onSubmitEditing={() => setTerm(q)} />
      <Pills options={INTENTS} value={intent} onChange={setIntent} />
      <Pills options={CATEGORIES} value={category} onChange={setCategory} />
      <ErrorBox message={error} onRetry={load} />
      {loading ? <Loading /> : null}
      {!loading && !error && rows.length === 0 ? <Empty icon="🏠" title="No properties match" hint="Try a different area or type." /> : null}
      {rows.map((p) => <PropertyCard key={p.id} p={p} onOpen={setOpen} onToggle={toggle} />)}
      <Detail p={open} onClose={() => setOpen(null)} />
    </>
  );
}

function Saved() {
  const saved = useLoad(() => authorizedRequest(ENDPOINTS.haven.bookmarks), []);
  const [rows, setRows] = useState([]);
  const [open, setOpen] = useState(null);
  useEffect(() => { if (saved.data) setRows(saved.data); }, [saved.data]);
  const toggle = useBookmarkToggle(setRows);
  if (saved.loading) return <Loading />;
  if (saved.error) return <ErrorBox message={saved.error} onRetry={saved.reload} />;
  if (!rows.length) return <Empty icon="♡" title="Nothing saved yet" hint="Tap the heart on a listing to keep it here." />;
  return (
    <>
      {rows.map((p) => <PropertyCard key={p.id} p={p} onOpen={setOpen} onToggle={toggle} />)}
      <Detail p={open} onClose={() => setOpen(null)} />
    </>
  );
}

const blank = { title: '', intent: 'rent', category: 'apartment', price: '', address: '', city: '', bedrooms: '', bathrooms: '', description: '', title_doc: 'cofo' };

function Mine() {
  const { colors } = useStyles();
  const mine = useLoad(() => authorizedRequest(ENDPOINTS.haven.mine), []);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));

  async function submit() {
    setError('');
    setBusy(true);
    try {
      await authorizedRequest(ENDPOINTS.haven.properties, { method: 'POST', body: {
        title: form.title.trim(), intent: form.intent, category: form.category, price: Number(form.price), address: form.address.trim(), city: form.city.trim(),
        bedrooms: Number(form.bedrooms) || 0, bathrooms: Number(form.bathrooms) || 0, description: form.description.trim(), title_doc: form.title_doc,
      } });
      setAdding(false); setForm(blank);
      Alert.alert('Listing submitted', 'It will go live after review.');
      mine.reload();
    } catch (err) { setError(errorMessage(err, 'Could not add the listing.')); }
    finally { setBusy(false); }
  }

  function archive(p) {
    Alert.alert('Remove this listing?', p.title, [
      { text: 'Keep', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: async () => {
        try { await authorizedRequest(ENDPOINTS.haven.property(p.id), { method: 'DELETE' }); mine.reload(); } catch (err) { Alert.alert('Could not remove', errorMessage(err)); }
      } },
    ]);
  }

  const valid = form.title.trim().length >= 3 && Number(form.price) > 0 && form.address.trim().length >= 3 && form.city.trim().length >= 2;
  return (
    <>
      <Btn title="+ List a property" onPress={() => setAdding(true)} />
      {mine.loading ? <Loading /> : null}
      <ErrorBox message={mine.error} onRetry={mine.reload} />
      {!mine.loading && !mine.error && !mine.data?.length ? <Empty icon="🏷️" title="You have no listings" hint="List an apartment, house or land for rent, sale or short-let." /> : null}
      {(mine.data || []).map((p) => (
        <Card key={p.id}>
          <Text style={{ color: colors.ink, fontWeight: '800' }}>{p.title}</Text>
          <Text style={{ color: colors.muted, fontSize: 13 }}>{price(p)} · {p.city}</Text>
          <Badge text={p.status_label} tone={p.status === 'approved' ? 'good' : p.status === 'rejected' ? 'bad' : 'warn'} />
          <Text onPress={() => archive(p)} style={{ color: colors.danger, fontWeight: '700' }} accessibilityRole="button">Remove listing</Text>
        </Card>
      ))}
      <Sheet visible={adding} title="List a property" onClose={() => setAdding(false)} footer={<Btn title="Submit for review" onPress={submit} busy={busy} disabled={!valid} />}>
        <Field label="Title" value={form.title} onChangeText={set('title')} placeholder="e.g. 3-bedroom flat in Surulere" />
        <Pills options={INTENTS.slice(1)} value={form.intent} onChange={set('intent')} />
        <Pills options={CATEGORIES.slice(1)} value={form.category} onChange={set('category')} />
        <Field label="Price (₦)" value={form.price} onChangeText={(t) => set('price')(t.replace(/[^0-9.]/g, ''))} keyboardType="decimal-pad" />
        <Field label="Address" value={form.address} onChangeText={set('address')} />
        <Field label="City" value={form.city} onChangeText={set('city')} />
        <View style={{ flexDirection: 'row', gap: spacing.md }}>
          <Field label="Bedrooms" value={form.bedrooms} onChangeText={set('bedrooms')} keyboardType="number-pad" style={{ flex: 1 }} />
          <Field label="Bathrooms" value={form.bathrooms} onChangeText={set('bathrooms')} keyboardType="number-pad" style={{ flex: 1 }} />
        </View>
        <Text style={{ color: colors.ink, fontWeight: '600', fontSize: 13 }}>Title document</Text>
        <Pills options={TITLE_DOCS} value={form.title_doc} onChange={set('title_doc')} />
        <Field label="Description" value={form.description} onChangeText={set('description')} multiline style={{ minHeight: 80 }} />
        <ErrorBox message={error} />
      </Sheet>
    </>
  );
}
