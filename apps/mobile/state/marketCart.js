/**
 * Marketplace cart for mobile: same shape and line-key rules as apps/web/src/state/cart.js
 * ({ key, id, title, price, qty, options }; the buyer's choices make a separate line), held in memory for the session.
 */
import { useEffect, useState } from 'react';

let items = [];
const listeners = new Set();
const notify = () => listeners.forEach((fn) => fn(items));

export function lineKey(id, options) {
  const chosen = Object.entries(options || {});
  return chosen.length ? `${id}|${chosen.map(([n, v]) => `${n}=${v}`).join('|')}` : String(id);
}

export function addItem(product, qty = 1) {
  const key = lineKey(product.id, product.options);
  const max = Math.min(product.stock || 50, 50);
  const existing = items.find((i) => i.key === key);
  items = existing
    ? items.map((i) => (i.key === key ? { ...i, qty: Math.min(max, i.qty + qty) } : i))
    : [...items, { key, id: product.id, title: product.title, price: product.price, image: product.image, stock: product.stock, options: product.options || {}, qty: Math.min(max, qty) }];
  notify();
}

export function setQty(key, qty) {
  items = items.map((i) => (i.key === key ? { ...i, qty: Math.max(1, Math.min(i.stock || 50, 50, qty)) } : i));
  notify();
}

export function removeItem(key) {
  items = items.filter((i) => i.key !== key);
  notify();
}

export function clearCart() {
  items = [];
  notify();
}

export const cartTotal = (list) => list.reduce((sum, i) => sum + i.price * i.qty, 0);

export function useCart() {
  const [list, setList] = useState(items);
  useEffect(() => {
    listeners.add(setList);
    setList(items);
    return () => listeners.delete(setList);
  }, []);
  return list;
}
