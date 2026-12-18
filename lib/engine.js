/*
 * BOQGuard audit engine
 * Deterministic, rules-based checks shared by the browser page and the Node server.
 * No dependencies, no network calls, no AI/LLM.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BOQGuardEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VERSION = '1.0.0';
  const DEFAULT_CURRENCY = '\u20A6'; // NGN naira sign
  const DEFAULT_THRESHOLD_PERCENT = 10;
  const MAX_INPUT_CHARS = 100000;
  const MAX_INPUT_LINES = 2000;
  const MAX_QUANTITY_VALUE = 1000000000;
  const MAX_MONEY_VALUE = 10000000000; // 10 billion per rate/amount/reference
  const MAX_SAFE_CENTS = 9000000000000000n;

  const CHECKLIST_WORDING =
    'Potentially overlooked - check if required by drawings/specifications.';

  const SAMPLE_BOQ_NAME = 'Sample BOQ \u2014 planted errors';
  const SAMPLE_BOQ = [
    'item,quantity,unit,rate,amount',
    'Cement 50kg bags,240,bags,9500,2052000',
    'Sharp sand,18,m3,22000,396000',
    'Granite 3/4 inch,26,m3,28000,772800',
    'BRC mesh,12,sheets,45000,540000',
    'Binding wire,8,rolls,6500,52000',
    'Formwork timber,60,planks,3800,228000',
    'Sharp sand,18,m3,22000,396000',
    'GRAND TOTAL,,,,4336800'
  ].join('\n');

  const CHECKLIST_STATUS_VALUES = ['unreviewed', 'reviewed', 'required-absent', 'not-applicable'];
  const CHECKLIST_STATUS_LABELS = {
    unreviewed: 'Not reviewed',
    reviewed: 'Reviewed',
    'required-absent': 'Required but absent',
    'not-applicable': 'Not applicable'
  };

  const DUPLICATE_LABELS = {
    exact: 'Exact duplicate',
    possible: 'Possible duplicate',
    'requires-review': 'Requires review'
  };

  const FORMAT_LABELS = {
    csv: 'CSV (comma-separated)',
    tsv: 'TSV (tab-separated)',
    pipe: 'Pipe-separated (|)',
    unknown: 'Delimiter not detected'
  };

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  /* ------------------------------------------------------------------ *
   * Small utilities
   * ------------------------------------------------------------------ */

  function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function stripDiacritics(value) {
    const s = String(value == null ? '' : value);
    return typeof s.normalize === 'function'
      ? s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      : s;
  }

  function previewText(value, maxLength) {
    const limit = maxLength || 48;
    const s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    return s.length > limit ? s.slice(0, limit - 1) + '\u2026' : s;
  }

  function normalizeCurrencySymbol(value) {
    if (value === undefined || value === null) return DEFAULT_CURRENCY;
    const s = String(value).trim().slice(0, 8);
    return s || DEFAULT_CURRENCY;
  }

  function normalizeItem(value) {
    let s = stripDiacritics(value).toLowerCase();
    s = s.replace(/&/g, ' and ');
    s = s.replace(/[^a-z0-9]+/g, ' ');
    s = s.replace(/([0-9])([a-z])/g, '$1 $2').replace(/([a-z])([0-9])/g, '$1 $2');
    return s.trim().replace(/\s+/g, ' ');
  }

  function normalizeUnit(value) {
    let s = stripDiacritics(value).toLowerCase();
    s = s.replace(/[^a-z0-9]+/g, ' ');
    return s.trim().replace(/\s+/g, ' ');
  }

  function makeReferenceKey(item, unit) {
    return normalizeItem(item) + '||' + normalizeUnit(unit);
  }

  function groupDigits(digits) {
    return String(digits).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function formatMoney(value, currencySymbol) {
    const symbol = normalizeCurrencySymbol(currencySymbol);
    const n = Number(value);
    if (!Number.isFinite(n)) return '\u2014';
    const negative = n < 0;
    const cents = Math.round(Math.abs(n) * 100);
    const whole = Math.floor(cents / 100);
    const fraction = String(cents % 100).padStart(2, '0');
    const gap = symbol && /[A-Za-z0-9]$/.test(symbol) ? ' ' : '';
    return (negative ? '-' : '') + symbol + gap + groupDigits(whole) + '.' + fraction;
  }

  function formatSignedMoney(value, currencySymbol) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '\u2014';
    if (n > 0) return '+' + formatMoney(n, currencySymbol);
    if (n < 0) return '-' + formatMoney(Math.abs(n), currencySymbol);
    return formatMoney(0, currencySymbol);
  }

  function formatQuantity(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '\u2014';
    const rounded = Math.round(n * 1000000) / 1000000;
    const text = String(rounded);
    if (/e/i.test(text)) return text;
    const parts = text.split('.');
    const whole = groupDigits(parts[0]);
    return parts.length > 1 ? whole + '.' + parts[1] : whole;
  }

  function formatPercent(value, decimals) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 'n/a';
    const places = decimals === undefined ? 1 : decimals;
    return n.toFixed(places) + '%';
  }

  function roundTo(value, decimals) {
    const factor = Math.pow(10, decimals || 0);
    return Math.round(value * factor) / factor;
  }

  function formatReportDate(input) {
    if (typeof input === 'string') return input;
    const d = input instanceof Date ? input : (input === undefined || input === null ? new Date() : new Date(input));
    if (Number.isNaN(d.getTime())) return String(input);
    const dd = String(d.getDate()).padStart(2, '0');
    const mon = MONTHS[d.getMonth()];
    const yyyy = d.getFullYear();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return dd + ' ' + mon + ' ' + yyyy + ', ' + hh + ':' + mm;
  }

  /* ------------------------------------------------------------------ *
   * Number parsing (decimal-safe, half-up money rounding)
   * ------------------------------------------------------------------ */

  const CURRENCY_CODES = [
    'NGN', 'USD', 'EUR', 'GBP', 'GHS', 'KES', 'ZAR', 'XOF', 'XAF', 'CAD', 'AUD', 'JPY',
    'CNY', 'INR', 'AED', 'SAR', 'RWF', 'UGX', 'TZS', 'ZMW', 'BWP', 'NAD', 'MZN', 'AOA',
    'CDF', 'GMD', 'SLL', 'LRD', 'EGP', 'MAD', 'DZD', 'KWD', 'QAR', 'BHD', 'OMR', 'JOD',
    'LBP', 'PKR', 'BDT', 'LKR', 'NPR', 'PHP', 'IDR', 'IDR', 'MYR', 'SGD', 'HKD', 'NZD',
    'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'RON', 'BGN', 'TRY', 'RUB', 'UAH',
    'BRL', 'MXN', 'ARS', 'CLP', 'COP', 'PEN', 'FCFA', 'CFA', 'KSh', 'USh', 'TSh', 'GH',
    'ZK', 'RM', 'Rp', 'Rs', 'Fr', 'R', 'P'
  ].sort(function (a, b) { return b.length - a.length; });

  const CURRENCY_CODE_START_RE = new RegExp('^(?:' + CURRENCY_CODES.join('|') + ')\\s*', 'i');
  const CURRENCY_CODE_END_RE = new RegExp('\\s*(?:' + CURRENCY_CODES.join('|') + ')$', 'i');

  function invalidNumberError(label, raw) {
    const err = new Error(label + " '" + previewText(raw, 44) + "' is not a valid number.");
    err.code = 'INVALID_NUMBER';
    return err;
  }

  function stripCurrencyText(raw, currencySymbol) {
    let s = String(raw == null ? '' : raw).trim();
    const custom = currencySymbol ? String(currencySymbol).trim() : '';
    if (custom) {
      const customLower = custom.toLowerCase();
      for (let i = 0; i < 2; i++) {
        if (s.toLowerCase().startsWith(customLower)) s = s.slice(custom.length).trim();
        else if (s.toLowerCase().endsWith(customLower)) s = s.slice(0, -custom.length).trim();
      }
    }
    s = s.replace(/\p{Sc}/gu, ' ').trim();
    s = s.replace(CURRENCY_CODE_START_RE, '').trim();
    s = s.replace(CURRENCY_CODE_END_RE, '').trim();
    s = s.replace(/\p{Sc}/gu, ' ').trim();
    return s;
  }

  function validThousandsGroups(groups) {
    return /^(?:0|[1-9]\d{0,2})$/.test(groups[0]) &&
      groups.slice(1).every(function (g) { return /^\d{3}$/.test(g); });
  }

  function scoreRejoinedMoneyToken(token, currencySymbol) {
    let s = stripCurrencyText(token, currencySymbol).replace(/[\s\u00a0\u202f\u2009]/g, '');
    if (s.charAt(0) === '+' || s.charAt(0) === '-') s = s.slice(1);
    const hasDot = s.indexOf('.') !== -1;
    const hasComma = s.indexOf(',') !== -1;
    if (!hasDot && !hasComma) return 1;
    if (hasDot && hasComma) {
      return s.lastIndexOf('.') > s.lastIndexOf(',') ? 2 : 0;
    }
    if (hasComma) {
      const parts = s.split(',');
      if (parts.length > 2) return 2;
      const a = parts[0];
      const b = parts[1];
      if (b.length === 3 && a.length >= 1 && a.length <= 3 && a !== '0' && !/^0\d/.test(a)) return 2;
      return b.length <= 2 ? 0 : -2;
    }
    const dotParts = s.split('.');
    if (dotParts.length > 2) return 1;
    return dotParts[1].length <= 2 ? 1 : 0;
  }

  function canonicalizeNumberText(s) {
    const hasDot = s.indexOf('.') !== -1;
    const hasComma = s.indexOf(',') !== -1;

    if (hasDot && hasComma) {
      const lastDot = s.lastIndexOf('.');
      const lastComma = s.lastIndexOf(',');
      const decIsDot = lastDot > lastComma;
      const decSep = decIsDot ? '.' : ',';
      const thouSep = decIsDot ? ',' : '.';
      if (s.indexOf(decSep) !== s.lastIndexOf(decSep)) return null;
      const parts = s.split(decSep);
      const intPart = parts[0];
      const fracPart = parts[1];
      if (!intPart || !fracPart || !/^\d+$/.test(fracPart)) return null;
      let intDigits;
      if (intPart.indexOf(thouSep) !== -1) {
        const groups = intPart.split(thouSep);
        if (!validThousandsGroups(groups)) return null;
        intDigits = groups.join('');
      } else {
        if (!/^\d+$/.test(intPart)) return null;
        intDigits = intPart;
      }
      return intDigits + '.' + fracPart;
    }

    if (hasComma) {
      const parts = s.split(',');
      if (parts.length > 2) {
        if (!validThousandsGroups(parts)) return null;
        return parts.join('');
      }
      const a = parts[0];
      const b = parts[1];
      if (!a || !b || !/^\d+$/.test(a) || !/^\d+$/.test(b)) return null;
      // 9,500 and 12,345 are thousands; 0,125 and 9,5 are decimals.
      if (b.length === 3 && a.length >= 1 && a.length <= 3 && a !== '0' && !/^0\d/.test(a)) return a + b;
      return a + '.' + b;
    }

    if (hasDot) {
      const parts = s.split('.');
      if (parts.length > 2) {
        if (!validThousandsGroups(parts)) return null;
        return parts.join('');
      }
      const a = parts[0];
      const b = parts[1];
      if (!a || !b || !/^\d+$/.test(a) || !/^\d+$/.test(b)) return null;
      return a + '.' + b;
    }

    return /^\d+$/.test(s) ? s : null;
  }

  function parseDecimal(raw, options) {
    const opts = options || {};
    const label = opts.label || 'Value';
    let s;
    if (typeof raw === 'number') {
      if (!Number.isFinite(raw)) throw invalidNumberError(label, raw);
      s = String(raw);
    } else if (typeof raw === 'string') {
      s = raw.trim();
    } else {
      throw invalidNumberError(label, raw == null ? '' : String(raw));
    }
    if (!s) throw invalidNumberError(label, raw);
    if (opts.allowCurrency) s = stripCurrencyText(s, opts.currencySymbol);
    s = s.replace(/[\s\u00a0\u202f\u2009]/g, '').replace(/[\u2212\u2013\u2014]/g, '-');

    let negative = false;
    if (s.charAt(0) === '+' || s.charAt(0) === '-') {
      negative = s.charAt(0) === '-';
      s = s.slice(1);
    }
    if (!s || !/^[0-9.,]+$/.test(s)) throw invalidNumberError(label, raw);
    const canonical = canonicalizeNumberText(s);
    if (!canonical) throw invalidNumberError(label, raw);

    const pieces = canonical.split('.');
    const intPart = pieces[0];
    const fracPart = pieces.length > 1 ? pieces[1] : '';
    const digits = BigInt(intPart + fracPart);
    const scale = fracPart.length;
    const absValue = Number(canonical);
    if (!Number.isFinite(absValue)) {
      const err = new Error(label + " '" + previewText(raw, 44) + "' is too large.");
      err.code = 'NUMBER_TOO_LARGE';
      throw err;
    }
    const isNegative = negative && digits !== 0n;
    const value = isNegative ? -absValue : absValue;
    return {
      negative: isNegative,
      digits: digits,
      scale: scale,
      value: value,
      canonical: (isNegative ? '-' : '') + canonical
    };
  }

  function roundScaledToInt(digits, scale, targetScale) {
    if (targetScale >= scale) {
      return digits * (10n ** BigInt(targetScale - scale));
    }
    const factor = 10n ** BigInt(scale - targetScale);
    let quotient = digits / factor;
    const remainder = digits % factor;
    if (remainder * 2n >= factor) quotient += 1n;
    return quotient;
  }

  function formatDecimalParts(digits, scale) {
    if (scale <= 0) return digits.toString();
    const raw = digits.toString().padStart(scale + 1, '0');
    return raw.slice(0, raw.length - scale) + '.' + raw.slice(raw.length - scale);
  }

  function parseQuantity(raw) {
    const d = parseDecimal(raw, { label: 'Quantity' });
    if (d.negative) {
      throw new Error("Quantity '" + previewText(raw, 44) + "' cannot be negative.");
    }
    if (d.value > MAX_QUANTITY_VALUE) {
      throw new Error("Quantity '" + previewText(raw, 44) + "' is too large.");
    }
    let digits = d.digits;
    let scale = d.scale;
    while (scale > 0 && digits % 10n === 0n) {
      digits /= 10n;
      scale -= 1;
    }
    const canonical = formatDecimalParts(digits, scale);
    return {
      value: Number(canonical),
      canonical: canonical,
      digits: digits,
      scale: scale,
      key: digits.toString() + 'e-' + scale
    };
  }

  function decimalFromCanonical(canonical) {
    const pieces = String(canonical).split('.');
    const frac = pieces.length > 1 ? pieces[1] : '';
    return { digits: BigInt(pieces[0] + frac), scale: frac.length };
  }

  function parseMoneyToCents(raw, options) {
    const opts = options || {};
    const label = opts.label || 'Amount';
    const currencySymbol = opts.currencySymbol || DEFAULT_CURRENCY;
    const d = parseDecimal(raw, { label: label, allowCurrency: true, currencySymbol: currencySymbol });
    if (d.negative) {
      throw new Error(label + " '" + previewText(raw, 44) + "' cannot be negative.");
    }
    if (d.value > MAX_MONEY_VALUE) {
      throw new Error(label + " '" + previewText(raw, 44) + "' is too large.");
    }
    const cents = roundScaledToInt(d.digits, d.scale, 2);
    if (cents > MAX_SAFE_CENTS) {
      throw new Error(label + " '" + previewText(raw, 44) + "' is too large.");
    }
    return Number(cents);
  }

  function parseThreshold(value) {
    if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
      return { percent: DEFAULT_THRESHOLD_PERCENT, digits: BigInt(DEFAULT_THRESHOLD_PERCENT), scale: 0 };
    }
    try {
      const d = parseDecimal(value, { label: 'Rate threshold' });
      if (d.negative) return null;
      if (d.value > 1000000) return null;
      return { percent: d.value, digits: d.digits, scale: d.scale };
    } catch (err) {
      return null;
    }
  }

  /* ------------------------------------------------------------------ *
   * BOQ parser: CSV, TSV and pipe-separated lines
   * ------------------------------------------------------------------ */

  const HEADER_SYNONYMS = [
    ['item', 'items', 'description', 'desc', 'item description', 'description of item', 'description of works', 'particulars'],
    ['quantity', 'qty', 'qnty', 'quantities'],
    ['unit', 'units', 'uom', 'unit of measure', 'unit of measurement'],
    ['rate', 'unit rate', 'unitrate', 'rate per unit'],
    ['amount', 'amt', 'total', 'line total', 'line amount', 'amount total']
  ];

  const TOTAL_ROW_RE = /^(grand\s+total|sub[\s-]*total|total(?:\s+(?:carried(?:\s+(?:forward|to\s+summary))?|brought\s+forward|summary))?)\s*(?:\([^)]*\))?\s*[:.]?$/i;

  function normalizeHeaderCell(value) {
    return stripDiacritics(value)
      .toLowerCase()
      .replace(/\([^)]*\)/g, ' ')
      .replace(/[^a-z]+/g, ' ')
      .trim()
      .replace(/\s+/g, ' ');
  }

  function isHeaderRow(fields) {
    if (!Array.isArray(fields) || fields.length !== 5) return false;
    for (let i = 0; i < 5; i++) {
      const cell = normalizeHeaderCell(fields[i]);
      if (HEADER_SYNONYMS[i].indexOf(cell) === -1) return false;
    }
    return true;
  }

  function isTotalRowLabel(label) {
    return TOTAL_ROW_RE.test(String(label == null ? '' : label).trim().replace(/\s+/g, ' '));
  }

  function countUnquotedDelimiters(line, delimiter) {
    let inQuotes = false;
    let atFieldStart = true;
    let count = 0;
    for (let i = 0; i < line.length; i++) {
      const ch = line.charAt(i);
      if (inQuotes) {
        if (ch === '"') {
          if (line.charAt(i + 1) === '"') {
            i += 1;
          } else {
            inQuotes = false;
          }
        }
        continue;
      }
      if (ch === delimiter) {
        count += 1;
        atFieldStart = true;
      } else if (ch === '"' && atFieldStart) {
        inQuotes = true;
        atFieldStart = false;
      } else if (ch === ' ' || ch === '\t') {
        // Leading whitespace before a quote keeps the field at its start.
      } else {
        atFieldStart = false;
      }
    }
    return count;
  }

  function detectDelimiter(nonEmptyLines) {
    const candidates = [
      { delimiter: '\t', format: 'tsv' },
      { delimiter: '|', format: 'pipe' },
      { delimiter: ',', format: 'csv' }
    ];
    let best = null;

    for (let c = 0; c < candidates.length; c++) {
      const delimiter = candidates[c].delimiter;
      let total = 0;
      let validRows = 0;
      let penalty = 0;
      let parseErrors = 0;

      for (let i = 0; i < nonEmptyLines.length; i++) {
        const line = nonEmptyLines[i].trimmed;
        total += countUnquotedDelimiters(line, delimiter);
        let fields;
        try {
          fields = splitDelimitedLine(line, delimiter);
        } catch (err) {
          parseErrors += 1;
          penalty += 4;
          continue;
        }
        if (isHeaderRow(fields) || (fields.length > 0 && isTotalRowLabel(fields[0]))) {
          validRows += 1;
        } else if (fields.length === 5) {
          validRows += 1;
        } else {
          penalty += Math.abs(fields.length - 5) + 1;
        }
      }

      if (total === 0) continue;
      const candidate = {
        delimiter: delimiter,
        format: candidates[c].format,
        total: total,
        validRows: validRows,
        penalty: penalty,
        parseErrors: parseErrors
      };
      const better = !best ||
        candidate.validRows > best.validRows ||
        (candidate.validRows === best.validRows && candidate.penalty < best.penalty) ||
        (candidate.validRows === best.validRows && candidate.penalty === best.penalty && candidate.parseErrors < best.parseErrors) ||
        (candidate.validRows === best.validRows && candidate.penalty === best.penalty && candidate.parseErrors === best.parseErrors && candidate.total > best.total);
      if (better) best = candidate;
    }

    return best
      ? { delimiter: best.delimiter, format: best.format, total: best.total }
      : { delimiter: null, format: 'unknown', total: 0 };
  }

  function splitDelimitedLine(line, delimiter) {
    const fields = [];
    let field = '';
    let inQuotes = false;
    let quoteClosed = false;
    let fieldStarted = false;

    for (let i = 0; i < line.length; i++) {
      const ch = line.charAt(i);
      if (inQuotes) {
        if (ch === '"') {
          if (line.charAt(i + 1) === '"') {
            field += '"';
            i += 1;
          } else {
            inQuotes = false;
            quoteClosed = true;
          }
        } else {
          field += ch;
        }
        continue;
      }

      if (ch === delimiter) {
        fields.push(field.trim());
        field = '';
        quoteClosed = false;
        fieldStarted = false;
      } else if (ch === '"' && !quoteClosed && !fieldStarted && field.trim() === '') {
        inQuotes = true;
        field = '';
        fieldStarted = true;
      } else if (quoteClosed) {
        if (ch === ' ' || ch === '\t') {
          // Ignore whitespace between a closing quote and the next delimiter.
        } else {
          throw new Error('Unexpected character after a closing quote.');
        }
      } else {
        field += ch;
        if (ch !== ' ' && ch !== '\t') fieldStarted = true;
      }
    }

    if (inQuotes) throw new Error('Unterminated quoted field.');
    fields.push(field.trim());
    return fields;
  }

  function emptyMeta(currencySymbol) {
    return {
      currencySymbol: currencySymbol,
      inputFormat: 'unknown',
      formatLabel: FORMAT_LABELS.unknown,
      delimiter: null,
      totalLines: 0,
      nonEmptyLines: 0,
      blankLinesIgnored: 0,
      headerRowsSkipped: 0,
      subtotalRowCount: 0,
      grandTotalRowCount: 0,
      rejectedCount: 0,
      limits: {
        maxInputChars: MAX_INPUT_CHARS,
        maxInputLines: MAX_INPUT_LINES
      }
    };
  }

  function failedParse(error, meta, rejectedLines) {
    return {
      ok: false,
      error: error,
      lines: [],
      rejectedLines: rejectedLines || [],
      subtotalRows: [],
      grandTotalRows: [],
      grandTotal: null,
      meta: meta
    };
  }

  function parseBOQ(input, options) {
    const opts = options || {};
    const currencySymbol = normalizeCurrencySymbol(opts.currencySymbol);
    const meta = emptyMeta(currencySymbol);

    if (typeof input !== 'string') {
      return failedParse('Paste a BOQ as text. The input is empty.', meta);
    }
    if (input.length > MAX_INPUT_CHARS) {
      return failedParse(
        'Input is too long \u2014 ' + input.length.toLocaleString('en-US') +
          ' characters. The limit is ' + MAX_INPUT_CHARS.toLocaleString('en-US') + ' characters.',
        meta
      );
    }
    if (input.trim() === '') {
      return failedParse('Paste a BOQ to audit. The input is empty.', meta);
    }

    const normalized = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const rawLines = normalized.split('\n');
    if (rawLines.length > 1 && rawLines[rawLines.length - 1] === '') rawLines.pop();
    meta.totalLines = rawLines.length;
    if (rawLines.length > MAX_INPUT_LINES) {
      return failedParse(
        'Too many lines \u2014 ' + rawLines.length.toLocaleString('en-US') +
          ' lines. The limit is ' + MAX_INPUT_LINES.toLocaleString('en-US') + ' lines per audit.',
        meta
      );
    }

    const nonEmptyLines = [];
    let blankLines = 0;
    for (let i = 0; i < rawLines.length; i++) {
      const raw = rawLines[i];
      if (raw.trim() === '') {
        blankLines += 1;
      } else {
        nonEmptyLines.push({ lineNumber: i + 1, raw: raw, trimmed: raw.trim() });
      }
    }
    meta.nonEmptyLines = nonEmptyLines.length;
    meta.blankLinesIgnored = blankLines;

    const detected = detectDelimiter(nonEmptyLines);
    meta.inputFormat = detected.format;
    meta.formatLabel = FORMAT_LABELS[detected.format];
    meta.delimiter = detected.delimiter;

    const lines = [];
    const rejectedLines = [];
    const subtotalRows = [];
    const grandTotalRows = [];

    function reject(lineNumber, raw, reason) {
      rejectedLines.push({
        lineNumber: lineNumber,
        raw: raw.length > 500 ? raw.slice(0, 499) + '\u2026' : raw,
        reason: reason
      });
    }

    for (let n = 0; n < nonEmptyLines.length; n++) {
      const entry = nonEmptyLines[n];
      const lineNumber = entry.lineNumber;
      const raw = entry.raw;
      let fields;
      try {
        fields = splitDelimitedLine(entry.trimmed, detected.delimiter || ',');
      } catch (err) {
        reject(lineNumber, raw, err.message);
        continue;
      }

      if (isHeaderRow(fields)) {
        meta.headerRowsSkipped += 1;
        continue;
      }

      if (isTotalRowLabel(fields[0])) {
        const label = fields[0].trim().replace(/\s+/g, ' ');
        let token = '';
        if (fields.length === 5) {
          token = fields[4];
        } else {
          // Rejoin an unquoted amount containing the delimiter (for example GRAND TOTAL,,,,4,336,800).
          const rest = fields.slice(1);
          let first = -1;
          for (let k = 0; k < rest.length; k++) {
            if (rest[k] !== '') { first = k; break; }
          }
          if (first !== -1) {
            token = rest.slice(first).filter(function (part) { return part !== ''; }).join(detected.delimiter || ',');
          }
        }
        const isSubtotal = /^sub/i.test(label) || /carried|brought\s+forward/i.test(label);
        const kind = isSubtotal ? 'Subtotal' : 'Grand-total';
        if (!token) {
          reject(lineNumber, raw, kind + ' row is missing an amount.');
          continue;
        }
        let cents;
        try {
          cents = parseMoneyToCents(token, {
            currencySymbol: currencySymbol,
            label: kind + ' amount'
          });
        } catch (err) {
          reject(lineNumber, raw, err.message);
          continue;
        }
        const row = {
          lineNumber: lineNumber,
          label: label,
          amount: cents / 100,
          amountCents: cents
        };
        if (isSubtotal) subtotalRows.push(row);
        else grandTotalRows.push(row);
        continue;
      }

      let effectiveFields = fields;
      if (fields.length > 5 && detected.delimiter === ',') {
        // Tolerate unquoted thousands separators in the rate and amount columns of a CSV line,
        // for example: Cement 50kg bags,240,bags,N9,500.00,N2,052,000.00
        let quantityLooksValid = false;
        if (fields[0] && fields[1] && fields[2]) {
          try {
            parseQuantity(fields[1]);
            quantityLooksValid = true;
          } catch (err) {
            quantityLooksValid = false;
          }
        }
        if (quantityLooksValid) {
          let best = null;
          for (let splitAt = 3; splitAt <= fields.length - 2; splitAt++) {
            const rateToken = fields.slice(3, splitAt + 1).join(',');
            const amountToken = fields.slice(splitAt + 1).join(',');
            try {
              parseMoneyToCents(rateToken, { currencySymbol: currencySymbol, label: 'Rate' });
              parseMoneyToCents(amountToken, { currencySymbol: currencySymbol, label: 'Amount' });
              const score = scoreRejoinedMoneyToken(rateToken, currencySymbol) + scoreRejoinedMoneyToken(amountToken, currencySymbol);
              if (!best || score > best.score) {
                best = { score: score, fields: [fields[0], fields[1], fields[2], rateToken, amountToken] };
              }
            } catch (err) {
              // Try the next split point.
            }
          }
          if (best) effectiveFields = best.fields;
        }
      }

      if (effectiveFields.length !== 5) {
        let reason = 'Expected 5 columns (item, quantity, unit, rate, amount); found ' + fields.length + '.';
        if (detected.delimiter === null) {
          reason = 'No column delimiter found. Separate the 5 fields with commas, tabs or pipes.';
        } else if (fields.length > 5) {
          reason += ' Quote descriptions that contain the delimiter.';
        }
        reject(lineNumber, raw, reason);
        continue;
      }

      const item = effectiveFields[0];
      const quantityRaw = effectiveFields[1];
      const unit = effectiveFields[2];
      const rateRaw = effectiveFields[3];
      const amountRaw = effectiveFields[4];

      if (!item) { reject(lineNumber, raw, 'Item description is empty.'); continue; }
      if (!quantityRaw) { reject(lineNumber, raw, 'Quantity is empty.'); continue; }
      if (!unit) { reject(lineNumber, raw, 'Unit is empty.'); continue; }
      if (!rateRaw) { reject(lineNumber, raw, 'Rate is empty.'); continue; }
      if (!amountRaw) { reject(lineNumber, raw, 'Amount is empty.'); continue; }
      if (item.length > 500) { reject(lineNumber, raw, 'Item description is too long (maximum 500 characters).'); continue; }
      if (unit.length > 40) { reject(lineNumber, raw, 'Unit is too long (maximum 40 characters).'); continue; }

      let quantityInfo;
      let rateCents;
      let amountCents;
      try {
        quantityInfo = parseQuantity(quantityRaw);
        rateCents = parseMoneyToCents(rateRaw, { currencySymbol: currencySymbol, label: 'Rate' });
        amountCents = parseMoneyToCents(amountRaw, { currencySymbol: currencySymbol, label: 'Amount' });
      } catch (err) {
        reject(lineNumber, raw, err.message);
        continue;
      }

      let calculatedBig;
      try {
        calculatedBig = roundScaledToInt(quantityInfo.digits * BigInt(rateCents), quantityInfo.scale, 0);
      } catch (err) {
        reject(lineNumber, raw, 'Calculated amount could not be computed.');
        continue;
      }
      if (calculatedBig > MAX_SAFE_CENTS) {
        reject(lineNumber, raw, 'Calculated amount is too large to process.');
        continue;
      }
      const calculatedCents = Number(calculatedBig);
      const differenceCents = amountCents - calculatedCents;
      const arithmeticStatus = differenceCents === 0 ? 'ok' : (differenceCents < 0 ? 'understated' : 'overstated');

      lines.push({
        lineNumber: lineNumber,
        item: item,
        itemNormalized: normalizeItem(item),
        quantity: quantityInfo.value,
        quantityText: quantityInfo.canonical,
        quantityKey: quantityInfo.key,
        unit: unit,
        unitNormalized: normalizeUnit(unit),
        rate: rateCents / 100,
        rateCents: rateCents,
        statedAmount: amountCents / 100,
        statedAmountCents: amountCents,
        calculatedAmount: calculatedCents / 100,
        calculatedAmountCents: calculatedCents,
        correctedAmount: calculatedCents / 100,
        difference: differenceCents / 100,
        differenceCents: differenceCents,
        arithmeticStatus: arithmeticStatus,
        referenceKey: makeReferenceKey(item, unit),
        duplicateLinks: [],
        rateBenchmark: null
      });
    }

    meta.subtotalRowCount = subtotalRows.length;
    meta.grandTotalRowCount = grandTotalRows.length;
    meta.rejectedCount = rejectedLines.length;

    const grandTotal = grandTotalRows.length ? grandTotalRows[grandTotalRows.length - 1] : null;

    if (lines.length === 0) {
      let error;
      if (rejectedLines.length > 0) {
        error = 'No valid line items found. ' + rejectedLines.length + ' input ' +
          (rejectedLines.length === 1 ? 'line was' : 'lines were') + ' rejected \u2014 see the details below.';
      } else if (nonEmptyLines.length === 0) {
        error = 'Paste a BOQ to audit. The input is empty.';
      } else {
        error = 'No line items found. Paste at least one line item with item, quantity, unit, rate and amount.';
      }
      return {
        ok: false,
        error: error,
        lines: [],
        rejectedLines: rejectedLines,
        subtotalRows: subtotalRows,
        grandTotalRows: grandTotalRows,
        grandTotal: grandTotal,
        meta: meta
      };
    }

    return {
      ok: true,
      error: null,
      lines: lines,
      rejectedLines: rejectedLines,
      subtotalRows: subtotalRows,
      grandTotalRows: grandTotalRows,
      grandTotal: grandTotal,
      meta: meta
    };
  }

  /* ------------------------------------------------------------------ *
   * Duplicate detection
   * ------------------------------------------------------------------ */

  const DESCRIPTION_STOP_WORDS = new Set([
    'a', 'an', 'and', 'the', 'of', 'for', 'to', 'in', 'on', 'at', 'by', 'with', 'or', 'per',
    'supply', 'supplying', 'install', 'installing', 'installation', 'provide', 'providing',
    'fix', 'fixing', 'including', 'include', 'incl'
  ]);

  function meaningfulTokens(normalizedText) {
    const all = normalizedText.split(' ').filter(Boolean);
    const filtered = all.filter(function (token) { return !DESCRIPTION_STOP_WORDS.has(token); });
    return filtered.length ? filtered : all;
  }

  function bigramDice(a, b) {
    if (a === b) return 1;
    if (a.length < 2 || b.length < 2) return 0;
    const counts = new Map();
    for (let i = 0; i < a.length - 1; i++) {
      const gram = a.slice(i, i + 2);
      counts.set(gram, (counts.get(gram) || 0) + 1);
    }
    let shared = 0;
    for (let i = 0; i < b.length - 1; i++) {
      const gram = b.slice(i, i + 2);
      const available = counts.get(gram) || 0;
      if (available > 0) {
        shared += 1;
        counts.set(gram, available - 1);
      }
    }
    return (2 * shared) / ((a.length - 1) + (b.length - 1));
  }

  function descriptionsSimilarNormalized(na, nb) {
    if (na === nb) return true;
    if (!na || !nb) return false;

    const ta = meaningfulTokens(na);
    const tb = meaningfulTokens(nb);
    if (ta.length && tb.length) {
      const setA = new Set(ta);
      const setB = new Set(tb);
      let shared = 0;
      setA.forEach(function (token) { if (setB.has(token)) shared += 1; });
      const dice = (2 * shared) / (setA.size + setB.size);
      if (dice >= 0.65) return true;

      const smaller = setA.size <= setB.size ? setA : setB;
      const larger = setA.size <= setB.size ? setB : setA;
      let allContained = true;
      smaller.forEach(function (token) { if (!larger.has(token)) allContained = false; });
      if (allContained) return true;
    }

    const ca = na.replace(/ /g, '');
    const cb = nb.replace(/ /g, '');
    if (ca.length >= 5 && cb.length >= 5) {
      if (bigramDice(ca, cb) >= 0.76) return true;
    }
    return false;
  }

  function areDescriptionsSimilar(a, b) {
    return descriptionsSimilarNormalized(normalizeItem(a), normalizeItem(b));
  }

  function classifyDuplicate(a, b) {
    if (!descriptionsSimilarNormalized(a.itemNormalized, b.itemNormalized)) return null;
    const sameQuantity = a.quantityKey === b.quantityKey;
    const sameRate = a.rateCents === b.rateCents;
    const sameUnit = a.unitNormalized === b.unitNormalized;
    if (a.itemNormalized === b.itemNormalized && sameQuantity && sameUnit && sameRate) return 'exact';
    if (sameQuantity && sameRate) return 'possible';
    return 'requires-review';
  }

  function duplicateReason(confidence, lineA, lineB) {
    if (confidence === 'exact') {
      return 'Same item, quantity, unit and rate as line ' + lineA + '.';
    }
    if (confidence === 'possible') {
      return 'Similar description and the same quantity and rate as line ' + lineA + '.';
    }
    return 'Similar description to line ' + lineA + ', but the quantity and/or rate differ. Review whether this is a separate item or a duplicate.';
  }

  function findDuplicates(lines) {
    const findings = [];
    const consumed = new Set();
    const exactAnchors = new Set();

    function addFinding(a, b, confidence) {
      const id = 'dup-L' + a.lineNumber + '-L' + b.lineNumber;
      const finding = {
        id: id,
        type: 'duplicate',
        confidence: confidence,
        confidenceLabel: DUPLICATE_LABELS[confidence],
        lineA: a.lineNumber,
        lineB: b.lineNumber,
        itemA: a.item,
        itemB: b.item,
        quantityA: a.quantity,
        quantityB: b.quantity,
        unitA: a.unit,
        unitB: b.unit,
        rateA: a.rate,
        rateB: b.rate,
        statedAmountA: a.statedAmount,
        statedAmountB: b.statedAmount,
        correctedAmountA: a.calculatedAmount,
        correctedAmountB: b.calculatedAmount,
        amountAtRisk: b.calculatedAmount,
        amountAtRiskCents: b.calculatedAmountCents,
        confirmed: false,
        reason: duplicateReason(confidence, a.lineNumber, b.lineNumber)
      };
      findings.push(finding);

      a.duplicateLinks.push({ findingId: id, confidence: confidence, role: 'original', linkedLineNumber: b.lineNumber });
      b.duplicateLinks.push({ findingId: id, confidence: confidence, role: 'duplicate', linkedLineNumber: a.lineNumber });
      return finding;
    }

    // Exact duplicates are grouped first so a vaguer earlier line cannot hide an exact match.
    const exactGroups = new Map();
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const key = line.itemNormalized + '\u0001' + line.quantityKey + '\u0001' + line.unitNormalized + '\u0001' + line.rateCents;
      if (!exactGroups.has(key)) exactGroups.set(key, []);
      exactGroups.get(key).push(i);
    }
    exactGroups.forEach(function (indices) {
      if (indices.length < 2) return;
      const anchorIndex = indices[0];
      const anchor = lines[anchorIndex];
      exactAnchors.add(anchorIndex);
      for (let k = 1; k < indices.length; k++) {
        const duplicateIndex = indices[k];
        addFinding(anchor, lines[duplicateIndex], 'exact');
        consumed.add(duplicateIndex);
      }
    });

    // Then look for possible / requires-review duplicates among the remaining lines.
    for (let i = 0; i < lines.length; i++) {
      if (consumed.has(i)) continue;
      const a = lines[i];
      let anchorMatched = false;
      for (let j = i + 1; j < lines.length; j++) {
        if (consumed.has(j) || exactAnchors.has(j)) continue;
        const b = lines[j];
        const confidence = classifyDuplicate(a, b);
        if (!confidence) continue;
        addFinding(a, b, confidence);
        consumed.add(j);
        anchorMatched = true;
      }
      if (anchorMatched) consumed.add(i);
    }

    findings.sort(function (a, b) {
      return (a.lineA - b.lineA) || (a.lineB - b.lineB);
    });
    return findings;
  }

  /* ------------------------------------------------------------------ *
   * Contextual missing-items checklist
   * ------------------------------------------------------------------ */

  function hasTokenPattern(normalized, pattern) {
    return pattern.test(normalized);
  }

  const RX = {
    concrete: /(?:^| )(?:concrete|concreting|rc|r c|reinforced concrete|mass concrete|ready mix)(?= |$)/,
    slab: /(?:^| )(?:slabs?|oversite|raft|raft slab|blinding|screed)(?= |$)/,
    cement: /(?:^| )cement(?= |$)/,
    sand: /(?:^| )sand(?= |$)/,
    aggregate: /(?:^| )(?:granite|ballast|gravel|aggregates?|coarse aggregate|chippings|crushed stone|stone)(?= |$)/,
    brc: /(?:^| )(?:brc|brc mesh|brc fabric|welded mesh|steel mesh|mesh reinforcement|reinforcement mesh|fabric reinforcement)(?= |$)/,
    reinforcement: /(?:^| )(?:reinforcement|reinforcing|rebar|rebars|steel bars?|deformed bars?|high yield bars?|brc|brc mesh|brc fabric|welded mesh|steel mesh|mesh reinforcement|reinforcement mesh|fabric reinforcement|tensile fabric)(?= |$)/,
    formwork: /(?:^| )(?:formwork|form work|shuttering|falsework|formwork panels?)(?= |$)/,
    timber: /(?:^| )(?:timber|timbered|wood|wooden|plywood|planks?|boards?|softwood|hardwood)(?= |$)/,
    dpm: /(?:^| )(?:dpm|d p m|damp proof(?:ing)?(?: membrane)?|polythene|polyethylene|oversite membrane)(?= |$)/,
    bindingWire: /(?:^| )(?:binding wires?|bind wire|tie wires?|tying wires?|black annealed wire)(?= |$)/,
    nails: /(?:^| )(?:nails?|wire nails?|concrete nails?|formwork nails?|clout nails?)(?= |$)/,
    groundFloor: /(?:^| )(?:ground floor|ground slab|ground slabs|oversite|slab on grade|slabs on grade|g f slab|g f slabs|dpm|d p m|damp proof(?:ing)?(?: membrane)?|raft slab|raft foundation)(?= |$)/,
    upperOrSuspended: /(?:^| )(?:suspended|upper floor|first floor|second floor|roof slab|wall mesh|walls?)(?= |$)/
  };

  function sanitizeChecklistStatuses(input) {
    const map = {};
    if (input && typeof input === 'object' && !Array.isArray(input)) {
      Object.keys(input).forEach(function (key) {
        const value = input[key];
        if (CHECKLIST_STATUS_VALUES.indexOf(value) !== -1) {
          map[String(key).trim().toLowerCase()] = value;
        }
      });
    }
    return map;
  }

  function buildChecklist(lines, statusesInput) {
    const statuses = sanitizeChecklistStatuses(statusesInput);
    const checklist = [];

    function matches(pattern) {
      return lines.filter(function (line) { return hasTokenPattern(line.itemNormalized, pattern); });
    }

    function addItem(key, title, context, triggerLines) {
      const status = statuses[key] || 'unreviewed';
      checklist.push({
        id: 'check-' + key,
        key: key,
        title: title,
        wording: CHECKLIST_WORDING,
        context: context,
        triggerLine: triggerLines.length ? triggerLines[0].lineNumber : null,
        triggerItem: triggerLines.length ? triggerLines[0].item : null,
        triggerLines: triggerLines.map(function (line) { return line.lineNumber; }),
        status: status,
        statusLabel: CHECKLIST_STATUS_LABELS[status]
      });
    }

    const concreteLines = matches(RX.concrete);
    const slabLines = matches(RX.slab);
    const brcLines = matches(RX.brc);
    const cementLines = matches(RX.cement);
    const sandLines = matches(RX.sand);
    const aggregateLines = matches(RX.aggregate);
    const ingredientKinds = (cementLines.length ? 1 : 0) + (sandLines.length ? 1 : 0) + (aggregateLines.length ? 1 : 0);

    const concreteContext = concreteLines.length > 0 || slabLines.length > 0 || brcLines.length > 0 || ingredientKinds >= 3;
    const seenEvidence = new Set();
    const concreteEvidence = concreteLines.concat(slabLines, brcLines, cementLines, sandLines, aggregateLines)
      .filter(function (line) {
        if (seenEvidence.has(line.lineNumber)) return false;
        seenEvidence.add(line.lineNumber);
        return true;
      });

    if (concreteContext) {
      const lead = concreteEvidence[0];
      const leadPhrase = 'line ' + lead.lineNumber + ' ("' + lead.item + '")';

      const reinforcementLines = matches(RX.reinforcement);
      if (reinforcementLines.length === 0) {
        addItem(
          'reinforcement',
          'Reinforcement',
          'Concrete/slab context is indicated (for example, ' + leadPhrase + '), but no reinforcement item (rebar, BRC mesh or similar) appears in the BOQ.',
          concreteEvidence
        );
      }

      const formworkLines = matches(RX.formwork);
      if (formworkLines.length === 0) {
        addItem(
          'formwork',
          'Formwork',
          'Concrete/slab context is indicated (for example, ' + leadPhrase + '), but no formwork or shuttering item appears in the BOQ.',
          concreteEvidence
        );
      }

      if (brcLines.length === 0) {
        addItem(
          'brc-mesh',
          'BRC mesh',
          'Concrete/slab context is indicated (for example, ' + leadPhrase + '), but no BRC mesh (or similar welded mesh reinforcement) appears in the BOQ.',
          concreteEvidence
        );
      }
    }

    // DPM prompt: explicit ground-floor / slab-on-grade wording, or BRC mesh without an upper-floor/suspended qualifier.
    const explicitGroundFloorLines = matches(RX.groundFloor);
    const upperOrSuspendedLines = matches(RX.upperOrSuspended);
    let groundFloorTrigger = null;
    let groundFloorHeuristic = false;
    if (explicitGroundFloorLines.length > 0) {
      groundFloorTrigger = explicitGroundFloorLines[0];
    } else if (brcLines.length > 0 && upperOrSuspendedLines.length === 0) {
      groundFloorTrigger = brcLines[0];
      groundFloorHeuristic = true;
    }

    if (groundFloorTrigger) {
      const dpmLines = matches(RX.dpm);
      if (dpmLines.length === 0) {
        const triggerPhrase = 'line ' + groundFloorTrigger.lineNumber + ' ("' + groundFloorTrigger.item + '")';
        const context = groundFloorHeuristic
          ? 'Ground-floor slab context is indicated by ' + triggerPhrase + ': BRC mesh is commonly used in ground-floor slabs, but no damp-proof membrane (DPM) appears in the BOQ.'
          : 'Ground-floor slab context is indicated by ' + triggerPhrase + ', but no damp-proof membrane (DPM) appears in the BOQ.';
        addItem('dpm', 'Damp-proof membrane (DPM)', context, [groundFloorTrigger]);
      }
    }

    const reinforcementLines = matches(RX.reinforcement);
    if (reinforcementLines.length > 0) {
      const bindingWireLines = matches(RX.bindingWire);
      if (bindingWireLines.length === 0) {
        const lead = reinforcementLines[0];
        addItem(
          'binding-wire',
          'Binding wire',
          'Reinforcement is present (line ' + lead.lineNumber + ' ("' + lead.item + '")), but no binding wire appears in the BOQ.',
          reinforcementLines
        );
      }
    }

    const timberFormworkLines = lines.filter(function (line) {
      return hasTokenPattern(line.itemNormalized, RX.formwork) && hasTokenPattern(line.itemNormalized, RX.timber);
    });
    if (timberFormworkLines.length > 0) {
      const nailsLines = matches(RX.nails);
      if (nailsLines.length === 0) {
        const lead = timberFormworkLines[0];
        addItem(
          'nails',
          'Nails (for timber formwork)',
          'Timber formwork is present (line ' + lead.lineNumber + ' ("' + lead.item + '")), but no nails appear in the BOQ.',
          timberFormworkLines
        );
      }
    }

    return checklist;
  }

  /* ------------------------------------------------------------------ *
   * Reference-rate benchmarking (user-entered rates only)
   * ------------------------------------------------------------------ */

  function buildReferenceMaps(referenceRates) {
    const byKey = new Map();
    const byItem = new Map();

    function addEntry(item, unit, raw) {
      if (raw === undefined || raw === null) return;
      if (typeof raw === 'string' && raw.trim() === '') return;
      const itemNorm = normalizeItem(item);
      const unitNorm = normalizeUnit(unit);
      if (!itemNorm && !unitNorm) return;
      const entry = { raw: raw, itemNorm: itemNorm, unitNorm: unitNorm };
      if (unitNorm) byKey.set(itemNorm + '||' + unitNorm, entry);
      else if (itemNorm) byItem.set(itemNorm, entry);
    }

    if (Array.isArray(referenceRates)) {
      referenceRates.forEach(function (row) {
        if (row && typeof row === 'object') addEntry(row.item, row.unit, row.rate);
      });
    } else if (referenceRates && typeof referenceRates === 'object') {
      Object.keys(referenceRates).forEach(function (key) {
        const raw = referenceRates[key];
        const splitAt = key.indexOf('||');
        if (splitAt !== -1) addEntry(key.slice(0, splitAt), key.slice(splitAt + 2), raw);
        else addEntry(key, '', raw);
      });
    }

    return { byKey: byKey, byItem: byItem };
  }

  function lookupReference(line, maps) {
    const key = line.itemNormalized + '||' + line.unitNormalized;
    if (maps.byKey.has(key)) return maps.byKey.get(key);
    if (maps.byItem.has(line.itemNormalized)) return maps.byItem.get(line.itemNormalized);
    return null;
  }

  function benchmarkLine(line, refEntry, threshold, currencySymbol) {
    const base = {
      status: 'not-benchmarked',
      statusLabel: 'Not benchmarked',
      thresholdPercent: threshold.percent,
      referenceRate: null,
      referenceRateCents: null,
      percentDifference: null,
      absPercentDifference: null,
      direction: null,
      referenceAmount: null,
      referenceAmountCents: null,
      amountAtRisk: null,
      amountAtRiskCents: null,
      message: null
    };

    if (!refEntry) return base;

    let refCents;
    try {
      refCents = parseMoneyToCents(refEntry.raw, {
        currencySymbol: currencySymbol,
        label: 'Reference rate'
      });
    } catch (err) {
      return Object.assign({}, base, {
        status: 'invalid-reference',
        statusLabel: 'Invalid reference',
        message: err.message
      });
    }

    const rateCents = line.rateCents;
    const rateDiffCents = rateCents - refCents;
    const absRateDiffCents = Math.abs(rateDiffCents);
    const qty = decimalFromCanonical(line.quantityText);
    const referenceAmountBig = roundScaledToInt(qty.digits * BigInt(refCents), qty.scale, 0);
    const amountAtRiskBig = roundScaledToInt(qty.digits * BigInt(absRateDiffCents), qty.scale, 0);
    if (referenceAmountBig > MAX_SAFE_CENTS || amountAtRiskBig > MAX_SAFE_CENTS) {
      return Object.assign({}, base, {
        status: 'invalid-reference',
        statusLabel: 'Invalid reference',
        message: 'Reference amount is too large to process.'
      });
    }

    let percentDifference = null;
    let isOutlier = false;
    if (refCents === 0) {
      if (rateCents === 0) {
        percentDifference = 0;
        isOutlier = false;
      } else {
        percentDifference = null;
        isOutlier = true;
      }
    } else {
      percentDifference = roundTo((rateDiffCents / refCents) * 100, 4);
      const left = BigInt(absRateDiffCents) * 100n * (10n ** BigInt(threshold.scale));
      const right = threshold.digits * BigInt(refCents);
      isOutlier = left > right;
    }

    const direction = rateDiffCents > 0 ? 'above' : (rateDiffCents < 0 ? 'below' : 'equal');
    const referenceAmountCents = Number(referenceAmountBig);
    const amountAtRiskCents = Number(amountAtRiskBig);

    return {
      status: isOutlier ? 'outlier' : 'within',
      statusLabel: isOutlier ? 'Outlier' : 'Within threshold',
      thresholdPercent: threshold.percent,
      referenceRate: refCents / 100,
      referenceRateCents: refCents,
      percentDifference: percentDifference,
      absPercentDifference: percentDifference === null ? null : Math.abs(percentDifference),
      direction: direction,
      referenceAmount: referenceAmountCents / 100,
      referenceAmountCents: referenceAmountCents,
      amountAtRisk: amountAtRiskCents / 100,
      amountAtRiskCents: amountAtRiskCents,
      message: null
    };
  }

  /* ------------------------------------------------------------------ *
   * Main audit
   * ------------------------------------------------------------------ */

  function auditBOQ(input, options) {
    const opts = options || {};
    const currencySymbol = normalizeCurrencySymbol(opts.currencySymbol);
    const threshold = parseThreshold(opts.thresholdPercent);

    if (!threshold) {
      return {
        ok: false,
        error: 'Rate threshold must be a number of 0 or more.',
        lines: [],
        rejectedLines: [],
        meta: emptyMeta(currencySymbol)
      };
    }

    const parsed = parseBOQ(input, { currencySymbol: currencySymbol });
    if (!parsed.ok) {
      return {
        ok: false,
        error: parsed.error,
        lines: [],
        rejectedLines: parsed.rejectedLines,
        meta: parsed.meta
      };
    }

    const boqName = String(opts.boqName == null ? '' : opts.boqName).trim().slice(0, 120) || 'Untitled BOQ';
    const lines = parsed.lines;
    const rejectedLines = parsed.rejectedLines;
    const symbol = currencySymbol;
    const fmt = function (value) { return formatMoney(value, symbol); };

    // 1. Line arithmetic findings.
    const arithmeticFindings = lines
      .filter(function (line) { return line.arithmeticStatus !== 'ok'; })
      .map(function (line) {
        return {
          id: 'arith-L' + line.lineNumber,
          type: 'arithmetic',
          lineNumber: line.lineNumber,
          item: line.item,
          quantity: line.quantity,
          quantityText: line.quantityText,
          unit: line.unit,
          rate: line.rate,
          statedAmount: line.statedAmount,
          calculatedAmount: line.calculatedAmount,
          difference: line.difference,
          differenceCents: line.differenceCents,
          absDifference: Math.abs(line.difference),
          absDifferenceCents: Math.abs(line.differenceCents),
          direction: line.arithmeticStatus,
          label: line.arithmeticStatus === 'understated' ? 'Understated' : 'Overstated',
          amountAtRisk: Math.abs(line.difference),
          amountAtRiskCents: Math.abs(line.differenceCents)
        };
      });

    // 3. Duplicate findings (never auto-removed).
    const duplicateFindings = findDuplicates(lines);
    const confirmedInput = opts.confirmedDuplicates instanceof Set
      ? Array.from(opts.confirmedDuplicates)
      : (Array.isArray(opts.confirmedDuplicates) ? opts.confirmedDuplicates : []);
    const confirmedSet = new Set(confirmedInput.map(String));
    duplicateFindings.forEach(function (finding) {
      finding.confirmed = confirmedSet.has(finding.id);
    });

    // 2. Reconciliation figures.
    let sumStatedCents = 0;
    let correctedCents = 0;
    lines.forEach(function (line) {
      sumStatedCents += line.statedAmountCents;
      correctedCents += line.calculatedAmountCents;
    });

    const gtRow = parsed.grandTotal;
    const statedGrandTotalCents = gtRow ? gtRow.amountCents : null;
    const grandTotalVarianceCents = statedGrandTotalCents === null ? null : statedGrandTotalCents - sumStatedCents;
    const discrepancyExists = grandTotalVarianceCents !== null && grandTotalVarianceCents !== 0;
    const arithmeticAdjustmentCents = correctedCents - sumStatedCents;

    const confirmedFindings = duplicateFindings.filter(function (finding) { return finding.confirmed; });
    const confirmedExclusionCents = confirmedFindings.reduce(function (sum, finding) {
      return sum + finding.amountAtRiskCents;
    }, 0);
    const provisionalCents = confirmedFindings.length > 0 ? correctedCents - confirmedExclusionCents : null;

    const adjustments = [];
    arithmeticFindings.forEach(function (finding) {
      const understated = finding.differenceCents < 0;
      adjustments.push({
        type: 'arithmetic',
        lineNumber: finding.lineNumber,
        text: 'Line ' + finding.lineNumber + ' \u2014 ' + finding.item + ': stated amount ' + fmt(finding.statedAmount) +
          ' \u2192 corrected to ' + fmt(finding.calculatedAmount) + ' (' +
          (understated ? 'add ' : 'subtract ') + fmt(finding.absDifference) + '; the stated amount was ' +
          (understated ? 'understated' : 'overstated') + ').'
      });
    });
    if (arithmeticFindings.length > 0) {
      adjustments.push({
        type: 'arithmetic-net',
        lineNumber: null,
        text: 'Net arithmetic adjustment: ' + formatSignedMoney(arithmeticAdjustmentCents / 100, symbol) +
          ' (from sum of stated line amounts ' + fmt(sumStatedCents / 100) + ' to corrected total ' + fmt(correctedCents / 100) + ').'
      });
    }
    confirmedFindings.forEach(function (finding) {
      adjustments.push({
        type: 'confirmed-duplicate',
        lineNumber: finding.lineB,
        findingId: finding.id,
        text: 'Confirmed accidental duplicate \u2014 line ' + finding.lineB + ' (' + finding.itemB + ', duplicate of line ' +
          finding.lineA + '): exclude ' + fmt(finding.amountAtRisk) + ' from the corrected total.'
      });
    });

    let grandTotalExplanation;
    if (!gtRow) {
      grandTotalExplanation = 'No grand-total row was found, so the stated grand total is not provided and cannot be compared with the line amounts.';
    } else if (grandTotalVarianceCents === 0) {
      grandTotalExplanation = 'Stated grand total ' + fmt(statedGrandTotalCents / 100) +
        ' agrees with the sum of stated line amounts ' + fmt(sumStatedCents / 100) + '.';
    } else {
      const lower = grandTotalVarianceCents < 0;
      grandTotalExplanation = 'Stated grand total ' + fmt(statedGrandTotalCents / 100) + ' is ' +
        fmt(Math.abs(grandTotalVarianceCents) / 100) + ' ' + (lower ? 'lower' : 'higher') +
        ' than the sum of stated line amounts ' + fmt(sumStatedCents / 100) + '.';
    }

    const reconciliationNotes = [grandTotalExplanation];
    if (parsed.grandTotalRows.length > 1) {
      reconciliationNotes.push('Multiple grand-total rows were found; line ' + gtRow.lineNumber + ' (' + fmt(gtRow.amount) +
        ') was used as the stated grand total.');
    }
    if (parsed.subtotalRows.length > 0) {
      reconciliationNotes.push(parsed.subtotalRows.length + ' subtotal ' + (parsed.subtotalRows.length === 1 ? 'row was' : 'rows were') +
        ' ignored for line checks; only the grand-total row is used as the stated grand total.');
    }
    if (arithmeticFindings.length === 0) {
      reconciliationNotes.push('No arithmetic adjustments were required.');
    }
    duplicateFindings.forEach(function (finding) {
      if (!finding.confirmed) {
        reconciliationNotes.push('Line ' + finding.lineB + ' (' + finding.itemB + ', duplicate of line ' + finding.lineA +
          ') is not excluded from the corrected total because it has not been confirmed as accidental.');
      }
    });
    if (provisionalCents !== null) {
      reconciliationNotes.push('Provisional corrected total: ' + fmt(correctedCents / 100) + ' \u2212 ' +
        fmt(confirmedExclusionCents / 100) + ' for ' + confirmedFindings.length + ' confirmed accidental ' +
        (confirmedFindings.length === 1 ? 'duplicate' : 'duplicates') + ' = ' + fmt(provisionalCents / 100) + '.');
    }

    const reconciliation = {
      statedGrandTotal: statedGrandTotalCents === null ? null : statedGrandTotalCents / 100,
      statedGrandTotalCents: statedGrandTotalCents,
      statedGrandTotalLine: gtRow ? gtRow.lineNumber : null,
      hasStatedGrandTotal: statedGrandTotalCents !== null,
      sumStatedLineAmounts: sumStatedCents / 100,
      sumStatedLineAmountsCents: sumStatedCents,
      correctedTotal: correctedCents / 100,
      correctedTotalCents: correctedCents,
      arithmeticAdjustment: arithmeticAdjustmentCents / 100,
      arithmeticAdjustmentCents: arithmeticAdjustmentCents,
      grandTotalVariance: grandTotalVarianceCents === null ? null : grandTotalVarianceCents / 100,
      grandTotalVarianceCents: grandTotalVarianceCents,
      grandTotalDiscrepancy: discrepancyExists,
      provisionalCorrectedTotal: provisionalCents === null ? null : provisionalCents / 100,
      provisionalCorrectedTotalCents: provisionalCents,
      confirmedDuplicateCount: confirmedFindings.length,
      confirmedDuplicateIds: confirmedFindings.map(function (finding) { return finding.id; }),
      confirmedDuplicateExclusion: confirmedExclusionCents / 100,
      confirmedDuplicateExclusionCents: confirmedExclusionCents,
      grandTotalExplanation: grandTotalExplanation,
      adjustments: adjustments,
      notes: reconciliationNotes
    };

    let totalFinding = null;
    if (discrepancyExists) {
      totalFinding = {
        id: 'total-L' + gtRow.lineNumber,
        type: 'total',
        lineNumber: gtRow.lineNumber,
        label: grandTotalVarianceCents < 0 ? 'Stated total below line sum' : 'Stated total above line sum',
        direction: grandTotalVarianceCents < 0 ? 'understated' : 'overstated',
        statedGrandTotal: statedGrandTotalCents / 100,
        sumStatedLineAmounts: sumStatedCents / 100,
        difference: grandTotalVarianceCents / 100,
        absDifference: Math.abs(grandTotalVarianceCents) / 100,
        amountAtRisk: Math.abs(grandTotalVarianceCents) / 100,
        amountAtRiskCents: Math.abs(grandTotalVarianceCents)
      };
    }

    // 5. Rate outliers against user-entered reference rates only.
    const referenceMaps = buildReferenceMaps(opts.referenceRates);
    const rateFindings = [];
    const invalidReferences = [];
    let withinCount = 0;
    let notBenchmarkedCount = 0;

    lines.forEach(function (line) {
      const refEntry = lookupReference(line, referenceMaps);
      const benchmark = benchmarkLine(line, refEntry, threshold, symbol);
      line.rateBenchmark = benchmark;

      if (benchmark.status === 'outlier') {
        rateFindings.push({
          id: 'rate-L' + line.lineNumber,
          type: 'rate',
          lineNumber: line.lineNumber,
          item: line.item,
          quantity: line.quantity,
          quantityText: line.quantityText,
          unit: line.unit,
          rate: line.rate,
          referenceRate: benchmark.referenceRate,
          percentDifference: benchmark.percentDifference,
          absPercentDifference: benchmark.absPercentDifference,
          thresholdPercent: benchmark.thresholdPercent,
          direction: benchmark.direction,
          label: benchmark.direction === 'above' ? 'Above your reference' : (benchmark.direction === 'below' ? 'Below your reference' : 'Matches your reference'),
          boqAmount: line.calculatedAmount,
          referenceAmount: benchmark.referenceAmount,
          amountAtRisk: benchmark.amountAtRisk,
          amountAtRiskCents: benchmark.amountAtRiskCents,
          message: benchmark.message
        });
      } else if (benchmark.status === 'within') {
        withinCount += 1;
      } else if (benchmark.status === 'not-benchmarked') {
        notBenchmarkedCount += 1;
      } else if (benchmark.status === 'invalid-reference') {
        invalidReferences.push({
          lineNumber: line.lineNumber,
          item: line.item,
          unit: line.unit,
          referenceKey: line.referenceKey,
          rawReference: refEntry ? String(refEntry.raw) : '',
          reason: benchmark.message
        });
      }
    });

    const rateAnalysis = {
      thresholdPercent: threshold.percent,
      benchmarkedCount: withinCount + rateFindings.length,
      withinCount: withinCount,
      outlierCount: rateFindings.length,
      notBenchmarkedCount: notBenchmarkedCount,
      invalidReferenceCount: invalidReferences.length,
      outliers: rateFindings,
      invalidReferences: invalidReferences
    };

    // 4. Contextual missing-items checklist (no quantities, rates or amounts added).
    const checklist = buildChecklist(lines, opts.checklistStatuses);

    // Dashboard and overall status.
    const exactCount = duplicateFindings.filter(function (f) { return f.confidence === 'exact'; }).length;
    const possibleCount = duplicateFindings.filter(function (f) { return f.confidence === 'possible'; }).length;
    const reviewCount = duplicateFindings.filter(function (f) { return f.confidence === 'requires-review'; }).length;
    const arithmeticAtRiskCents = arithmeticFindings.reduce(function (sum, f) { return sum + f.amountAtRiskCents; }, 0);
    const duplicateAtRiskCents = duplicateFindings.reduce(function (sum, f) { return sum + f.amountAtRiskCents; }, 0);
    const totalAtRiskCents = totalFinding ? totalFinding.amountAtRiskCents : 0;
    const rateAtRiskCents = rateFindings.reduce(function (sum, f) { return sum + f.amountAtRiskCents; }, 0);

    const reviewParts = [];
    if (arithmeticFindings.length) reviewParts.push(arithmeticFindings.length + ' arithmetic ' + (arithmeticFindings.length === 1 ? 'error' : 'errors'));
    if (duplicateFindings.length) reviewParts.push(duplicateFindings.length + ' ' + (duplicateFindings.length === 1 ? 'duplicate' : 'duplicates'));
    if (discrepancyExists) reviewParts.push('1 grand-total discrepancy');
    if (checklist.length) reviewParts.push(checklist.length + ' checklist ' + (checklist.length === 1 ? 'prompt' : 'prompts'));
    if (rateFindings.length) reviewParts.push(rateFindings.length + ' rate ' + (rateFindings.length === 1 ? 'outlier' : 'outliers'));
    if (invalidReferences.length) reviewParts.push(invalidReferences.length + ' invalid reference rate ' + (invalidReferences.length === 1 ? 'entry' : 'entries'));
    if (rejectedLines.length) reviewParts.push(rejectedLines.length + ' rejected input ' + (rejectedLines.length === 1 ? 'line' : 'lines'));

    const issueCount = arithmeticFindings.length + duplicateFindings.length + (discrepancyExists ? 1 : 0) +
      checklist.length + rateFindings.length + invalidReferences.length + rejectedLines.length;

    let overallStatus;
    if (issueCount === 0) {
      overallStatus = {
        code: 'clear',
        label: 'No issues detected',
        detail: 'The automated checks found nothing to flag in the valid lines. This is not a certification \u2014 verify the BOQ against drawings and specifications.'
      };
    } else if (rejectedLines.length > 0) {
      overallStatus = {
        code: 'incomplete',
        label: 'Review required \u2014 incomplete input',
        detail: 'Review needed: ' + reviewParts.join(', ') + '. Rejected lines were not included in the checks.'
      };
    } else {
      overallStatus = {
        code: 'review',
        label: 'Review required',
        detail: 'Review needed: ' + reviewParts.join(', ') + '.'
      };
    }

    const dashboard = {
      lineItemsAnalysed: lines.length,
      arithmeticErrors: arithmeticFindings.length,
      duplicates: {
        total: duplicateFindings.length,
        exact: exactCount,
        possible: possibleCount,
        requiresReview: reviewCount
      },
      grandTotalDiscrepancy: {
        exists: discrepancyExists,
        count: discrepancyExists ? 1 : 0,
        amountAtRisk: totalFinding ? totalFinding.amountAtRisk : 0,
        statedGrandTotalProvided: statedGrandTotalCents !== null
      },
      checklistWarnings: checklist.length,
      checklistReviewed: checklist.filter(function (item) { return item.status !== 'unreviewed'; }).length,
      rateOutliers: rateFindings.length,
      rateBenchmarked: rateAnalysis.benchmarkedCount,
      rateNotBenchmarked: notBenchmarkedCount,
      rateInvalidReferences: invalidReferences.length,
      rejectedLines: rejectedLines.length,
      overallStatus: overallStatus,
      amountAtRisk: {
        arithmetic: arithmeticAtRiskCents / 100,
        duplicate: duplicateAtRiskCents / 100,
        total: totalAtRiskCents / 100,
        rate: rateAtRiskCents / 100,
        note: 'Amounts at risk are shown by category only. Categories can overlap and are never added together.'
      }
    };

    return {
      ok: true,
      error: null,
      meta: Object.assign({}, parsed.meta, {
        boqName: boqName,
        thresholdPercent: threshold.percent,
        engineVersion: VERSION
      }),
      lines: lines,
      rejectedLines: rejectedLines,
      subtotalRows: parsed.subtotalRows,
      grandTotalRows: parsed.grandTotalRows,
      grandTotal: parsed.grandTotal,
      arithmeticFindings: arithmeticFindings,
      duplicateFindings: duplicateFindings,
      totalFinding: totalFinding,
      reconciliation: reconciliation,
      checklist: checklist,
      rateAnalysis: rateAnalysis,
      dashboard: dashboard
    };
  }

  /* ------------------------------------------------------------------ *
   * Plain-text report
   * ------------------------------------------------------------------ */

  const ASSUMPTIONS = [
    'Checks are deterministic and rules-based. No AI or LLM is used at audit time.',
    'Nexus, a coding assistant, helped build BOQGuard; the audit rules themselves are ordinary deterministic code.',
    'Line arithmetic compares quantity \u00d7 rate, rounded half-up to 2 decimal places, with the stated amount rounded half-up to 2 decimal places.',
    'Line numbers refer to physical lines in the pasted input. Header, blank, subtotal and grand-total rows are not line items.',
    'Duplicates are prompts for review and are never removed automatically. Only duplicates explicitly confirmed as accidental are excluded from the provisional corrected total.',
    'Amounts at risk are labelled by category (arithmetic, duplicate, grand total, rate) and can overlap. They are never added into a single loss figure.',
    'The missing-items checklist is contextual only and adds no quantity, rate or amount. It is a prompt to check drawings and specifications, not proof that an item is required.',
    'Rate comparisons use only reference rates entered by the user. BOQGuard supplies no market rates and never changes a BOQ rate.',
    'This report is an automated check of the pasted data. It is not a professional certification, valuation or bill of quantities, and it does not replace review by a qualified quantity surveyor or engineer.',
    'No PDF parsing is provided; the audit works only on the pasted text. Sample data is illustrative only.'
  ];

  function buildPlainTextReport(audit, options) {
    const opts = options || {};
    if (!audit || !audit.ok) {
      return 'BOQGUARD AUDIT REPORT\n=====================\n\nNo audit result is available' +
        (audit && audit.error ? ': ' + audit.error : '.') + '\n';
    }

    const symbol = audit.meta.currencySymbol;
    const fmt = function (value) { return formatMoney(value, symbol); };
    const reportDate = formatReportDate(opts.reportDate);
    const d = audit.dashboard;
    const rec = audit.reconciliation;
    const out = [];
    const hr = '----------------------------------------------------------------------';

    out.push('BOQGUARD AUDIT REPORT');
    out.push('=====================');
    out.push('BOQ name: ' + audit.meta.boqName);
    out.push('Audit date: ' + reportDate);
    out.push('Currency: ' + symbol);
    out.push('Input format: ' + audit.meta.formatLabel);
    out.push('Line items analysed: ' + d.lineItemsAnalysed);
    out.push('Rejected input lines: ' + d.rejectedLines);
    out.push('');

    out.push('OVERALL STATUS: ' + d.overallStatus.label.toUpperCase());
    out.push(d.overallStatus.detail);
    out.push('');

    out.push('SUMMARY');
    out.push('-------');
    out.push('Line items analysed: ' + d.lineItemsAnalysed);
    out.push('Arithmetic errors: ' + d.arithmeticErrors);
    out.push('Duplicates: ' + d.duplicates.total + ' (exact: ' + d.duplicates.exact + ', possible: ' + d.duplicates.possible + ', requires review: ' + d.duplicates.requiresReview + ')');
    out.push('Grand-total discrepancy: ' + d.grandTotalDiscrepancy.count +
      (d.grandTotalDiscrepancy.exists ? ' (' + fmt(d.grandTotalDiscrepancy.amountAtRisk) + ')' : ''));
    out.push('Checklist warnings: ' + d.checklistWarnings + ' (' + d.checklistReviewed + ' marked as reviewed / required / not applicable)');
    out.push('Rate outliers: ' + d.rateOutliers + ' (benchmarked: ' + d.rateBenchmarked + ', not benchmarked: ' + d.rateNotBenchmarked +
      (d.rateInvalidReferences ? ', invalid reference entries: ' + d.rateInvalidReferences : '') + ')');
    out.push('Rejected lines: ' + d.rejectedLines);
    out.push('');

    out.push('AMOUNTS AT RISK BY CATEGORY');
    out.push('----------------------------');
    out.push('Shown separately by category. Categories can overlap and are never added together.');
    out.push('Arithmetic: ' + fmt(d.amountAtRisk.arithmetic));
    out.push('Duplicate (if every duplicate finding is accidental): ' + fmt(d.amountAtRisk.duplicate));
    out.push('Grand total: ' + fmt(d.amountAtRisk.total));
    out.push('Rate (against your reference rates): ' + fmt(d.amountAtRisk.rate));
    out.push('');

    out.push('FINDINGS');
    out.push('--------');
    out.push('1. LINE ARITHMETIC (' + audit.arithmeticFindings.length + ')');
    if (audit.arithmeticFindings.length === 0) {
      out.push('No line arithmetic errors found.');
    } else {
      audit.arithmeticFindings.forEach(function (f) {
        out.push('- Line ' + f.lineNumber + ' | ' + f.item + ' | ' + formatQuantity(f.quantity) + ' ' + f.unit + ' \u00d7 ' + fmt(f.rate) +
          ' = ' + fmt(f.calculatedAmount) + ' | stated ' + fmt(f.statedAmount) + ' | difference (stated - calculated) ' +
          formatSignedMoney(f.difference, symbol) + ' (' + f.label.toLowerCase() + ') | Amount at risk (arithmetic): ' + fmt(f.amountAtRisk));
      });
    }
    out.push('');

    out.push('2. DUPLICATES (' + audit.duplicateFindings.length + ')');
    if (audit.duplicateFindings.length === 0) {
      out.push('No duplicate indicators found.');
    } else {
      audit.duplicateFindings.forEach(function (f) {
        out.push('- ' + f.confidenceLabel + ' | line ' + f.lineA + ' (' + f.itemA + ', ' + formatQuantity(f.quantityA) + ' ' + f.unitA + ' @ ' + fmt(f.rateA) + ', stated ' + fmt(f.statedAmountA) + ')' +
          ' and line ' + f.lineB + ' (' + f.itemB + ', ' + formatQuantity(f.quantityB) + ' ' + f.unitB + ' @ ' + fmt(f.rateB) + ', stated ' + fmt(f.statedAmountB) + ')');
        out.push('  ' + f.reason);
        out.push('  Confirmation: ' + (f.confirmed
          ? 'Confirmed accidental duplicate \u2014 excluded from the provisional corrected total only.'
          : 'Not confirmed as accidental \u2014 not excluded from totals.'));
        out.push('  Amount at risk (duplicate, if accidental): ' + fmt(f.amountAtRisk) + ' [corrected value of line ' + f.lineB + ']');
      });
    }
    out.push('');

    out.push('3. GRAND-TOTAL DISCREPANCY (' + d.grandTotalDiscrepancy.count + ')');
    if (audit.totalFinding) {
      out.push('- Input line ' + audit.totalFinding.lineNumber + ' | stated grand total ' + fmt(audit.totalFinding.statedGrandTotal) +
        ' vs sum of stated line amounts ' + fmt(audit.totalFinding.sumStatedLineAmounts) + ' | difference ' +
        formatSignedMoney(audit.totalFinding.difference, symbol) + ' (' + audit.totalFinding.label.toLowerCase() + ') | Amount at risk (total): ' + fmt(audit.totalFinding.amountAtRisk));
    } else if (!rec.hasStatedGrandTotal) {
      out.push('Not assessed: no grand-total row was provided.');
    } else {
      out.push('Stated grand total agrees with the sum of stated line amounts.');
    }
    out.push('');

    out.push('4. MISSING-ITEMS CHECKLIST (' + audit.checklist.length + ')');
    out.push('Wording for every prompt: "' + CHECKLIST_WORDING + '"');
    out.push('Contextual prompts only. No quantity, rate or amount is added.');
    if (audit.checklist.length === 0) {
      out.push('No contextual checklist prompts were triggered.');
    } else {
      audit.checklist.forEach(function (item) {
        out.push('- ' + item.title + ' | Review status: ' + item.statusLabel);
        out.push('  ' + item.context);
      });
    }
    out.push('');

    out.push('5. RATE OUTLIERS AGAINST YOUR REFERENCE RATES (' + audit.rateAnalysis.outlierCount + ')');
    out.push('Threshold: rates more than ' + formatPercent(audit.rateAnalysis.thresholdPercent, 2).replace(/\.?0+%$/, '%') + ' away from your reference rate are outliers.');
    if (audit.rateAnalysis.outlierCount === 0) {
      out.push('No rate outliers against the reference rates entered. BOQ rates are never changed.');
    } else {
      audit.rateAnalysis.outliers.forEach(function (f) {
        out.push('- Line ' + f.lineNumber + ' | ' + f.item + ' | BOQ rate ' + fmt(f.rate) + ' vs your reference ' + fmt(f.referenceRate) +
          ' | ' + f.label + (f.percentDifference === null ? '' : ' by ' + formatPercent(Math.abs(f.percentDifference))) +
          ' (threshold ' + formatPercent(f.thresholdPercent, 2).replace(/\.?0+%$/, '%') + ') | Amount at risk (rate): ' + fmt(f.amountAtRisk) +
          ' | BOQ rate left unchanged.');
      });
    }
    out.push('');
    out.push('Rate benchmark detail by line:');
    audit.lines.forEach(function (line) {
      const b = line.rateBenchmark;
      let detail = 'Line ' + line.lineNumber + ' | ' + line.item + ' (' + line.unit + ') | BOQ rate ' + fmt(line.rate) + ' | ' + b.statusLabel;
      if (b.status === 'outlier' || b.status === 'within') {
        detail += ' | your reference ' + fmt(b.referenceRate) +
          (b.percentDifference === null ? '' : ' | variance ' + formatSignedPercent(b.percentDifference));
      }
      if (b.status === 'outlier') detail += ' | Amount at risk (rate): ' + fmt(b.amountAtRisk);
      if (b.status === 'invalid-reference') detail += ' | ' + b.message;
      out.push('- ' + detail);
    });
    out.push('');

    out.push('RECONCILIATION');
    out.push('--------------');
    out.push('(a) Original stated grand total: ' + (rec.hasStatedGrandTotal ? fmt(rec.statedGrandTotal) : 'Not provided') +
      (rec.hasStatedGrandTotal ? ' [input line ' + rec.statedGrandTotalLine + ']' : ''));
    out.push('(b) Sum of stated line amounts: ' + fmt(rec.sumStatedLineAmounts));
    out.push('(c) Corrected total (quantity \u00d7 rate): ' + fmt(rec.correctedTotal));
    if (rec.provisionalCorrectedTotal !== null) {
      out.push('(d) Provisional corrected total (excludes ' + rec.confirmedDuplicateCount + ' confirmed accidental ' +
        (rec.confirmedDuplicateCount === 1 ? 'duplicate' : 'duplicates') + '): ' + fmt(rec.provisionalCorrectedTotal));
    }
    out.push('');
    out.push('Reconciliation notes:');
    rec.notes.forEach(function (note) { out.push('- ' + note); });
    out.push('');
    out.push('Adjustments (one line each):');
    if (rec.adjustments.length === 0) {
      out.push('- No adjustments were required.');
    } else {
      rec.adjustments.forEach(function (item) { out.push('- ' + item.text); });
    }
    out.push('');

    if (audit.rejectedLines.length > 0) {
      out.push('REJECTED INPUT LINES (' + audit.rejectedLines.length + ')');
      out.push('These lines were not included in the checks; the remaining valid lines were still audited.');
      audit.rejectedLines.forEach(function (line) {
        out.push('- Line ' + line.lineNumber + ': ' + line.reason + ' [raw: ' + line.raw + ']');
      });
      out.push('');
    }

    out.push('ASSUMPTIONS & LIMITATIONS');
    out.push('-------------------------');
    ASSUMPTIONS.forEach(function (note) { out.push('- ' + note); });
    out.push('');
    out.push(hr);
    out.push('Generated by BOQGuard. Automated rules-based audit \u2014 not a professional certification.');
    out.push(hr);

    return out.join('\n') + '\n';
  }

  function formatSignedPercent(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 'n/a';
    const text = Math.abs(n).toFixed(1) + '%';
    if (n > 0) return '+' + text;
    if (n < 0) return '-' + text;
    return text;
  }

  /* ------------------------------------------------------------------ *
   * Annotated CSV export
   * ------------------------------------------------------------------ */

  const CSV_COLUMNS = [
    'line_number', 'record_type', 'item', 'quantity', 'unit', 'rate', 'stated_amount',
    'calculated_amount', 'difference', 'arithmetic_status', 'duplicate_role',
    'duplicate_confidence', 'duplicate_linked_line', 'duplicate_confirmed_accidental',
    'rate_benchmark_status', 'reference_rate', 'rate_variance_percent', 'rate_amount_at_risk', 'notes'
  ];

  function csvCell(value, protectFormula) {
    let text = value === undefined || value === null ? '' : String(value);
    if (protectFormula && /^[=+\-@\t\r]/.test(text)) text = "'" + text;
    if (/[",\r\n]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
    return text;
  }

  function moneyCell(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n.toFixed(2) : '';
  }

  function buildAnnotatedCSV(audit) {
    if (!audit || !audit.ok) return CSV_COLUMNS.join(',') + '\r\n';
    const rows = [CSV_COLUMNS.map(function (c) { return csvCell(c, false); }).join(',')];

    const events = [];
    audit.lines.forEach(function (line) { events.push({ kind: 'line', lineNumber: line.lineNumber, data: line }); });
    audit.subtotalRows.forEach(function (row) { events.push({ kind: 'subtotal', lineNumber: row.lineNumber, data: row }); });
    audit.grandTotalRows.forEach(function (row) { events.push({ kind: 'grand_total', lineNumber: row.lineNumber, data: row }); });
    audit.rejectedLines.forEach(function (row) { events.push({ kind: 'rejected', lineNumber: row.lineNumber, data: row }); });
    events.sort(function (a, b) { return a.lineNumber - b.lineNumber; });

    const duplicateByLine = new Map();
    audit.duplicateFindings.forEach(function (finding) {
      if (!duplicateByLine.has(finding.lineA)) duplicateByLine.set(finding.lineA, []);
      if (!duplicateByLine.has(finding.lineB)) duplicateByLine.set(finding.lineB, []);
      duplicateByLine.get(finding.lineA).push({ role: 'original', finding: finding, other: finding.lineB });
      duplicateByLine.get(finding.lineB).push({ role: 'duplicate', finding: finding, other: finding.lineA });
    });

    events.forEach(function (event) {
      const lineNumber = event.lineNumber;
      if (event.kind === 'rejected') {
        const r = event.data;
        rows.push([
          lineNumber, 'rejected', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '',
          'Rejected: ' + r.reason + ' | Raw: ' + r.raw
        ].map(function (cell, index) { return csvCell(cell, index === 2 || index === 18); }).join(','));
        return;
      }
      if (event.kind === 'subtotal' || event.kind === 'grand_total') {
        const r = event.data;
        const cells = new Array(CSV_COLUMNS.length).fill('');
        cells[0] = lineNumber;
        cells[1] = event.kind;
        cells[2] = r.label;
        cells[6] = moneyCell(r.amount);
        cells[18] = event.kind === 'subtotal' ? 'Subtotal row ignored for line checks' : 'Stated grand total';
        rows.push(cells.map(function (cell, index) { return csvCell(cell, index === 2 || index === 18); }).join(','));
        return;
      }

      const line = event.data;
      const links = duplicateByLine.get(lineNumber) || [];
      const roles = [];
      const confidences = [];
      const others = [];
      let confirmed = '';
      links.forEach(function (link) {
        if (roles.indexOf(link.role) === -1) roles.push(link.role);
        if (confidences.indexOf(link.finding.confidence) === -1) confidences.push(link.finding.confidence);
        others.push(String(link.other));
        if (link.role === 'duplicate') confirmed = link.finding.confirmed ? 'yes' : 'no';
      });

      const b = line.rateBenchmark;
      const notes = [];
      if (line.arithmeticStatus !== 'ok') {
        notes.push('Stated amount is ' + line.arithmeticStatus + ' by ' + Math.abs(line.difference).toFixed(2) + ' (stated minus calculated).');
      }
      links.forEach(function (link) {
        notes.push('Duplicate (' + link.finding.confidence + ') with line ' + link.other + '; confirmed accidental: ' +
          (link.role === 'duplicate' ? (link.finding.confirmed ? 'yes' : 'no') : 'n/a') + '.');
      });
      if (b && b.status === 'outlier') {
        notes.push('Rate ' + b.direction + ' your reference by ' +
          (b.percentDifference === null ? 'n/a' : Math.abs(b.percentDifference).toFixed(2) + '%') +
          ' (threshold ' + b.thresholdPercent + '%); BOQ rate unchanged.');
      } else if (b && b.status === 'invalid-reference') {
        notes.push('Reference rate invalid: ' + b.message);
      } else if (b && b.status === 'not-benchmarked') {
        notes.push('Not benchmarked: no reference rate entered.');
      }

      const cells = [
        lineNumber,
        'line_item',
        line.item,
        line.quantityText,
        line.unit,
        moneyCell(line.rate),
        moneyCell(line.statedAmount),
        moneyCell(line.calculatedAmount),
        moneyCell(line.difference),
        line.arithmeticStatus,
        roles.join(';'),
        confidences.join(';'),
        others.join(';'),
        confirmed,
        b ? b.statusLabel : '',
        b && b.referenceRate !== null ? moneyCell(b.referenceRate) : '',
        b && b.percentDifference !== null ? Number(b.percentDifference).toFixed(2) : '',
        b && b.status === 'outlier' ? moneyCell(b.amountAtRisk) : '',
        notes.join(' ')
      ];
      rows.push(cells.map(function (cell, index) { return csvCell(cell, index === 2 || index === 4 || index === 18); }).join(','));
    });

    return rows.join('\r\n') + '\r\n';
  }

  return {
    VERSION: VERSION,
    DEFAULT_CURRENCY: DEFAULT_CURRENCY,
    DEFAULT_THRESHOLD_PERCENT: DEFAULT_THRESHOLD_PERCENT,
    MAX_INPUT_CHARS: MAX_INPUT_CHARS,
    MAX_INPUT_LINES: MAX_INPUT_LINES,
    CHECKLIST_WORDING: CHECKLIST_WORDING,
    CHECKLIST_STATUS_LABELS: CHECKLIST_STATUS_LABELS,
    DUPLICATE_LABELS: DUPLICATE_LABELS,
    FORMAT_LABELS: FORMAT_LABELS,
    SAMPLE_BOQ: SAMPLE_BOQ,
    SAMPLE_BOQ_NAME: SAMPLE_BOQ_NAME,
    ASSUMPTIONS: ASSUMPTIONS,
    parseBOQ: parseBOQ,
    auditBOQ: auditBOQ,
    makeReferenceKey: makeReferenceKey,
    normalizeItem: normalizeItem,
    normalizeUnit: normalizeUnit,
    areDescriptionsSimilar: areDescriptionsSimilar,
    formatMoney: formatMoney,
    formatSignedMoney: formatSignedMoney,
    formatQuantity: formatQuantity,
    formatPercent: formatPercent,
    formatReportDate: formatReportDate,
    buildPlainTextReport: buildPlainTextReport,
    buildAnnotatedCSV: buildAnnotatedCSV
  };
});
