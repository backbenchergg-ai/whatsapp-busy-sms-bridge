'use strict';

/**
 * MA MANASHA SAREE KUTHIR filled bill slips, legacy bill-data QR payloads and
 * exchange-window calculations. Kept separate from index.js so the PDF and
 * date rules can be tested without opening a WhatsApp session.
 */
const fs = require('fs');
const path = require('path');
const bwip = require('bwip-js');
const fontkit = require('fontkit');
const {
  PDFDocument,
  PDFHexString,
  PDFNumber,
  PDFOperator,
  PDFOperatorNames,
  rgb,
} = require('pdf-lib');

const ROOT = __dirname;
const TEMPLATE_PATH = path.join(ROOT, 'templates', 'bill-slip-template.pdf');
const BENGALI_FONT_PATH = path.join(ROOT, 'assets', 'fonts', 'NotoSansBengali-Regular.ttf');
const LATIN_FONT_PATH = path.join(ROOT, 'assets', 'fonts', 'DejaVuSans.ttf');
const LATIN_BOLD_FONT_PATH = path.join(ROOT, 'assets', 'fonts', 'DejaVuSans-Bold.ttf');
const MONO_FONT_PATH = path.join(ROOT, 'assets', 'fonts', 'DejaVuSansMono.ttf');
const MONO_BOLD_FONT_PATH = path.join(ROOT, 'assets', 'fonts', 'DejaVuSansMono-Bold.ttf');
const QR_PREFIX = 'MMSK-BILL:v1:';
const EXCHANGE_PERCENT = 20;
const EXCHANGE_WINDOW_DAYS = 100;
const DAY_MS = 24 * 60 * 60 * 1000;
const GST_NUMBER = '19BKRPM5139E1ZR';

