import { useState } from 'react';
import { Image, View } from 'react-native';
import { Text } from '../Text.jsx';
import { Btn, Card, Empty, ErrorBox, Field, Loading, Pills, Sheet, errorMessage, naira, useLoad, useStyles } from '../ui.jsx';
import { spacing } from '../../theme/tokens.js';
import { Heading, Muted, Small, Toggle, call, confirmDelete, fail, pickAndUpload, vendorApi } from './shared.jsx';

const SECTIONS = ['Swallows & Soups', 'Rice & Entrees', 'Grills & Proteins', 'Drinks & Extras'].map((v) => ({ value: v, label: v }));
const section = (m) => (m.category || '').trim();
const uploadDishPhoto = (dish) => pickAndUpload(vendorApi.dishImageUploadUrl(dish.id), vendorApi.dishImage(dish.id));

export default function Menu() {
  const { colors } = useStyles();
  const menu = useLoad(() => call(vendorApi.menu), []);
  const [edited, setEdited] = useState(null); // local copy so changes show at once
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState(null); // a dish, or {} for a new one
  const items = edited?.base === menu.data ? edited.items : menu.data || [];
  const setItems = (next) => setEdited({ base: menu.data, items: next });
  const patchItem = (updated) => setItems(items.map((m) => (m.id === updated.id ? { ...m, ...updated } : m)));
  const run = async (task) => { try { await task(); } catch (err) { fail(err); menu.reload(); } };

  const move = (item, delta) => run(async () => {
    const mates = items.filter((m) => section(m) === section(item));
    const swap = mates[mates.indexOf(item) + delta];
    if (!swap) return;
    const next = items.map((m) => (m === item ? swap : m === swap ? item : m));
    setItems(next);
    await call(vendorApi.menuReorder, 'POST', { ids: next.map((m) => m.id) });
  });

  if (menu.loading && !menu.data) return <Loading />;
  if (menu.error) return <ErrorBox message={menu.error} onRetry={menu.reload} />;
  const q = query.trim().toLowerCase();
  const rows = items.filter((m) => !q || m.name.toLowerCase().includes(q));

  return (
    <>
      <Field placeholder="Search menu items..." value={query} onChangeText={setQuery} accessibilityLabel="Search menu items" />
      <Btn title="+ Add item" onPress={() => setEditing({})} />
      {!rows.length ? <Empty icon="🍲" title={q ? 'No dishes match your search' : 'No dishes yet'} hint={q ? undefined : 'Add your first dish.'} /> : null}
      {rows.map((m, i) => (
        <View key={m.id} style={{ gap: spacing.sm }}>
          {i === 0 || section(rows[i - 1]) !== section(m) ? <Heading>{section(m) || 'No section'}</Heading> : null}
          <Card>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
              {m.image_url ? <Image source={{ uri: m.image_url }} style={{ width: 52, height: 52, borderRadius: 10 }} /> : null}
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.ink, fontWeight: '700' }}>{m.name}</Text>
                <Muted>{naira(m.price)}{m.prep_minutes ? ` • ${m.prep_minutes} min` : ''}{m.rating ? ` • ★ ${m.rating.toFixed(1)}` : ''}</Muted>
                {m.sold_out ? <Text style={{ color: colors.danger, fontSize: 11, fontWeight: '800' }}>Sold out today</Text> : null}
              </View>
              <Toggle label={`Show ${m.name} on the menu`} value={m.is_available} onChange={(on) => run(async () => patchItem(await call(vendorApi.menuItem(m.id), 'PATCH', { is_available: on })))} />
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              <Small title="Edit" onPress={() => setEditing(m)} />
              <Small title={m.image_url ? 'Change photo' : 'Add photo'} onPress={() => run(async () => { const r = await uploadDishPhoto(m); if (r) patchItem({ id: m.id, ...r }); })} />
              <Small title={m.sold_out ? 'Back in stock' : 'Sold out today'} onPress={() => run(async () => patchItem(await call(vendorApi.menuSoldOut(m.id), 'POST', { sold_out: !m.sold_out })))} />
              {!q ? <><Small title="↑" onPress={() => move(m, -1)} /><Small title="↓" onPress={() => move(m, 1)} /></> : null}
              <Small title="Delete" variant="danger" onPress={() => confirmDelete(`Delete "${m.name}" from your menu?`, () => run(async () => {
                await call(vendorApi.menuItem(m.id), 'DELETE');
                setItems(items.filter((x) => x.id !== m.id));
              }))} />
            </View>
          </Card>
        </View>
      ))}
      {editing ? <DishSheet dish={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); menu.reload(); }} /> : null}
    </>
  );
}

