import { naira } from '../ui.jsx';

export const money = (value) => naira(Number(value) || 0);

/** "12 Dec, 2:30 pm", falling back gracefully where Intl options are unavailable. */
export function formatTxDate(iso) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  try {
    return d.toLocaleString('en-NG', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  } catch {
    return d.toLocaleString();
  }
}

/** "2026-12" -> "Dec" */
export function monthLabel(ym) {
  const [year, month] = String(ym).split('-').map(Number);
  const d = new Date(year, (month || 1) - 1, 1);
  try {
    return d.toLocaleString('en-US', { month: 'short' });
  } catch {
    return String(ym);
  }
}

// Same channel keys as the API (Backend app/api.py wallet_analytics) and the website's CHANNEL_STYLE.
export const CHANNEL_ICON = { orders: '🍽️', bills: '🧾', rides: '🚕', transfers: '🔁', withdrawals: '🏦' };