// Read values from the text of a BUSY bill PDF, not only from message
// parameters. This also lets the Dashboard use the same parser for uploads.
async function extractBillPdfText(input, options) {
  const opts = options || {};
  let bytes;
  if (Buffer.isBuffer(input) || input instanceof Uint8Array) bytes = Buffer.from(input);
  else if (input && Buffer.isBuffer(input.buffer)) bytes = Buffer.from(input.buffer);
  else if (typeof input === 'string') {
    const value = input.trim();
    const dataUrl = /^data:[^,]*;base64,([\s\S]+)$/i.exec(value);
    bytes = Buffer.from(dataUrl ? dataUrl[1] : value, 'base64');
  } else throw new Error('INVALID_PDF');
  const header = bytes.indexOf(Buffer.from('%PDF-'));
  if (bytes.length < 8 || header < 0 || header > 1023) throw new Error('INVALID_PDF');
  if (header > 0) bytes = bytes.subarray(header);
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await pdfjs.getDocument({
    data: new Uint8Array(bytes), disableWorker: true, isEvalSupported: false,
  }).promise;
  const pages = [];
  const pageCount = Math.min(document.numPages || 1, opts.maxPages || 5);
  for (let number = 1; number <= pageCount; number += 1) {
    const page = await document.getPage(number);
    const content = await page.getTextContent();
    // Group glyphs/words by their PDF baseline. BUSY often puts several
    // labels and values on one printed line, but puts product rows on their
    // own line; preserving that distinction makes the parser reliable.
    const items = content.items.filter((item) => item && typeof item.str === 'string' && item.str.trim())
      .map((item) => ({ text: item.str, x: item.transform ? item.transform[4] : 0, y: item.transform ? item.transform[5] : 0 }))
      .sort((a, b) => Math.abs(b.y - a.y) > 2 ? b.y - a.y : a.x - b.x);
    const lines = [];
    items.forEach((item) => {
      const line = lines[lines.length - 1];
      if (line && Math.abs(line.y - item.y) <= 2) line.items.push(item);
      else lines.push({ y: item.y, items: [item] });
    });
    pages.push(lines.map((line) => line.items.sort((a, b) => a.x - b.x)
      .map((item) => item.text).join(' ').replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n'));
  }
  await document.destroy();
  return pages.join('\n');
}

function parseBusyBillText(text) {
  const source = String(text || '')
    .replace(/\r/g, '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .slice(0, 20000);
  const lines = source.split('\n');
  const flat = source.replace(/\s+/g, ' ').trim();
  // Some PDF extractors return "27 - 12 - 2026" or "MMSK - 20261227 - 001"
  // as separate glyph runs. Normalize only the field text used by the
  // invoice/date expressions; prose and product names keep their spacing.
  const fieldFlat = flat.replace(/\s*([/-])\s*/g, '$1').replace(/(\d)\s*\.\s*(\d)/g, '$1.$2');
  const first = (regex, input) => {
    const match = String(input || flat).match(regex);
    return match && match[1] ? clean(match[1], 180) : '';
  };

  // These expressions also handle BUSY's single-line message wording. PDF
  // extraction normally supplies one labelled field per line, while BUSY may
  // put the invoice, date, product and amounts on the same line. BUSY SMS
  // templates also use "Sale Vch No" / "Sales Voucher No" for the invoice.
  const invoice = first(/(?:invoice|bill|vch|(?:sale|sales|purchase|purchases)\s+(?:vch|voucher))\s*(?:no|number|num)?\.?\s*[:.\-]?\s*#?\s*([A-Za-z0-9][A-Za-z0-9/_.-]*\d[A-Za-z0-9/_.-]*)/i, fieldFlat);
  const date = first(/(?:dated?|date)\s*[:\-]?\s*(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/i, fieldFlat);
  let name = first(/\bDear\s+'([^']+)'/i) || first(/\bDear\s+([^,\n]{2,60}),/i);
  if (!name) {
    const nextField = /^(?:invoice|bill|vch|(?:sale|sales|purchase|purchases)\s+(?:vch|voucher)|dated?|date|mobile|phone|contact|product|item|amount|total|grand|net)\b/i;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const match = line.match(/(?:customer|party|buyer)(?:\s+name)?\s*[:\-]\s*([^|\n]{2,120}?)(?=\s+(?:invoice|date|mobile|phone|contact|product|item|amount|total|grand|net)\b|$)/i);
      if (match) { name = clean(match[1], 120); break; }
      // A PDF can put the value on the next printed line after a bare
      // "Customer:" label. Do not consume the next labelled field or an
      // underscore placeholder as though it were a customer name.
      if (!/(?:customer|party|buyer)(?:\s+name)?\s*[:\-]\s*$/i.test(line)) continue;
      for (let j = i + 1; j < lines.length; j += 1) {
        const candidate = lines[j].trim();
        if (!candidate) continue;
        if (nextField.test(candidate) || /^_{2,}$/.test(candidate)) break;
        name = clean(candidate, 120);
        break;
      }
      if (name) break;
    }
  }
  name = name.replace(/^[_]+$|[_]+$/g, '').trim();
  const mobile = first(/\b(?:mobile|phone|contact)(?:\s*(?:no|number))?\s*[:.\-]?\s*(\+?\d[\d\s-]{7,16}\d)/i);
  let product = first(/(?:product|item|saree)(?:\s+name)?\s*:\s*([^,\r\n]+)/i);
  if (product) {
    product = product.replace(/\s+(?:https?:\/\/|files\.busy\.in)\S*.*$/i, '')
      .split(/\s+(?:product|item)\s+(?:amount|price)\b/i)[0].trim();
  }
  let productAmount = first(/(?:product|item|saree)\s*(?:amount|price)\s*(?:is)?\s*[:\-]?\s*(?:(?:rs|inr)\.?\s*|₹\s*)?([\d][\d,]*(?:\.\d{1,2})?)/i);
  let total = first(/(?:total\s+amount|grand\s+total|net\s+amount|net\s+total|total\s+bill|bill\s+total|invoice\s+total|payable\s+amount|total)\s*(?:is)?\s*:?\s*(?:(?:rs|inr)\.?\s*|₹\s*)?([\d][\d,]*(?:\.\d{1,2})?)/i);

  // In the supplied layout the product row is "Sarre ₹ ______" directly
  // below the PRODUCT NAME / AMOUNT headings. Read that row without
  // mistaking the header for a value.
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (!/product\s+name/i.test(lines[i]) || !/amount/i.test(lines[i])) continue;
    let rowIndex = i + 1;
    while (rowIndex < lines.length && !lines[rowIndex].trim()) rowIndex += 1;
    if (rowIndex >= lines.length) break;
    const row = lines[rowIndex];
    const rowProduct = row.match(/^\s*([^₹\d][^₹]{1,119}?)(?:\s+₹|\s+(?:rs\.?|inr)\b|$)/i);
    if (rowProduct && !/^product\s+name/i.test(rowProduct[1])) product = clean(rowProduct[1], 180);
    const rowAmount = row.match(/(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d{1,2})?)/i)
      || row.match(/(?:^|\s)([\d,]+\.\d{1,2})\s*$/);
    if (rowAmount) productAmount = rowAmount[1];
    break;
  }
  if (!total) total = first(/(?:^|\s)amount\s*(?:is)?\s*[:\-]?\s*(?:(?:rs|inr)\.?\s*|₹\s*)?([\d][\d,]*(?:\.\d{1,2})?)/i);
  // BUSY's SMS/PDF variant says "account has been debited by Rs. …"
  // instead of using a Total Amount label.
  if (!total) total = first(/\bdebited\s+(?:by|with)\s*(?:(?:rs|inr)\.?\s*|₹\s*)?([\d][\d,]*(?:\.\d{1,2})?)/i);
  const money = (value) => clean(String(value || '')
    .replace(/^(?:rs\.?|inr|₹)\s*/i, '')
    .replace(/^[_]+|[_]+$/g, '')
    .replace(/[_\s]+$/g, ''), 180);
  return normalizeBill({
    invoice, date, name, number: mobile.replace(/[\s-]/g, ''),
    product: product || undefined, amount: money(total), productAmount: money(productAmount),
  });
}

async function billFromPdf(input, options) {
  return parseBusyBillText(await extractBillPdfText(input, options));
}

function clean(value, max) {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  return max ? text.slice(0, max) : text;
}

function amountNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  const match = String(value).replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const number = Number(match[0]);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function groupIndianInteger(digits) {
  const sign = digits.startsWith('-') ? '-' : '';
  const raw = sign ? digits.slice(1) : digits;
  if (raw.length <= 3) return sign + raw;
  const last = raw.slice(-3);
  const rest = raw.slice(0, -3);
  return sign + rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + last;
}

function formatMoney(value) {
  const number = amountNumber(value);
  if (number === null) return '';
  const fixed = Math.abs(number).toFixed(2);
  const parts = fixed.split('.');
  return (number < 0 ? '-' : '') + groupIndianInteger(parts[0]) + '.' + parts[1];
}

function formatInr(value) {
  const formatted = formatMoney(value);
  return formatted ? '\u20B9' + formatted : '';
}

function normalizeBill(input) {
  const bill = input && typeof input === 'object' ? input : {};
  const total = bill.totalAmount !== undefined && bill.totalAmount !== null && bill.totalAmount !== ''
    ? bill.totalAmount
    : bill.amount !== undefined && bill.amount !== null && bill.amount !== ''
      ? bill.amount
      : bill.amountValue !== undefined && bill.amountValue !== null ? bill.amountValue : bill.total;
  const explicitProductAmount = bill.productAmount !== undefined && bill.productAmount !== null && bill.productAmount !== ''
    ? bill.productAmount
    : bill.itemAmount !== undefined && bill.itemAmount !== null ? bill.itemAmount : '';
  const product = clean(bill.product || bill.productName || bill.item || bill.itemName, 180);
  // A single-product BUSY slip commonly supplies only one amount. In that
  // case it is both the product amount and the total; an explicit product
  // amount always wins when BUSY supplies separate values.
  const productAmount = explicitProductAmount !== undefined && explicitProductAmount !== null && explicitProductAmount !== ''
    ? explicitProductAmount
    : (product && total !== undefined && total !== null && total !== '' ? total : '');
  return {
    id: clean(bill.id || bill.billId || bill.reference, 120),
    invoice: clean(bill.invoice || bill.invoiceNo || bill.invoice_number || bill.billNo, 120),
    number: clean(bill.number || bill.mobile || bill.phone || bill.customerMobile, 40),
    name: clean(bill.name || bill.customer || bill.customerName, 120),
    date: clean(bill.date || bill.billDate || bill.invoiceDate, 40),
    product,
    amount: total === undefined || total === null ? '' : formatMoney(total),
    amountValue: amountNumber(total),
    productAmount: productAmount === undefined || productAmount === null ? '' : formatMoney(productAmount),
    productAmountValue: amountNumber(productAmount),
  };
}

function hasBillSlipData(input) {
  const bill = normalizeBill(input);
  return Boolean(bill.invoice || bill.date || bill.product || bill.amount || bill.productAmount);
}

function makeBillQrPayload(input) {
  const bill = normalizeBill(input);
  // The QR is deliberately self-contained, while the server prefers a saved
  // bill with the same reference when one exists. Compact keys keep the QR
  // readable at a normal printed-slip size.
  const data = { v: 1 };
  if (bill.id) data.r = bill.id;
  if (bill.invoice) data.i = bill.invoice;
  if (bill.number) data.n = bill.number;
  if (bill.name) data.c = bill.name;
  if (bill.date) data.d = bill.date;
  if (bill.product) data.p = bill.product;
  if (bill.amount) data.a = bill.amount;
  if (bill.productAmount) data.pa = bill.productAmount;
  return QR_PREFIX + Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
}

function parseBillQrPayload(payload) {
  const text = String(payload == null ? '' : payload).trim();
  if (!text || text.length > 5000 || !text.startsWith(QR_PREFIX)) {
    throw new Error('INVALID_BILL_QR');
  }
  let data;
  try {
    data = JSON.parse(Buffer.from(text.slice(QR_PREFIX.length), 'base64url').toString('utf8'));
  } catch (_) {
    throw new Error('INVALID_BILL_QR');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) || Number(data.v) !== 1) {
    throw new Error('INVALID_BILL_QR');
  }
  return normalizeBill({
    id: data.r,
    invoice: data.i,
    number: data.n,
    name: data.c,
    date: data.d,
    product: data.p,
    amount: data.a,
    productAmount: data.pa,
  });
}

