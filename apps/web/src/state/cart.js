/**
 * SINGLE OWNER of the marketplace cart. The original market.js "stored"
 * the cart by editing DOM nodes directly — there was no cart data
 * structure anywhere, just whatever the page currently rendered. That
 * meant nothing else (a future checkout summary, an order-review step)
 * could read the cart without re-parsing the DOM. Now there's one array,
 * and the DOM is a *view* of it, not the storage for it.
 */
let items = []; // { key, id, title, price, sellerId, qty, options }  (key = id + the buyer's choices: M and L of one shirt are two lines)
const listeners = new Set();

function notify() {
  listeners.forEach((fn) => fn(items));
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getItems() {
  return items;
}

/** Identity of a cart line. A product without options keeps the plain id, so old callers keep working. */
export function lineKey(id, options) {
  const chosen = Object.entries(options || {});
  return chosen.length ? `${id}|${chosen.map(([name, value]) => `${name}=${value}`).join('|')}` : String(id);
}

export function addItem(product) {
  const key = product.key ?? lineKey(product.id, product.options);
  const existing = items.find((i) => i.key === key);
  if (existing) {
    existing.qty += 1;
  } else {
    items = [...items, { ...product, key, options: product.options || {}, qty: 1 }];
  }
  notify();
}

/** Both take a line key (or, for a product with no options, its id). */
export function removeItem(key) {
  items = items.filter((i) => String(i.key) !== String(key));
  notify();
}

export function setQty(key, qty) {
  items = items.map((i) => (String(i.key) === String(key) ? { ...i, qty: Math.max(1, qty) } : i));
  notify();
}

/** How many of one product are in the cart across all its sizes/colours (they share one stock). */
export function qtyOfProduct(productId) {
  return items.filter((i) => String(i.id) === String(productId)).reduce((sum, i) => sum + i.qty, 0);
}

export function clearCart() {
  items = [];
  notify();
}

export function getItemsBySeller() {
  return items.reduce((bySeller, item) => {
    (bySeller[item.sellerId] ||= []).push(item);
    return bySeller;
  }, {});
}

export function getTotal() {
  return items.reduce((sum, i) => sum + i.price * i.qty, 0);
}
