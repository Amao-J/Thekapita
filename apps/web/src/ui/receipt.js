/** Payment receipt shown after a successful transfer or bill payment. Self-styled; safe on any page. */
import { h, money } from './dom.js';

const ID = 'kapitaReceipt';

function injectStyle() {
  if (document.getElementById(`${ID}Style`)) return;
  const style = document.createElement('style');
  style.id = `${ID}Style`;
  style.textContent = `
    #${ID}{position:fixed;inset:0;z-index:2147482000;background:rgba(10,14,20,.6);display:flex;align-items:center;justify-content:center;padding:16px;font-family:inherit}
    #${ID} .rc-card{background:#fff;color:#14181f;border-radius:16px;max-width:400px;width:100%;padding:24px;box-shadow:0 20px 60px rgba(0,0,0,.3)}
    #${ID} .rc-tick{width:52px;height:52px;border-radius:50%;background:#0b6b3a;color:#fff;display:flex;align-items:center;justify-content:center;font-size:28px;margin:0 auto 10px}
    #${ID} h2{margin:0;text-align:center;font-size:18px}
    #${ID} .rc-amount{text-align:center;font-size:30px;font-weight:800;margin:6px 0 16px}
    #${ID} dl{margin:0 0 18px;border-top:1px dashed #cfd4da}
    #${ID} .rc-row{display:flex;justify-content:space-between;gap:16px;padding:9px 0;border-bottom:1px dashed #cfd4da;font-size:14px}
    #${ID} dt{color:#667}
    #${ID} dd{margin:0;font-weight:600;text-align:right;word-break:break-all}
    #${ID} .rc-actions{display:flex;gap:10px}
    #${ID} button{font:inherit;flex:1;border-radius:10px;padding:12px;border:0;cursor:pointer;font-weight:700}
    #${ID} .rc-done{background:#0b6b3a;color:#fff}
    #${ID} .rc-share{background:#eef1f4;color:#14181f}
    @media (prefers-color-scheme: dark){#${ID} .rc-card{background:#1b2027;color:#eef0f3}#${ID} dt{color:#9aa}#${ID} .rc-share{background:#2a313b;color:#eef0f3}#${ID} .rc-row,#${ID} dl{border-color:#3a424d}}
  `;
  document.head.append(style);
}

function when(iso) {
  const date = new Date(iso);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' })
    : new Date().toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' });
}

function showReceipt(title, amount, rows) {
  if (typeof document === 'undefined') return;
  document.getElementById(ID)?.remove();
  injectStyle();

  const text = [`theKapita ${title.toLowerCase()} receipt`, `Amount: ${money(amount)}`, ...rows.map(([key, value]) => `${key}: ${value}`)].join('\n');
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (event) => { if (event.key === 'Escape') close(); };
  const share = h('button', { type: 'button', class: 'rc-share' }, navigator.share ? 'Share' : 'Copy');
  share.addEventListener('click', async () => {
    try {
      if (navigator.share) await navigator.share({ title: 'theKapita receipt', text });
      else { await navigator.clipboard.writeText(text); share.textContent = 'Copied'; }
    } catch { /* User cancelled sharing or the clipboard was blocked. */ }
  });

  const overlay = h('div', { id: ID, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': `${ID}Title` },
    h('div', { class: 'rc-card' },
      h('div', { class: 'rc-tick', 'aria-hidden': 'true' }, '✓'),
      h('h2', { id: `${ID}Title` }, title),
      h('div', { class: 'rc-amount' }, money(amount)),
      h('dl', {}, rows.map(([key, value]) => h('div', { class: 'rc-row' }, h('dt', {}, key), h('dd', {}, value)))),
      h('div', { class: 'rc-actions' }, share, h('button', { type: 'button', class: 'rc-done', onclick: close }, 'Done'))));
  overlay.addEventListener('click', (event) => { if (event.target === overlay) close(); });
  document.addEventListener('keydown', onKey);
  document.body.append(overlay);
  overlay.querySelector('.rc-done').focus();
}

/** @param {{amount:string, recipient_name:string, reference:string, created_at:string, fee?:string, total?:string}} receipt /wallet/send response */
export function showTransferReceipt(receipt) {
  const rows = [
    ['To', receipt.recipient_name || 'Recipient'],
    ['Date', when(receipt.created_at)],
    ['Reference', receipt.reference],
    ['Status', 'Successful'],
    Number(receipt.fee) > 0 ? ['Transfer fee', money(receipt.fee)] : null,
    receipt.total !== undefined ? ['Total debited', money(receipt.total)] : null,
    // Deliberately no balance row: a receipt is shared and screenshotted, and must not reveal what is left in the wallet.
  ].filter(Boolean);
  showReceipt('Transfer successful', receipt.amount, rows);
}

/** @param {object} payment /bills/pay or /bills/<reference> response */
export function showBillReceipt(payment) {
  const status = payment.status === 'successful'
    ? 'Successful'
    : payment.status === 'failed' ? 'Failed and refunded' : payment.status_label || 'Processing';
  const title = payment.status === 'successful'
    ? 'Bill payment successful'
    : payment.status === 'failed' ? 'Bill payment failed' : 'Bill payment processing';
  const rows = [
    ['Biller', payment.biller_name || 'Bill payment'],
    payment.item_name ? ['Plan / item', payment.item_name] : null,
    ['Customer', payment.customer_name ? `${payment.customer_name} (${payment.customer_id})` : payment.customer_id],
    ['Date', when(payment.created_at)],
    ['Reference', payment.reference],
    ['Status', status],
    Number(payment.fee) > 0 ? ['Fee', money(payment.fee)] : null,
    payment.total !== undefined ? ['Total', money(payment.total)] : null,
    payment.token ? ['Token', payment.token] : null,
    payment.message ? ['Message', payment.message] : null,
  ].filter(Boolean);
  showReceipt(title, payment.amount, rows);
}