// PDF dates are date-only UTC values. This avoids a timezone/DST off-by-one
// when a bill is scanned on a different day from the server.
function parseDateOnly(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
  }
  const raw = String(value).trim();
  let year, month, day;
  let match = raw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:\b|T|\s)/);
  if (match) {
    year = Number(match[1]); month = Number(match[2]); day = Number(match[3]);
  } else {
    match = raw.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:\b|\s)/);
    if (!match) return null;
    day = Number(match[1]); month = Number(match[2]); year = Number(match[3]);
    if (year < 100) year += 2000;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date;
}

function isoDate(date) {
  return date ? date.toISOString().slice(0, 10) : '';
}

function displayDate(date) {
  if (!date) return '';
  return [String(date.getUTCDate()).padStart(2, '0'), String(date.getUTCMonth() + 1).padStart(2, '0'), date.getUTCFullYear()].join('-');
}

function calculateBillWindow(value, asOf) {
  const billDate = parseDateOnly(value);
  const today = parseDateOnly(asOf || new Date()) || parseDateOnly(new Date());
  if (!billDate || !today) {
    return {
      billDate: '', returnDate: '', returnDateDisplay: '', asOf: isoDate(today),
      elapsedDays: null, remainingDays: null, daysAgo: null, daysRemaining: null,
      rawElapsedDays: null, rawRemainingDays: null, windowActive: false, windowStatus: 'unavailable',
    };
  }
  const difference = Math.round((today.getTime() - billDate.getTime()) / DAY_MS);
  const returnDate = new Date(billDate.getTime() + EXCHANGE_WINDOW_DAYS * DAY_MS);
  const elapsed = Math.max(0, difference);
  const remaining = Math.max(0, EXCHANGE_WINDOW_DAYS - elapsed);
  return {
    billDate: isoDate(billDate),
    returnDate: isoDate(returnDate),
    returnDateDisplay: displayDate(returnDate),
    asOf: isoDate(today),
    elapsedDays: elapsed,
    remainingDays: remaining,
    daysAgo: elapsed,
    daysRemaining: remaining,
    rawElapsedDays: difference,
    rawRemainingDays: EXCHANGE_WINDOW_DAYS - difference,
    futureDays: difference < 0 ? -difference : 0,
    windowActive: difference >= 0 && difference <= EXCHANGE_WINDOW_DAYS,
    windowStatus: difference < 0 ? 'future' : difference <= EXCHANGE_WINDOW_DAYS ? 'active' : 'expired',
  };
}

