/** Payment receipt shown after a successful transfer or bill payment. Self-styled; safe on any page. */
import { h, money } from './dom.js';

const ID = 'kapitaReceipt';

/* ---------- brand ---------- */

const BRAND = { emerald: '#00d084', emeraldDark: '#008755', emeraldLight: '#e6fdf4', black: '#121212' };
const FONT_BODY = "Montserrat, system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif";
const FONT_HEAD = `'Bricolage Grotesque', ${FONT_BODY}`;

// theKapita. wordmark as vector paths (Bricolage Grotesque), so it needs no font or image file to load.
const LOGO = {
  x: 0, y: -16, w: 89, h: 20,
  the: 'M3.21 0.14Q2.21 0.14 1.73 -0.4Q1.24 -0.94 1.24 -2.08V-5.61H0.24L0.26 -6.76H0.91Q1.26 -6.76 1.42 -6.87Q1.58 -6.98 1.62 -7.27L1.76 -8.27H2.6V-6.76H4.47V-5.58H2.6V-2.12Q2.6 -1.62 2.84 -1.39Q3.07 -1.17 3.53 -1.17Q3.77 -1.17 4.03 -1.23Q4.28 -1.29 4.51 -1.46V-0.09Q4.13 0.05 3.8 0.09Q3.47 0.14 3.21 0.14ZM5.42 0V-4.16L5.42 -9.17H6.85V-7.06Q6.85 -6.78 6.84 -6.49Q6.82 -6.2 6.78 -5.9Q6.75 -5.61 6.71 -5.31Q6.66 -5.01 6.61 -4.71H6.86Q7.04 -5.43 7.34 -5.93Q7.63 -6.42 8.08 -6.67Q8.53 -6.93 9.17 -6.93Q10.33 -6.93 10.9 -6.12Q11.48 -5.3 11.48 -3.67V0H10.06V-3.49Q10.06 -4.64 9.71 -5.18Q9.36 -5.71 8.67 -5.71Q8.1 -5.71 7.71 -5.37Q7.33 -5.04 7.11 -4.46Q6.89 -3.89 6.83 -3.17V0ZM15.82 0.17Q15.01 0.17 14.38 -0.07Q13.76 -0.31 13.33 -0.75Q12.9 -1.2 12.68 -1.84Q12.46 -2.47 12.46 -3.26Q12.46 -4.06 12.68 -4.73Q12.89 -5.4 13.31 -5.89Q13.73 -6.39 14.33 -6.66Q14.93 -6.93 15.7 -6.93Q16.4 -6.93 16.97 -6.69Q17.54 -6.46 17.93 -5.99Q18.32 -5.51 18.52 -4.8Q18.71 -4.1 18.66 -3.15L13.36 -3.11V-3.99L17.83 -4.03L17.34 -3.49Q17.41 -4.26 17.2 -4.77Q17 -5.28 16.61 -5.53Q16.22 -5.78 15.71 -5.78Q15.14 -5.78 14.72 -5.48Q14.29 -5.19 14.06 -4.63Q13.82 -4.08 13.82 -3.28Q13.82 -2.12 14.34 -1.52Q14.86 -0.93 15.83 -0.93Q16.22 -0.93 16.51 -1.03Q16.79 -1.13 16.99 -1.29Q17.19 -1.46 17.32 -1.68Q17.44 -1.9 17.51 -2.15L18.75 -1.87Q18.63 -1.39 18.39 -1.02Q18.15 -0.64 17.79 -0.38Q17.43 -0.11 16.94 0.03Q16.45 0.17 15.82 0.17Z',
  name: 'M21.17 0V-13.86H24.55V-7.81Q25.58 -8.26 26.45 -8.94Q27.32 -9.63 27.99 -10.44Q28.65 -11.26 29.11 -12.14Q29.56 -13.01 29.76 -13.86H33.66Q33.41 -12.87 32.84 -11.87Q32.28 -10.86 31.49 -9.95Q30.7 -9.04 29.78 -8.33Q28.86 -7.62 27.91 -7.2V-6.9Q28.89 -6.91 29.65 -6.69Q30.4 -6.48 30.98 -6.03Q31.55 -5.58 31.96 -4.92Q32.38 -4.26 32.7 -3.37L33.89 0H30.06L29.28 -2.79Q29.03 -3.69 28.61 -4.22Q28.19 -4.75 27.51 -4.99Q26.83 -5.23 25.77 -5.23H24.55V0ZM37.66 0.29Q36.74 0.29 36.03 -0.07Q35.31 -0.43 34.9 -1.12Q34.49 -1.82 34.49 -2.84Q34.49 -3.8 34.86 -4.42Q35.23 -5.04 35.93 -5.41Q36.63 -5.78 37.61 -6.02Q38.59 -6.25 39.79 -6.44Q40.45 -6.55 40.88 -6.65Q41.3 -6.75 41.51 -6.96Q41.72 -7.16 41.72 -7.55Q41.72 -8.08 41.33 -8.45Q40.95 -8.83 40.12 -8.83Q39.55 -8.83 39.06 -8.62Q38.58 -8.41 38.25 -8.01Q37.92 -7.61 37.77 -7.02L34.79 -7.85Q35.04 -8.78 35.53 -9.44Q36.02 -10.11 36.72 -10.54Q37.42 -10.98 38.31 -11.18Q39.19 -11.38 40.21 -11.38Q41.89 -11.38 42.95 -10.84Q44.01 -10.29 44.52 -9.17Q45.04 -8.04 45.04 -6.28V-4.55Q45.04 -3.8 45.07 -3.05Q45.09 -2.29 45.14 -1.53Q45.19 -0.77 45.26 0H42.29Q42.21 -0.51 42.14 -1.2Q42.06 -1.88 42.02 -2.61H41.64Q41.36 -1.79 40.81 -1.13Q40.25 -0.46 39.46 -0.08Q38.66 0.29 37.66 0.29ZM39.18 -2.11Q39.55 -2.11 39.95 -2.25Q40.34 -2.38 40.69 -2.63Q41.05 -2.88 41.34 -3.25Q41.63 -3.62 41.78 -4.08L41.74 -5.64L42.19 -5.55Q41.82 -5.29 41.35 -5.15Q40.87 -5 40.38 -4.91Q39.89 -4.83 39.41 -4.73Q38.94 -4.64 38.57 -4.49Q38.19 -4.34 37.98 -4.09Q37.76 -3.83 37.76 -3.39Q37.76 -2.81 38.16 -2.46Q38.56 -2.11 39.18 -2.11ZM46.93 3.52V-5.56V-11.09H49.71L49.74 -7.91L50.12 -7.87Q50.31 -9.05 50.79 -9.84Q51.27 -10.62 52.03 -11Q52.79 -11.38 53.79 -11.38Q55.24 -11.38 56.28 -10.67Q57.33 -9.97 57.89 -8.65Q58.46 -7.33 58.46 -5.47Q58.46 -3.79 57.96 -2.49Q57.46 -1.19 56.47 -0.45Q55.47 0.29 53.97 0.29Q52.95 0.29 52.24 -0.08Q51.52 -0.45 51.03 -1.17Q50.54 -1.9 50.22 -2.97H49.82Q49.95 -2.4 50.06 -1.81Q50.17 -1.23 50.24 -0.67Q50.31 -0.12 50.31 0.4V3.52ZM52.73 -2.39Q53.42 -2.39 53.91 -2.77Q54.39 -3.15 54.66 -3.84Q54.92 -4.54 54.92 -5.44Q54.92 -6.41 54.65 -7.11Q54.37 -7.82 53.85 -8.21Q53.34 -8.6 52.65 -8.6Q52.03 -8.6 51.59 -8.32Q51.14 -8.05 50.86 -7.61Q50.57 -7.17 50.44 -6.66Q50.31 -6.15 50.31 -5.67V-5.24Q50.31 -4.82 50.42 -4.41Q50.52 -4.01 50.73 -3.64Q50.94 -3.28 51.24 -2.99Q51.53 -2.71 51.91 -2.55Q52.28 -2.39 52.73 -2.39ZM59.91 0V-11.09H63.3V0ZM61.61 -12.58Q60.65 -12.58 60.13 -12.99Q59.62 -13.39 59.62 -14.16Q59.62 -14.96 60.13 -15.36Q60.65 -15.77 61.61 -15.77Q62.6 -15.77 63.11 -15.36Q63.63 -14.95 63.63 -14.17Q63.63 -13.4 63.11 -12.99Q62.6 -12.58 61.61 -12.58ZM69.65 0.27Q67.68 0.27 66.76 -0.76Q65.84 -1.8 65.84 -4.07V-8.44H64.29L64.34 -11.03H65.38Q66.12 -11.05 66.48 -11.29Q66.84 -11.52 66.93 -12.12L67.19 -13.55H69.09V-11.09H71.76V-8.34H69.09V-4.23Q69.09 -3.51 69.44 -3.17Q69.79 -2.84 70.51 -2.84Q70.9 -2.84 71.25 -2.92Q71.6 -3.01 71.84 -3.15V-0.04Q71.17 0.17 70.62 0.22Q70.07 0.27 69.65 0.27ZM75.9 0.29Q74.98 0.29 74.26 -0.07Q73.54 -0.43 73.14 -1.12Q72.73 -1.82 72.73 -2.84Q72.73 -3.8 73.1 -4.42Q73.47 -5.04 74.17 -5.41Q74.87 -5.78 75.85 -6.02Q76.82 -6.25 78.03 -6.44Q78.69 -6.55 79.11 -6.65Q79.54 -6.75 79.75 -6.96Q79.96 -7.16 79.96 -7.55Q79.96 -8.08 79.57 -8.45Q79.18 -8.83 78.36 -8.83Q77.78 -8.83 77.3 -8.62Q76.82 -8.41 76.49 -8.01Q76.16 -7.61 76.01 -7.02L73.02 -7.85Q73.28 -8.78 73.77 -9.44Q74.26 -10.11 74.96 -10.54Q75.66 -10.98 76.54 -11.18Q77.43 -11.38 78.44 -11.38Q80.12 -11.38 81.18 -10.84Q82.25 -10.29 82.76 -9.17Q83.27 -8.04 83.27 -6.28V-4.55Q83.27 -3.8 83.3 -3.05Q83.33 -2.29 83.38 -1.53Q83.42 -0.77 83.5 0H80.52Q80.45 -0.51 80.37 -1.2Q80.3 -1.88 80.26 -2.61H79.87Q79.6 -1.79 79.05 -1.13Q78.49 -0.46 77.69 -0.08Q76.9 0.29 75.9 0.29ZM77.41 -2.11Q77.79 -2.11 78.18 -2.25Q78.57 -2.38 78.93 -2.63Q79.29 -2.88 79.58 -3.25Q79.86 -3.62 80.01 -4.08L79.98 -5.64L80.43 -5.55Q80.06 -5.29 79.58 -5.15Q79.11 -5 78.62 -4.91Q78.13 -4.83 77.65 -4.73Q77.18 -4.64 76.8 -4.49Q76.43 -4.34 76.21 -4.09Q76 -3.83 76 -3.39Q76 -2.81 76.4 -2.46Q76.79 -2.11 77.41 -2.11Z',
  dot: 'M86.52 0.27Q85.43 0.27 84.9 -0.19Q84.36 -0.65 84.36 -1.62Q84.36 -2.6 84.9 -3.07Q85.43 -3.53 86.52 -3.53Q87.63 -3.53 88.18 -3.07Q88.73 -2.6 88.73 -1.62Q88.73 0.27 86.52 0.27Z',
};

