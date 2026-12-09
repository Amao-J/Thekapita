import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Image, Pressable, Text, View } from 'react-native';
import { ENDPOINTS } from '@thekapita/shared/endpoints';
import { authorizedRequest, getCurrentUser } from '../../state/session.js';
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
  const { colors } = useStyles();
  const [tab, setTab] = useState('browse');
  const [adding, setAdding] = useState(false);
  const [booking, setBooking] = useState(null);
  const [version, setVersion] = useState(0); // bumped when a listing is added so "My listings" reloads

  const addButton = (
    <Pressable onPress={() => setAdding(true)} accessibilityRole="button" accessibilityLabel="Add listing"
      style={({ pressed }) => [{ backgroundColor: colors.primary, borderRadius: 100, paddingHorizontal: 14, paddingVertical: 8 }, pressed && { opacity: 0.8 }]}>
      <Text style={{ color: colors.onPrimary, fontWeight: '800', fontSize: 13 }}>+ Add listing</Text>
    </Pressable>
  );

  return (
    <Screen title="Haven" right={addButton}>
      <Tabs tabs={[{ value: 'browse', label: 'Browse' }, { value: 'saved', label: 'Saved' }, { value: 'mine', label: 'My listings' }]} value={tab} onChange={setTab} />
      {tab === 'browse' ? <Browse onBook={setBooking} /> : tab === 'saved' ? <Saved onBook={setBooking} /> : <Mine version={version} onAdd={() => setAdding(true)} />}
      <AddListingSheet visible={adding} onClose={() => setAdding(false)} onCreated={() => { setAdding(false); setVersion((v) => v + 1); setTab('mine'); }} />
      <InspectionSheet property={booking} onClose={() => setBooking(null)} />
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

function Detail({ p, onClose, onBook }) {
  const { colors } = useStyles();
  if (!p) return null;
  return (
    <Sheet visible title={p.title} onClose={onClose}
      footer={p.is_mine ? null : <Btn title="Book an inspection" onPress={() => onBook(p)} />}>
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

function Browse({ onBook }) {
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
      <Detail p={open} onClose={() => setOpen(null)} onBook={(p) => { setOpen(null); setTimeout(() => onBook(p), 400); }} />
    </>
  );
}

function Saved({ onBook }) {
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
      <Detail p={open} onClose={() => setOpen(null)} onBook={(p) => { setOpen(null); setTimeout(() => onBook(p), 400); }} />
    </>
  );
}

const blank = { title: '', intent: 'rent', category: 'apartment', price: '', negotiable: false, address: '', city: '', bedrooms: '', bathrooms: '', parking: '', area_sqm: '', image_url: '', description: '', title_doc: 'cofo' };

/** The add-listing form, shared by the header button and the "My listings" tab. New listings go live after review. */
function AddListingSheet({ visible, onClose, onCreated }) {
  const { colors } = useStyles();
  const [form, setForm] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));
  const digits = (k) => (t) => set(k)(t.replace(/[^0-9]/g, ''));
  const valid = form.title.trim().length >= 3 && Number(form.price) > 0 && form.address.trim().length >= 3 && form.city.trim().length >= 2
    && (!form.image_url.trim() || /^https:\/\/\S+$/.test(form.image_url.trim()));

  async function submit() {
    setError('');
    setBusy(true);
    try {
      const created = await authorizedRequest(ENDPOINTS.haven.properties, { method: 'POST', body: {
        title: form.title.trim(), intent: form.intent, category: form.category, price: Number(form.price), negotiable: form.negotiable,
        address: form.address.trim(), city: form.city.trim(), bedrooms: Number(form.bedrooms) || 0, bathrooms: Number(form.bathrooms) || 0,
        parking: Number(form.parking) || 0, ...(Number(form.area_sqm) > 0 ? { area_sqm: Number(form.area_sqm) } : {}),
        image_url: form.image_url.trim(), description: form.description.trim(), title_doc: form.title_doc,
      } });
      setForm(blank);
      Alert.alert(created.status === 'approved' ? 'Listing is live' : 'Listing submitted', created.status === 'approved' ? created.title : 'It will go live after title verification and review.');
      onCreated(created);
    } catch (err) { setError(errorMessage(err, 'Could not add the listing.')); }
    finally { setBusy(false); }
  }

  return (
    <Sheet visible={visible} title="Add a listing" onClose={onClose} footer={<Btn title="Submit listing" onPress={submit} busy={busy} disabled={!valid} />}>
      <Field label="Title" value={form.title} onChangeText={set('title')} placeholder="e.g. 3-bedroom flat in Surulere" />
      <Pills options={INTENTS.slice(1)} value={form.intent} onChange={set('intent')} />
      <Pills options={CATEGORIES.slice(1)} value={form.category} onChange={set('category')} />
      <Field label={form.intent === 'rent' ? 'Rent per year (₦)' : form.intent === 'shortlet' ? 'Price per night (₦)' : 'Price (₦)'} value={form.price} onChangeText={(t) => set('price')(t.replace(/[^0-9.]/g, ''))} keyboardType="decimal-pad" />
      <Pills options={[{ value: 'fixed', label: 'Fixed price' }, { value: 'neg', label: 'Negotiable' }]} value={form.negotiable ? 'neg' : 'fixed'} onChange={(v) => set('negotiable')(v === 'neg')} />
      <Field label="Address" value={form.address} onChangeText={set('address')} />
      <Field label="City / area" value={form.city} onChangeText={set('city')} />
      <View style={{ flexDirection: 'row', gap: spacing.md }}>
        <Field label="Beds" value={form.bedrooms} onChangeText={digits('bedrooms')} keyboardType="number-pad" style={{ flex: 1 }} />
        <Field label="Baths" value={form.bathrooms} onChangeText={digits('bathrooms')} keyboardType="number-pad" style={{ flex: 1 }} />
        <Field label="Parking" value={form.parking} onChangeText={digits('parking')} keyboardType="number-pad" style={{ flex: 1 }} />
      </View>
      <Field label="Size (sqm, optional)" value={form.area_sqm} onChangeText={digits('area_sqm')} keyboardType="number-pad" />
      <Text style={{ color: colors.ink, fontWeight: '600', fontSize: 13 }}>Title document</Text>
      <Pills options={TITLE_DOCS} value={form.title_doc} onChange={set('title_doc')} />
      <Field label="Photo link (https, optional)" value={form.image_url} onChangeText={set('image_url')} autoCapitalize="none" keyboardType="url" placeholder="https://" />
      <Field label="Description" value={form.description} onChangeText={set('description')} multiline />
      <ErrorBox message={error} />
    </Sheet>
  );
}

