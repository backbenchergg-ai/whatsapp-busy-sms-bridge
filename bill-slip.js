'use strict';

/**
 * MA MANASHA SAREE KUTHIR filled bill slips, bill-data QR codes and the
 * exchange-window calculations. Kept separate from index.js so the PDF and
 * date rules can be tested without opening a WhatsApp session.
 */
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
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
const QR_PREFIX = 'MMSK-BILL:v1:';
const EXCHANGE_PERCENT = 20;
const EXCHANGE_WINDOW_DAYS = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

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
    bengali: await pdf.embedFont(fs.readFileSync(opts.bengaliFontPath || BENGALI_FONT_PATH), { subset: false }),
  };
  const page = pdf.getPage(0);
  const ink = rgb(0, 0, 0);
  const draw = (text, x, top, size, maxWidth, align) => drawUnicodeText(page, text, {
    fonts, x, top, size: size || 10, maxWidth: maxWidth || 0, align: align || 'left', color: ink,
  });

  // Values occupy the blank areas of the supplied template. The static shop
  // name, labels, Bengali branding and thank-you text remain untouched.
  // The template's full "Invoice Number:" label extends to x=150;
  // keep the value clear of it rather than overlapping the label.
  draw(bill.invoice, 160, 169, 10, 187);
  draw(bill.date, 140, 191, 10, 207);
  draw(bill.name, 140, 213, 10, 207);
  draw(bill.number, 140, 235, 10, 207);
  draw(bill.product, 36, 318, 12, 165);
  draw(bill.productAmount, 235, 318, 12, 107);
  draw(bill.amount, 221, 381, 14, 120);

  const qrPayload = makeBillQrPayload(Object.assign({}, bill, { id: bill.id }));
  const qrPng = await QRCode.toBuffer(qrPayload, {
    type: 'png', width: 720, margin: 2, errorCorrectionLevel: 'M',
    color: { dark: '#000000', light: '#ffffff' },
  });
  const qrImage = await pdf.embedPng(qrPng);
  const qrSize = opts.qrSize || 150;
  const qrX = opts.qrX || 405;
  const qrTop = opts.qrTop || 480;
  const qrY = page.getHeight() - qrTop - qrSize;
  page.drawRectangle({
    x: qrX - 6, y: qrY - 6, width: qrSize + 12, height: qrSize + 12,
    color: rgb(1, 1, 1), borderColor: ink, borderWidth: 0.8,
  });
  page.drawImage(qrImage, { x: qrX, y: qrY, width: qrSize, height: qrSize });
  draw('BILL DATA QR', qrX, qrTop - 20, 10, qrSize + 12);
  draw('Scan for bill + exchange details', qrX, qrTop + qrSize + 12, 8, 205);

  pdf.setTitle('MA MANASHA SAREE KUTHIR - Bill Slip');
  pdf.setAuthor('MA MANASHA SAREE KUTHIR');
  pdf.setSubject(bill.invoice ? 'Invoice ' + bill.invoice : 'Bill slip');
  pdf.setCreator('MA MANASHA SAREE KUTHIR bill slip generator');
  const buffer = Buffer.from(await pdf.save());
  const safeInvoice = (bill.invoice || 'bill').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80);
  return {
    buffer,
    fileName: 'MMSK-' + safeInvoice + '.pdf',
    qrPayload,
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
  createFilledBillPdf,
};
