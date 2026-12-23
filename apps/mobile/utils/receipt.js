/** Turns a payment into a designed one-page PDF and opens the share sheet. Same layout as the web receipt image. */
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';

const TONES = { good: ['#007a4d', '✓'], warn: ['#b45309', '…'], bad: ['#b42318', '!'] };

// Names, billers and messages come from other people or providers, so they are escaped before going into HTML.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function receiptHtml({ title, amount, rows, token, tone = 'good' }) {
  const [colour, mark] = TONES[tone] || TONES.good;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>
@page{margin:0}*{margin:0;padding:0;box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{font-family:Helvetica,Arial,sans-serif;color:#14181f;background:#fff}
header{background:#121212;color:#fff;padding:22px 30px;display:flex;justify-content:space-between;align-items:center}
.brand{font-size:21px;font-weight:800}.brand i{color:#00d084;font-style:normal}header span{font-size:11px;color:#cbd5e1}
main{padding:24px 30px;text-align:center}
.tick{width:46px;height:46px;line-height:46px;border-radius:23px;background:${colour};color:#fff;font-size:24px;margin:0 auto 12px}
h1{font-size:15px}.amount{font-size:32px;font-weight:800;margin:8px 0 18px}
table{width:100%;border-collapse:collapse;border-top:1px dashed #d5dbe3}
td{padding:10px 0;border-bottom:1px dashed #d5dbe3;font-size:12px;vertical-align:top;text-align:left;color:#5b6675}
td+td{text-align:right;color:#14181f;font-weight:700;word-break:break-all;padding-left:14px}
.token{background:#e6fdf4;padding:14px;margin-top:16px}.token p{font-size:11px;color:#007a4d}
.token b{display:block;font-size:19px;margin-top:6px;word-break:break-all}
footer{margin-top:22px;font-size:11px;color:#5b6675}
</style></head><body>
<header><div class="brand">theKapita<i>.</i></div><span>Payment receipt</span></header>
<main><div class="tick">${mark}</div><h1>${esc(title)}</h1><div class="amount">${esc(amount)}</div>
<table>${rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>
${token ? `<div class="token"><p>Your token</p><b>${esc(token)}</b></div>` : ''}
<footer>Paid with theKapita<br>thekapita.com</footer></main></body></html>`;
}

export async function shareReceipt(receipt) {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this device.');
  // Page height follows the content so the PDF is one tidy page.
  const height = 360 + receipt.rows.reduce((sum, [, v]) => sum + 36 + Math.floor(String(v ?? '').length / 26) * 16, 0)
    + (receipt.token ? 100 : 0);
  const { uri } = await Print.printToFileAsync({ html: receiptHtml(receipt), width: 400, height });
  await Sharing.shareAsync(uri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf', dialogTitle: 'Share receipt' });
}