const SLOTS = [{ value: 'morning', label: 'Morning · 10–12' }, { value: 'afternoon', label: 'Afternoon · 2–4' }, { value: 'evening', label: 'Evening · 4:30–6' }];
const KINDS = [{ value: 'physical', label: 'On site' }, { value: 'virtual', label: 'Video call' }];

const isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Request to view a property: the agent is emailed the details and replies to you directly. */
function InspectionSheet({ property, onClose }) {
  const { colors } = useStyles();
  const days = useMemo(() => Array.from({ length: 14 }, (_, i) => {
    const d = new Date(); d.setDate(d.getDate() + i);
    return { value: isoDate(d), label: i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : d.toLocaleDateString('en-NG', { weekday: 'short', day: 'numeric', month: 'short' }) };
  }), [property]); // eslint-disable-line react-hooks/exhaustive-deps
  const [date, setDate] = useState('');
  const [slot, setSlot] = useState('morning');
  const [kind, setKind] = useState('physical');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!property) return;
    const u = getCurrentUser() || {};
    setDate(days[1].value); setSlot('morning'); setKind('physical'); setNote(''); setError('');
    setName(u.full_name || ''); setPhone(u.phone || '');
  }, [property, days]);

  if (!property) return null;
  const valid = date && name.trim().length >= 2 && phone.trim().length >= 7;

  async function send() {
    setError(''); setBusy(true);
    try {
      const res = await authorizedRequest(ENDPOINTS.haven.inspection(property.id), { method: 'POST', body: {
        date, time_slot: slot, viewing_type: kind, name: name.trim(), phone: phone.trim(), note: note.trim(),
      } });
      Alert.alert(res.emailed ? 'Request sent' : 'Request saved', `${res.message}\n\nReference: ${res.reference}`);
      onClose();
    } catch (err) { setError(errorMessage(err, 'Could not send your request.')); }
    finally { setBusy(false); }
  }

  return (
    <Sheet visible title="Book an inspection" onClose={onClose} footer={<Btn title="Send request to agent" onPress={send} busy={busy} disabled={!valid} />}>
      <Text style={{ color: colors.muted }}>{property.title} · {property.address}, {property.city}</Text>
      <Text style={{ color: colors.ink, fontWeight: '700', fontSize: 13 }}>Date</Text>
      <Pills options={days} value={date} onChange={setDate} />
      <Text style={{ color: colors.ink, fontWeight: '700', fontSize: 13 }}>Time</Text>
      <Pills options={SLOTS} value={slot} onChange={setSlot} />
      <Pills options={KINDS} value={kind} onChange={setKind} />
      <Field label="Your name" value={name} onChangeText={setName} autoComplete="name" />
      <Field label="Phone number" value={phone} onChangeText={setPhone} keyboardType="phone-pad" autoComplete="tel" />
      <Field label="Note to the agent (optional)" value={note} onChangeText={setNote} multiline maxLength={500} />
      <Text style={{ color: colors.muted, fontSize: 12 }}>The agent is emailed your name, phone and email and will contact you to confirm.</Text>
      <ErrorBox message={error} />
    </Sheet>
  );
}

function Mine({ version, onAdd }) {
  const { colors } = useStyles();
  const mine = useLoad(() => authorizedRequest(ENDPOINTS.haven.mine), [version]);

  function archive(p) {
    Alert.alert('Remove this listing?', p.title, [
      { text: 'Keep', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: async () => {
        try { await authorizedRequest(ENDPOINTS.haven.property(p.id), { method: 'DELETE' }); mine.reload(); } catch (err) { Alert.alert('Could not remove', errorMessage(err)); }
      } },
    ]);
  }

  return (
    <>
      <Btn title="+ Add listing" onPress={onAdd} />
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
    </>
  );
}