/** The wordmark for dark backgrounds, as an element. */
function logoEl() {
  const el = document.createElement('span');
  el.className = 'rc-logo';
  el.innerHTML = `<svg viewBox="${LOGO.x} ${LOGO.y} ${LOGO.w} ${LOGO.h}" role="img" aria-label="theKapita"><path fill="#fff" d="${LOGO.the}${LOGO.name}"/><path fill="${BRAND.emerald}" d="${LOGO.dot}"/></svg>`;
  return el;
}

/** The same wordmark on the canvas; (x, baseline) is its left edge. */
function drawLogo(g, x, baseline, scale) {
  g.save();
  g.translate(x, baseline); g.scale(scale, scale);
  g.fillStyle = '#ffffff'; g.fill(new Path2D(LOGO.the + LOGO.name));
  g.fillStyle = BRAND.emerald; g.fill(new Path2D(LOGO.dot));
  g.restore();
}

function injectStyle() {
  if (document.getElementById(`${ID}Style`)) return;
  const style = document.createElement('style');
  style.id = `${ID}Style`;
  style.textContent = `
    #${ID}{position:fixed;inset:0;z-index:2147482000;background:rgba(18,18,18,.62);display:flex;align-items:center;justify-content:center;padding:16px;font-family:${FONT_BODY}}
    #${ID} .rc-card{background:#fff;color:${BRAND.black};border-radius:26px;max-width:400px;width:100%;max-height:100%;overflow:auto;box-shadow:0 20px 60px rgba(0,0,0,.3)}
    #${ID} .rc-brand{background:${BRAND.black};display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 22px}
    #${ID} .rc-logo,#${ID} .rc-logo svg{display:block}
    #${ID} .rc-logo svg{width:107px;height:24px}
    #${ID} .rc-tag{background:rgba(0,208,132,.16);color:${BRAND.emerald};font:800 10px ${FONT_HEAD};text-transform:uppercase;letter-spacing:.5px;padding:5px 10px;border-radius:100px}
    #${ID} .rc-body{padding:28px 22px 22px}
    #${ID} .rc-tick{width:56px;height:56px;border-radius:50%;background:${BRAND.emeraldLight};color:${BRAND.emeraldDark};box-shadow:0 0 0 8px rgba(0,208,132,.1);display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:800;margin:0 auto 16px}
    #${ID} h2{margin:0;text-align:center;font:800 18px ${FONT_HEAD}}
    #${ID} .rc-amount{text-align:center;font:800 32px ${FONT_HEAD};letter-spacing:-1px;margin:4px 0 18px}
    #${ID} dl{margin:0 0 18px;border-top:2px dashed #cbd5e1}
    #${ID} .rc-row{display:flex;justify-content:space-between;gap:14px;padding:10px 0;border-bottom:1px solid #f1f5f9;font-size:13px}
    #${ID} .rc-row:last-child{border-bottom:0}
    #${ID} dt{color:#475569;font-weight:600}
    #${ID} dd{margin:0;font-weight:700;text-align:right;word-break:break-all}
    #${ID} .rc-actions{display:flex;gap:8px}
    #${ID} button{font:800 13px ${FONT_HEAD};flex:1;border-radius:14px;padding:13px;border:1px solid transparent;cursor:pointer}
    #${ID} .rc-done{background:${BRAND.emerald};color:${BRAND.black}}
    #${ID} .rc-share{background:#fff;color:${BRAND.black};border-color:#cbd5e1}
    @media (prefers-color-scheme: dark){#${ID} .rc-card{background:#1b1d1f;color:#f1f5f9}#${ID} dt{color:#94a3b8}#${ID} .rc-share{background:#26292c;color:#f1f5f9;border-color:#3a3f45}#${ID} dl{border-color:#3a3f45}#${ID} .rc-row{border-color:#2b2f33}#${ID} .rc-tick{background:rgba(0,208,132,.16);color:${BRAND.emerald}}}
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
  const font = FONT_BODY;
  const measure = document.createElement('canvas').getContext('2d');
  measure.font = `700 26px ${font}`;
  const valueW = 440;
  const laid = rows.map(([k, v]) => ({ k, lines: wrapText(measure, v, valueW) }));
  const rowsH = laid.reduce((n, r) => n + 30 + r.lines.length * 34, 0);
  const H = 356 + rowsH + 110;
  const scale = 2;
  const c = document.createElement('canvas');
  c.width = W * scale; c.height = H * scale;
  const g = c.getContext('2d');
  g.scale(scale, scale);
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, H);
  g.fillStyle = BRAND.black; g.fillRect(0, 0, W, 100);
  g.textBaseline = 'alphabetic';
  drawLogo(g, 48, 62, 1.9);
  g.font = `800 18px ${FONT_HEAD}`;
  const tag = 'PAYMENT RECEIPT';
  const tagW = g.measureText(tag).width + 36;
  g.fillStyle = 'rgba(0,208,132,0.16)';
  g.beginPath();
  if (g.roundRect) g.roundRect(W - 48 - tagW, 32, tagW, 36, 18); else g.rect(W - 48 - tagW, 32, tagW, 36);
  g.fill();
  g.fillStyle = BRAND.emerald; g.textAlign = 'center'; g.fillText(tag, W - 48 - tagW / 2, 56);
  g.beginPath(); g.arc(W / 2, 166, 46, 0, Math.PI * 2); g.fillStyle = 'rgba(0,208,132,0.1)'; g.fill();
  g.beginPath(); g.arc(W / 2, 166, 34, 0, Math.PI * 2); g.fillStyle = BRAND.emeraldLight; g.fill();
  g.strokeStyle = BRAND.emeraldDark; g.lineWidth = 6; g.lineCap = 'round'; g.lineJoin = 'round';
  g.beginPath(); g.moveTo(W / 2 - 15, 167); g.lineTo(W / 2 - 4, 178); g.lineTo(W / 2 + 16, 154); g.stroke();
  g.textAlign = 'center'; g.fillStyle = BRAND.black; g.font = `800 28px ${FONT_HEAD}`; g.fillText(title, W / 2, 252);
  g.font = `800 56px ${FONT_HEAD}`; g.fillText(money(amount), W / 2, 318);
  let y = 356;
  g.setLineDash([6, 6]); g.strokeStyle = '#cfd4da'; g.lineWidth = 2;
  g.beginPath(); g.moveTo(48, y); g.lineTo(W - 48, y); g.stroke();
  for (const r of laid) {
    y += 20;
    g.textAlign = 'left'; g.fillStyle = '#475569'; g.font = `600 24px ${font}`; g.fillText(r.k, 48, y + 26);
    g.textAlign = 'right'; g.fillStyle = BRAND.black; g.font = `700 26px ${font}`;
    r.lines.forEach((ln, i) => g.fillText(ln, W - 48, y + 26 + i * 34));
    y += r.lines.length * 34 + 10;
    g.beginPath(); g.moveTo(48, y); g.lineTo(W - 48, y); g.stroke();
  }
  g.setLineDash([]);
  g.textAlign = 'center'; g.fillStyle = '#98a2b3'; g.font = `500 20px ${font}`;
  g.fillText('Thank you for using theKapita', W / 2, H - 52);
  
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
      h('div', { class: 'rc-brand' }, logoEl(), h('span', { class: 'rc-tag' }, 'Payment Receipt')),
      h('div', { class: 'rc-body' },
      h('div', { class: 'rc-tick', 'aria-hidden': 'true' }, '✓'),
      h('h2', { id: `${ID}Title` }, title),
      h('div', { class: 'rc-amount' }, money(amount)),
      h('dl', {}, rows.map(([key, value]) => h('div', { class: 'rc-row' }, h('dt', {}, key), h('dd', {}, value)))),
      h('div', { class: 'rc-actions' }, share, pdfBtn, h('button', { type: 'button', class: 'rc-done', onclick: close }, 'Done')))));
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
    payment.token_pending ? ['Token', 'On the way'] : null,
    payment.message ? ['Message', payment.message] : null,
  ].filter(Boolean);
  showReceipt(title, payment.amount, rows);
}