function calculateExchangeLimit(value) {
  const amount = amountNumber(value);
  if (amount === null) return null;
  return Math.round((amount * EXCHANGE_PERCENT / 100 + Number.EPSILON) * 100) / 100;
}

function buildExchangeDetails(input, asOf) {
  const bill = normalizeBill(input);
  const sourceAmount = bill.amountValue !== null ? bill.amountValue : bill.productAmountValue;
  const limit = calculateExchangeLimit(sourceAmount);
  return Object.assign(calculateBillWindow(bill.date || input && input.time, asOf), {
    bill: bill,
    exchangePercent: EXCHANGE_PERCENT,
    exchangeWindowDays: EXCHANGE_WINDOW_DAYS,
    exchangeLimit: limit,
    maxExchangeValue: limit,
    exchangeLimitDisplay: formatInr(limit),
    exchangeRule: 'Maximum exchange value is 20% of the purchase/bill amount',
  });
}

// ---- Unicode text drawing -------------------------------------------------
// pdf-lib's normal drawText API does not apply glyph positions. Bengali needs
// those positions for matras/conjuncts, so we use fontkit's shaped glyph run
// and emit Identity-H glyph operators with the public pdf-lib primitives.
function operator(name, args) {
  return PDFOperator.of(PDFOperatorNames[name], args || []);
}
function pdfNumber(value) {
  return PDFNumber.of(Number(Number(value).toFixed(5)));
}
function isBengaliCharacter(character) {
  const code = character.codePointAt(0);
  return code >= 0x0980 && code <= 0x09ff;
}
function textRuns(text) {
  const runs = [];
  Array.from(String(text || '')).forEach((character) => {
    const kind = isBengaliCharacter(character) ? 'bengali' : 'latin';
    const previous = runs[runs.length - 1];
    if (previous && previous.kind === kind) previous.text += character;
    else runs.push({ kind, text: character });
  });
  return runs;
}
function fontForRun(fonts, kind) {
  return kind === 'bengali' ? fonts.bengali : fonts.latin;
}
function measureRun(font, text, size) {
  if (!text) return 0;
  try { return font.widthOfTextAtSize(text, size); }
  catch (_) { return 0; }
}
function measureUnicodeText(text, fonts, size) {
  return textRuns(text).reduce((total, run) => total + measureRun(fontForRun(fonts, run.kind), run.text, size), 0);
}
function fontKey(page, fonts, font, kind) {
  if (!page.__mmskFontKeys) page.__mmskFontKeys = new Map();
  const key = kind + ':' + font.name;
  if (!page.__mmskFontKeys.has(key)) {
    const tag = kind === 'bengali' ? 'MMSKBengali' : 'MMSKLatin';
    page.__mmskFontKeys.set(key, page.node.newFontDictionary(tag, font.ref));
  }
  return page.__mmskFontKeys.get(key);
}
function shapedRunOperators(page, font, key, text, x, y, size, color) {
  const layout = font.embedder.font.layout(text);
  const units = font.embedder.font.unitsPerEm || 1000;
  const scale = size / units;
  let originX = x;
  let originY = y;
  const operators = [
    operator('PushGraphicsState'),
    operator('BeginText'),
    operator('NonStrokingColorRgb', [pdfNumber(color.red), pdfNumber(color.green), pdfNumber(color.blue)]),
    operator('SetFontAndSize', [key, pdfNumber(size)]),
  ];
  layout.glyphs.forEach((glyph, index) => {
    const position = layout.positions[index] || { xAdvance: glyph.advanceWidth || 0, yAdvance: 0, xOffset: 0, yOffset: 0 };
    const glyphX = originX + (position.xOffset || 0) * scale;
    const glyphY = originY + (position.yOffset || 0) * scale;
    operators.push(operator('SetTextMatrix', [pdfNumber(1), pdfNumber(0), pdfNumber(0), pdfNumber(1), pdfNumber(glyphX), pdfNumber(glyphY)]));
    operators.push(operator('ShowText', [PDFHexString.of(glyph.id.toString(16).padStart(4, '0'))]));
    originX += (position.xAdvance || 0) * scale;
    originY += (position.yAdvance || 0) * scale;
  });
  operators.push(operator('EndText'), operator('PopGraphicsState'));
  page.pushOperators(...operators);
  return originX - x;
}
function fitUnicodeText(text, fonts, size, maxWidth) {
  let value = clean(text);
  if (!value || !maxWidth) return value;
  if (measureUnicodeText(value, fonts, size) <= maxWidth) return value;
  const characters = Array.from(value);
  while (characters.length > 1) {
    characters.pop();
    const candidate = characters.join('') + '...';
    if (measureUnicodeText(candidate, fonts, size) <= maxWidth) return candidate;
  }
  return '...';
}
function drawUnicodeText(page, text, options) {
  const opts = options || {};
  const fonts = opts.fonts;
  const original = clean(text);
  if (!original || !fonts) return { width: 0, size: opts.size || 10 };
  let size = opts.size || 10;
  const maxWidth = opts.maxWidth || 0;
  let value = original;
  if (maxWidth) {
    while (size > 7 && measureUnicodeText(value, fonts, size) > maxWidth) size -= 0.5;
    value = fitUnicodeText(value, fonts, size, maxWidth);
  }
  const width = measureUnicodeText(value, fonts, size);
  let x = opts.x || 0;
  if (opts.align === 'right') x -= width;
  else if (opts.align === 'center') x -= width / 2;
  const baseline = opts.baseline !== undefined ? opts.baseline : page.getHeight() - (opts.top || 0) - size;
  const color = opts.color || rgb(0, 0, 0);
  let cursor = x;
  textRuns(value).forEach((run) => {
    const font = fontForRun(fonts, run.kind);
    const key = fontKey(page, fonts, font, run.kind);
    const runWidth = shapedRunOperators(page, font, key, run.text, cursor, baseline, size, color);
    cursor += runWidth;
  });
  return { width, size, text: value };
}