let nextKey = 0;
const blankOption = (o = {}) => ({ key: (nextKey += 1), name: o.name || '', price: o.price_delta ? String(o.price_delta) : '', available: o.is_available ?? true });
const blankGroup = (g = {}) => ({
  key: (nextKey += 1), name: g.name || '', required: !!g.required, max: String(g.max_select || 1),
  options: (g.options || [{}]).map(blankOption),
});

function DishSheet({ dish, onClose, onSaved }) {
  const isNew = !dish.id;
  const [f, setF] = useState({
    name: dish.name || '', price: dish.price ? String(dish.price) : '', category: dish.category ?? SECTIONS[0].value,
    description: dish.description || '', prep: String(dish.prep_minutes || 0), maxQty: String(dish.max_qty || 20),
  });
  const [groups, setGroups] = useState(() => (dish.option_groups || []).map(blankGroup));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (v) => setF((s) => ({ ...s, [k]: v }));
  const setGroup = (key, patch) => setGroups((all) => all.map((g) => (g.key === key ? { ...g, ...patch } : g)));

  async function save() {
    setError('');
    const price = Number(f.price);
    const payload = groups.map((g) => ({
      name: g.name.trim(), required: g.required, max_select: Math.min(10, Math.max(1, Number(g.max) || 1)),
      options: g.options.filter((o) => o.name.trim()).map((o) => ({ name: o.name.trim(), price_delta: Number(o.price) || 0, is_available: o.available })),
    }));
    if (!f.name.trim() || !(price > 0)) { setError('Enter a name and a price above zero.'); return; }
    if (payload.some((g) => !g.name || !g.options.length)) { setError('Every choice group needs a name and at least one choice.'); return; }
    const body = {
      name: f.name.trim(), price, category: f.category.trim(), description: f.description.trim(),
      prep_minutes: Number(f.prep) || 0, max_qty: Number(f.maxQty) || 20,
    };
    setBusy(true);
    try {
      const saved = isNew ? await call(vendorApi.menu, 'POST', body) : await call(vendorApi.menuItem(dish.id), 'PATCH', body);
      try {
        if (!isNew || payload.length) await call(vendorApi.menuOptions(saved.id), 'PUT', { groups: payload });
      } catch (err) {
        if (!isNew) throw err;
        fail(err); // the dish exists now: close so a second tap cannot create it twice
      }
      onSaved();
    } catch (err) {
      setError(errorMessage(err, 'Could not save the dish.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet visible title={isNew ? 'Add new dish' : `Edit ${dish.name}`} onClose={onClose}>
      <Field label="Name" value={f.name} onChangeText={set('name')} />
      <Field label="Price (₦)" value={f.price} onChangeText={set('price')} keyboardType="numeric" />
      <Pills options={SECTIONS} value={f.category} onChange={set('category')} />
      <Field label="Menu section" value={f.category} onChangeText={set('category')} maxLength={60} />
      <Field label="Description" value={f.description} onChangeText={set('description')} maxLength={300} />
      <Field label="Preparation time (minutes)" value={f.prep} onChangeText={set('prep')} keyboardType="numeric" />
      <Field label="Most a customer can order at once" value={f.maxQty} onChangeText={set('maxQty')} keyboardType="numeric" />
      <Heading>Choices (sizes, extras)</Heading>
      {groups.map((g) => (
        <Card key={g.key}>
          <Field label="Group name" value={g.name} onChangeText={(name) => setGroup(g.key, { name })} maxLength={60} />
          <Toggle showLabel label="Customer must choose" value={g.required} onChange={(required) => setGroup(g.key, { required })} />
          <Field label="Pick up to" value={g.max} onChangeText={(max) => setGroup(g.key, { max })} keyboardType="numeric" />
          {g.options.map((o) => {
            const setOption = (patch) => setGroup(g.key, { options: g.options.map((x) => (x.key === o.key ? { ...x, ...patch } : x)) });
            return (
              <View key={o.key} style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                <Field style={{ flex: 2 }} placeholder="Choice" value={o.name} onChangeText={(name) => setOption({ name })} maxLength={80} />
                <Field style={{ flex: 1 }} placeholder="+₦" value={o.price} onChangeText={(price) => setOption({ price })} keyboardType="numeric" />
                <Small title="×" variant="danger" onPress={() => setGroup(g.key, { options: g.options.filter((x) => x.key !== o.key) })} />
              </View>
            );
          })}
          <Small title="+ Add choice" onPress={() => setGroup(g.key, { options: [...g.options, blankOption()] })} />
          <Small title="Remove group" variant="danger" onPress={() => setGroups((all) => all.filter((x) => x.key !== g.key))} />
        </Card>
      ))}
      <Small title="+ Add a choice group" onPress={() => setGroups((all) => [...all, blankGroup()])} />
      <ErrorBox message={error} />
      <Btn title={isNew ? 'Publish dish to menu' : 'Save dish'} onPress={save} busy={busy} />
    </Sheet>
  );
}
