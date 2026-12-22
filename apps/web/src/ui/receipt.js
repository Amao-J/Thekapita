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
    #${ID} .rc-actions{display:flex;gap:8px}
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

/* ---------- receipt as an image / PDF (no libraries) ---------- */

const W = 720;

function wrapText(ctx, text, maxWidth) {
  const words = String(text).split(/(\s+)/);
  const lines = [];
  let line = '';
  for (const w of words) {
    if (ctx.measureText(line + w).width > maxWidth && line.trim()) { lines.push(line.trim()); line = w.trimStart(); } else line += w;
    // Very long unbroken strings (references, tokens) are split by characters.
    while (ctx.measureText(line).width > maxWidth && line.length > 1) {
      let n = line.length - 1;
      while (n > 1 && ctx.measureText(line.slice(0, n)).width > maxWidth) n -= 1;
      lines.push(line.slice(0, n)); line = line.slice(n);
    }
  }
  if (line.trim()) lines.push(line.trim());
  return lines.length ? lines : [''];
}

/** Draws the receipt on a canvas (always light, so it reads well when shared). */
function drawReceipt(title, amount, rows) {
  const font = 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
  const measure = document.createElement('canvas').getContext('2d');
  measure.font = `600 26px ${font}`;
  const valueW = 440;
  const laid = rows.map(([k, v]) => ({ k, lines: wrapText(measure, v, valueW) }));
  const rowsH = laid.reduce((n, r) => n + 30 + r.lines.length * 34, 0);
  const H = 330 + rowsH + 110;
  const scale = 2;
  const c = document.createElement('canvas');
  c.width = W * scale; c.height = H * scale;
  const g = c.getContext('2d');
  g.scale(scale, scale);
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#0b6b3a'; g.fillRect(0, 0, W, 14);
  g.textBaseline = 'alphabetic';
  g.fillStyle = '#0b6b3a'; g.font = `800 30px ${font}`; g.textAlign = 'left'; g.fillText('theKapita', 48, 74);
  g.fillStyle = '#667085'; g.font = `500 22px ${font}`; g.textAlign = 'right'; g.fillText('Payment receipt', W - 48, 74);
  g.beginPath(); g.arc(W / 2, 150, 34, 0, Math.PI * 2); g.fillStyle = '#0b6b3a'; g.fill();
  g.strokeStyle = '#fff'; g.lineWidth = 6; g.lineCap = 'round'; g.lineJoin = 'round';
  g.beginPath(); g.moveTo(W / 2 - 15, 151); g.lineTo(W / 2 - 4, 162); g.lineTo(W / 2 + 16, 138); g.stroke();
  g.textAlign = 'center'; g.fillStyle = '#14181f'; g.font = `700 28px ${font}`; g.fillText(title, W / 2, 226);
  g.font = `800 56px ${font}`; g.fillText(money(amount), W / 2, 292);
  let y = 330;
  g.setLineDash([6, 6]); g.strokeStyle = '#cfd4da'; g.lineWidth = 2;
  g.beginPath(); g.moveTo(48, y); g.lineTo(W - 48, y); g.stroke();
  for (const r of laid) {
    y += 20;
    g.textAlign = 'left'; g.fillStyle = '#667085'; g.font = `500 24px ${font}`; g.fillText(r.k, 48, y + 26);
    g.textAlign = 'right'; g.fillStyle = '#14181f'; g.font = `600 26px ${font}`;
    r.lines.forEach((ln, i) => g.fillText(ln, W - 48, y + 26 + i * 34));
    y += r.lines.length * 34 + 10;
    g.beginPath(); g.moveTo(48, y); g.lineTo(W - 48, y); g.stroke();
  }
  g.setLineDash([]);
  g.textAlign = 'center'; g.fillStyle = '#98a2b3'; g.font = `500 20px ${font}`;
  g.fillText('Thank you for using theKapita', W / 2, H - 52);
  g.fillText('This receipt was generated automatically.', W / 2, H - 24);
  return c;
}

function canvasBlob(canvas, type = 'image/png', quality) {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not draw the receipt.'))), type, quality));
}

/** One-page PDF that holds the receipt picture (JPEG, DCTDecode). */
export async function receiptPdf(canvas) {
  const jpeg = new Uint8Array(await (await canvasBlob(canvas, 'image/jpeg', 0.92)).arrayBuffer());
  const pw = 420; // points, about A6 width
  const ph = Math.round((pw * canvas.height) / canvas.width);
  const enc = new TextEncoder();
  const chunks = []; const offsets = []; let size = 0;
  const push = (data) => { const b = typeof data === 'string' ? enc.encode(data) : data; chunks.push(b); size += b.length; };
  const obj = (n, body) => { offsets[n] = size; push(`${n} 0 obj\n`); push(body); push('\nendobj\n'); };
  const content = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
  push('%PDF-1.4\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
  offsets[4] = size;
  push(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`);
  push(jpeg); push('\nendstream\nendobj\n');
  obj(5, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  const xref = size;
  push(`xref\n0 6\n0000000000 65535 f \n${[1, 2, 3, 4, 5].map((n) => `${String(offsets[n]).padStart(10, '0')} 00000 n \n`).join('')}`);
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(chunks, { type: 'application/pdf' });
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** Shares the receipt as a PNG ('image') or a PDF ('pdf'); downloads the file where the device cannot share files. Returns what happened. */
export async function exportReceipt(title, amount, rows, format = 'image') {
  const ref = String(rows.find(([k]) => k === 'Reference')?.[1] || Date.now()).replace(/[^\w-]/g, '');
  const canvas = drawReceipt(title, amount, rows);
  const pdf = format === 'pdf';
  const blob = pdf ? await receiptPdf(canvas) : await canvasBlob(canvas);
  const file = new File([blob], `theKapita-receipt-${ref}.${pdf ? 'pdf' : 'png'}`, { type: pdf ? 'application/pdf' : 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'theKapita receipt' }); } catch (err) { if (err?.name !== 'AbortError') throw err; }
    return 'shared';
  }
  download(blob, file.name);
  return 'saved';
}

function showReceipt(title, amount, rows) {
  if (typeof document === 'undefined') return;
  document.getElementById(ID)?.remove();
  injectStyle();

  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (event) => { if (event.key === 'Escape') close(); };
  const share = h('button', { type: 'button', class: 'rc-share' }, 'Share');
  const pdfBtn = h('button', { type: 'button', class: 'rc-share' }, 'Save PDF');
  const flash = (btn, label, text) => { btn.textContent = label; setTimeout(() => { btn.textContent = text; }, 2000); };
  const wire = (btn, format, text) => btn.addEventListener('click', async () => {
    try {
      const result = await exportReceipt(title, amount, rows, format);
      if (result === 'saved') flash(btn, 'Saved', text);
    } catch { flash(btn, 'Could not save', text); }
  });
  wire(share, 'image', 'Share');
  wire(pdfBtn, 'pdf', 'Save PDF');

  const overlay = h('div', { id: ID, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': `${ID}Title` },
    h('div', { class: 'rc-card' },
      h('div', { class: 'rc-tick', 'aria-hidden': 'true' }, '✓'),
      h('h2', { id: `${ID}Title` }, title),
      h('div', { class: 'rc-amount' }, money(amount)),
      h('dl', {}, rows.map(([key, value]) => h('div', { class: 'rc-row' }, h('dt', {}, key), h('dd', {}, value)))),
      h('div', { class: 'rc-actions' }, share, pdfBtn, h('button', { type: 'button', class: 'rc-done', onclick: close }, 'Done'))));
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