async function createFilledBillPdf(input, options) {
  const opts = options || {};
  const bill = normalizeBill(input);
  const template = fs.readFileSync(opts.templatePath || TEMPLATE_PATH);
  const pdf = await PDFDocument.load(template);
  pdf.registerFontkit(fontkit);
  const fonts = {
    latin: await pdf.embedFont(fs.readFileSync(opts.latinFontPath || LATIN_FONT_PATH), { subset: false }),
    latinBold: await pdf.embedFont(fs.readFileSync(opts.latinBoldFontPath || LATIN_BOLD_FONT_PATH), { subset: false }),
    mono: await pdf.embedFont(fs.readFileSync(opts.monoFontPath || MONO_FONT_PATH), { subset: false }),
    monoBold: await pdf.embedFont(fs.readFileSync(opts.monoBoldFontPath || MONO_BOLD_FONT_PATH), { subset: false }),
    bengali: await pdf.embedFont(fs.readFileSync(opts.bengaliFontPath || BENGALI_FONT_PATH), { subset: false }),
  };
  const page = pdf.getPage(0);
  const ink = rgb(0, 0, 0);
  const fontsWithLatin = (font) => font ? Object.assign({}, fonts, { latin: font }) : fonts;
  const drawBaseline = (text, x, topBaseline, size, maxWidth, align, font) => drawUnicodeText(page, text, {
    fonts: fontsWithLatin(font), x, baseline: page.getHeight() - topBaseline,
    size: size || 10, maxWidth: maxWidth || 0, align: align || 'left', color: ink,
  });

  // Coordinates are copied from the supplied original PDF (top-left origin).
  // The static shop name, labels, Bengali branding and thank-you text remain
  // untouched; only the variable fields and the old barcode are regenerated.
  drawBaseline(bill.invoice, 347.130, 181.0958, 12.9782, 220, 'right', fonts.monoBold);
  drawBaseline(bill.date, 347.135, 202.9590, 12.9782, 220, 'right', fonts.mono);
  drawBaseline(bill.name || '__________________', 206.495, 224.8222, 12.9782, 140.631, 'left', fonts.mono);
  drawBaseline(bill.number || '__________________', 206.495, 246.6854, 12.9782, 140.631, 'left', fonts.mono);
  drawBaseline(bill.product, 34.887, 330.9590, 14.1429, 170, 'left', fonts.latinBold);
  drawBaseline(bill.productAmount ? '₹ ' + bill.productAmount : '₹ ____________', 216.212, 331.2472, 14.9748, 126.208, 'left', fonts.monoBold);
  drawBaseline(bill.amount ? '₹ ' + bill.amount : '₹ ____________', 200.940, 396.0384, 16.6387, 140.231, 'left', fonts.monoBold);

  // Keep the required GST inside the supplied invoice border. The original
  // header has no dedicated GST row, so use the small clear strip above the
  // shop title rather than printing outside the page design.
  drawBaseline('GST: ' + GST_NUMBER, 347.0, 27.0, 7.5, 130, 'right', fonts.latinBold);

  // The original linear barcode carries the invoice/reference, not the old
  // self-contained QR payload. Its supplied footprint is 278.9391 x 54.2394
  // points. Draw bwip-js's vertical SVG strokes as exact PDF rectangles so the
  // bars fill that footprint without raster resampling or a shorter SVG height.
  const barcodeSource = clean(bill.invoice || bill.id || 'MMSK-BILL', 80);
  const barcodeText = /^[\x20-\x7E]+$/.test(barcodeSource) ? barcodeSource : 'MMSK-BILL';
  const barcodeSvg = await bwip.toSVG({
    bcid: 'code128', text: barcodeText, scaleX: 2, scaleY: 2, height: 9,
    // Ten source modules on each side provide the Code128 quiet zone.
    includetext: false, backgroundcolor: 'ffffff', paddingwidth: 10, paddingheight: 0,
  });
  const barcodeRect = opts.barcodeRect || {
    x: 49.1892, top: 496.8759, width: 278.9391, height: 54.2394,
  };
  const barcodeY = page.getHeight() - barcodeRect.top - barcodeRect.height;
  page.drawRectangle({ x: barcodeRect.x, y: barcodeY, width: barcodeRect.width, height: barcodeRect.height, color: rgb(1, 1, 1) });
  const viewBox = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(barcodeSvg);
  if (!viewBox) throw new Error('BARCODE_SVG_INVALID');
  const svgWidth = Number(viewBox[1]);
  const svgHeight = Number(viewBox[2]);
  if (!svgWidth || !svgHeight) throw new Error('BARCODE_SVG_INVALID');
  const barcodeScaleX = barcodeRect.width / svgWidth;
  const barcodePaths = barcodeSvg.match(/<path\b[^>]*>/g) || [];
  let barcodeBarCount = 0;
  for (const pathTag of barcodePaths) {
    const pathData = /\bd="([^"]+)"/.exec(pathTag);
    if (!pathData) continue;
    const strokeWidth = Number((/stroke-width="([\d.]+)"/.exec(pathTag) || [])[1] || 1);
    const segmentPattern = /M\s*([\d.]+)\s+([\d.]+)\s*L\s*([\d.]+)\s+([\d.]+)/g;
    let segment;
    while ((segment = segmentPattern.exec(pathData[1]))) {
      const x1 = Number(segment[1]);
      const y1 = Number(segment[2]);
      const x2 = Number(segment[3]);
      const y2 = Number(segment[4]);
      if (Math.abs(x1 - x2) > 0.001 || Math.abs(y1 - y2) < 0.001) continue;
      const barWidth = strokeWidth * barcodeScaleX;
      const barX = barcodeRect.x + (x1 - strokeWidth / 2) * barcodeScaleX;
      // SVG's y-axis points down; PDF's points up. Preserve the line's full
      // vertical extent while mapping it into the original barcode footprint.
      const pdfY1 = barcodeY + (1 - y1 / svgHeight) * barcodeRect.height;
      const pdfY2 = barcodeY + (1 - y2 / svgHeight) * barcodeRect.height;
      page.drawRectangle({
        x: barX, y: Math.min(pdfY1, pdfY2), width: barWidth,
        height: Math.abs(pdfY2 - pdfY1), color: ink,
      });
      barcodeBarCount += 1;
    }
  }
  if (!barcodeBarCount) throw new Error('BARCODE_SVG_INVALID');
  drawBaseline('*' + barcodeText + '*', barcodeRect.x + barcodeRect.width / 2, 568.2632, 12.4790, barcodeRect.width - 20, 'center', fonts.monoBold);

  pdf.setTitle('MA MANASHA SAREE KUTHIR - Bill Slip');
  pdf.setAuthor('MA MANASHA SAREE KUTHIR');
  pdf.setSubject(bill.invoice ? 'Invoice ' + bill.invoice : 'Bill slip');
  pdf.setCreator('MA MANASHA SAREE KUTHIR bill slip generator');
  const buffer = Buffer.from(await pdf.save());
  const safeInvoice = (bill.invoice || 'bill').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80);
  return {
    buffer,
    fileName: 'MMSK-' + safeInvoice + '.pdf',
    barcodeText,
    barcode: { bcid: 'code128', x: barcodeRect.x, top: barcodeRect.top, width: barcodeRect.width, height: barcodeRect.height },
    qrPayload: null,
    bill,
  };
}

module.exports = {
  QR_PREFIX,
  EXCHANGE_PERCENT,
  EXCHANGE_WINDOW_DAYS,
  TEMPLATE_PATH,
  amountNumber,
  formatMoney,
  formatInr,
  normalizeBill,
  hasBillSlipData,
  makeBillQrPayload,
  parseBillQrPayload,
  parseDateOnly,
  calculateBillWindow,
  calculateExchangeLimit,
  buildExchangeDetails,
  extractBillPdfText,
  parseBusyBillText,
  billFromPdf,
  createFilledBillPdf,
};
