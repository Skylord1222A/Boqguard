/* global BOQGuardEngine */
(function () {
  'use strict';

  var E = window.BOQGuardEngine;
  if (!E) {
    return;
  }

  var MAX_REF_ROWS = 150;
  var REF_DEBOUNCE_MS = 180;
  var LIVE_DEBOUNCE_MS = 380;
  var CHECKLIST_OPTIONS = [
    ['unreviewed', 'Not reviewed'],
    ['reviewed', 'Reviewed'],
    ['required-absent', 'Required but absent'],
    ['not-applicable', 'Not applicable']
  ];

  var state = {
    audit: null,
    auditTime: null,
    hasRun: false,
    isSample: false,
    confirmed: new Set(),
    checklist: {},
    refs: {},
    referenceGroups: [],
    refsSignature: ''
  };

  var el = {};
  var refTimer = null;
  var liveTimer = null;
  var toastTimer = null;

  function $(id) {
    return document.getElementById(id);
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function icon(name, extraClass) {
    return '<svg class="icon' + (extraClass ? ' ' + extraClass : '') + '" aria-hidden="true"><use href="#i-' + name + '"></use></svg>';
  }

  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function currentCurrency() {
    var raw = el.currency ? String(el.currency.value || '').trim() : '';
    return raw || E.DEFAULT_CURRENCY;
  }

  function money(value, symbol) {
    return E.formatMoney(value, symbol || currentCurrency());
  }

  function signedMoney(value, symbol) {
    return E.formatSignedMoney(value, symbol || currentCurrency());
  }

  function signedPercent(value) {
    var n = Number(value);
    if (!Number.isFinite(n)) return '\u2014';
    var text = Math.abs(n).toFixed(1) + '%';
    if (n > 0) return '+' + text;
    if (n < 0) return '-' + text;
    return text;
  }

  function trimPercent(value) {
    return E.formatPercent(value, 2).replace(/\.?0+%$/, '%');
  }

  function lineNumberList(numbers, maxItems) {
    var limit = maxItems || 40;
    var shown = numbers.slice(0, limit).join(', ');
    return numbers.length > limit ? shown + ' and ' + (numbers.length - limit) + ' more' : shown;
  }

  function slugify(value) {
    var slug = String(value || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
    return slug || 'boq';
  }

  function showToast(message, isError) {
    if (!el.toast) return;
    window.clearTimeout(toastTimer);
    el.toast.textContent = message;
    el.toast.classList.toggle('is-error', !!isError);
    el.toast.classList.add('is-visible');
    toastTimer = window.setTimeout(function () {
      el.toast.classList.remove('is-visible');
    }, 3200);
  }

  /* ------------------------------------------------------------------ *
   * Input helpers
   * ------------------------------------------------------------------ */

  function updateCharCount() {
    var count = el.boq.value.length;
    var over = count > E.MAX_INPUT_CHARS;
    el.charCount.textContent = count.toLocaleString('en-US') + ' / ' + E.MAX_INPUT_CHARS.toLocaleString('en-US') + ' characters' + (over ? ' \u2014 too long' : '');
    el.charCount.classList.toggle('is-over', over);
  }

  function showFormError(message, rejectedLines) {
    if (!message) {
      clearFormError();
      return;
    }
    var html = '<strong>' + esc(message) + '</strong>';
    if (rejectedLines && rejectedLines.length) {
      html += '<ul>' + rejectedLines.map(function (line) {
        return '<li>Line ' + esc(line.lineNumber) + ': ' + esc(line.reason) + ' <code>' + esc(line.raw) + '</code></li>';
      }).join('') + '</ul>';
    }
    el.formError.innerHTML = html;
    el.formError.hidden = false;
  }

  function clearFormError() {
    el.formError.hidden = true;
    el.formError.innerHTML = '';
  }

  function validateThresholdField() {
    var raw = String(el.threshold.value || '').trim();
    var valid = /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw) && Number(raw) <= 1000000;
    if (!valid) {
      el.thresholdError.textContent = 'Enter a threshold of 0 or more (for example 10 or 7.5).';
      el.thresholdError.hidden = false;
      el.threshold.setAttribute('aria-invalid', 'true');
      el.threshold.classList.add('is-invalid');
    } else {
      el.thresholdError.textContent = '';
      el.thresholdError.hidden = true;
      el.threshold.removeAttribute('aria-invalid');
      el.threshold.classList.remove('is-invalid');
    }
    return valid;
  }

  function updateRefCurrencyLabels() {
    var symbol = currentCurrency();
    var nodes = el.refRows.querySelectorAll('.ref-currency');
    for (var i = 0; i < nodes.length; i++) nodes[i].textContent = symbol;
  }

  function updateRefSummary() {
    var entered = 0;
    state.referenceGroups.forEach(function (group) {
      var raw = state.refs[group.key];
      if (raw !== undefined && String(raw).trim() !== '') entered += 1;
    });
    el.refSummaryMeta.textContent = entered
      ? entered + ' reference rate' + (entered === 1 ? '' : 's') + ' entered'
      : 'No reference rates entered';
  }

  function currentReferenceRates() {
    var refs = {};
    state.referenceGroups.forEach(function (group) {
      var raw = state.refs[group.key];
      if (raw !== undefined) refs[group.key] = raw;
    });
    return refs;
  }

  function buildReferenceGroups(text) {
    if (!String(text || '').trim()) return [];
    var parsed;
    try {
      parsed = E.parseBOQ(text, { currencySymbol: currentCurrency() });
    } catch (err) {
      return [];
    }
    if (!parsed.ok || !parsed.lines.length) return [];
    var groups = [];
    var index = new Map();
    parsed.lines.forEach(function (line) {
      var key = E.makeReferenceKey(line.item, line.unit);
      if (index.has(key)) {
        groups[index.get(key)].count += 1;
      } else {
        index.set(key, groups.length);
        groups.push({ key: key, item: line.item, unit: line.unit, count: 1 });
      }
    });
    return groups;
  }

  function renderReferenceRows() {
    var groups = state.referenceGroups;
    var shown = groups.slice(0, MAX_REF_ROWS);
    var symbol = currentCurrency();
    if (!shown.length) {
      el.refRows.innerHTML = '';
      el.refEmpty.hidden = false;
      el.refCapNote.hidden = true;
      updateRefSummary();
      return;
    }

    el.refEmpty.hidden = true;
    el.refRows.innerHTML = shown.map(function (group) {
      var raw = state.refs[group.key] === undefined ? '' : state.refs[group.key];
      var unitLabel = group.unit + (group.count > 1 ? ' \u00b7 ' + group.count + ' lines' : '');
      return '<div class="ref-row">' +
        '<div class="ref-item">' +
          '<span class="ref-item-name">' + esc(group.item) + '</span>' +
          '<span class="ref-unit">' + esc(unitLabel) + '</span>' +
        '</div>' +
        '<label class="ref-rate-field">' +
          '<span class="ref-currency" aria-hidden="true">' + esc(symbol) + '</span>' +
          '<span class="sr-only">Reference rate for ' + esc(group.item) + ' per ' + esc(group.unit) + '</span>' +
          '<input type="text" inputmode="decimal" autocomplete="off" spellcheck="false" placeholder="Not benchmarked" ' +
            'data-ref-key="' + esc(group.key) + '" value="' + esc(raw) + '" ' +
            'aria-label="Reference rate for ' + esc(group.item) + ' per ' + esc(group.unit) + '">' +
        '</label>' +
      '</div>';
    }).join('');

    if (groups.length > shown.length) {
      el.refCapNote.textContent = 'Showing the first ' + shown.length + ' of ' + groups.length +
        ' unique items. Reference rates for the remaining items can be supplied through the /api/audit endpoint.';
      el.refCapNote.hidden = false;
    } else {
      el.refCapNote.hidden = true;
    }
    updateRefSummary();
  }

  function updateReferenceGroups() {
    var groups = buildReferenceGroups(el.boq.value);
    var signature = groups.map(function (group) { return group.key; }).join('\u0001');
    state.referenceGroups = groups;
    if (signature !== state.refsSignature) {
      state.refsSignature = signature;
      renderReferenceRows();
    } else {
      updateRefSummary();
    }
  }

  function scheduleReferenceUpdate() {
    window.clearTimeout(refTimer);
    refTimer = window.setTimeout(function () {
      updateReferenceGroups();
    }, REF_DEBOUNCE_MS);
  }

  /* ------------------------------------------------------------------ *
   * Running the audit
   * ------------------------------------------------------------------ */

  function scheduleLiveAudit(focusSelector) {
    window.clearTimeout(liveTimer);
    liveTimer = window.setTimeout(function () {
      if (!state.hasRun) return;
      runAudit({ live: true, focusSelector: focusSelector || null });
    }, LIVE_DEBOUNCE_MS);
  }

  function hideResults() {
    el.results.hidden = true;
    el.navReportLink.hidden = true;
    el.reportBody.innerHTML = '';
  }

  function runAudit(options) {
    var opts = options || {};
    window.clearTimeout(liveTimer);
    updateCharCount();
    updateReferenceGroups();

    var text = el.boq.value;
    if (!text.trim()) {
      state.audit = null;
      showFormError('Paste a BOQ to audit \u2014 the input is empty.');
      hideResults();
      if (opts.scroll) scrollToWorkspace();
      return false;
    }
    if (text.length > E.MAX_INPUT_CHARS) {
      state.audit = null;
      showFormError('Input is too long \u2014 ' + text.length.toLocaleString('en-US') + ' characters. The limit is ' +
        E.MAX_INPUT_CHARS.toLocaleString('en-US') + ' characters.');
      hideResults();
      if (opts.scroll) scrollToWorkspace();
      return false;
    }

    if (!validateThresholdField()) {
      state.audit = null;
      hideResults();
      if (!opts.live) {
        showFormError(el.thresholdError.textContent);
        scrollToWorkspace();
      }
      return false;
    }

    var result;
    try {
      result = E.auditBOQ(text, {
        boqName: el.boqName.value,
        currencySymbol: currentCurrency(),
        referenceRates: currentReferenceRates(),
        thresholdPercent: String(el.threshold.value || '').trim(),
        confirmedDuplicates: Array.from(state.confirmed),
        checklistStatuses: state.checklist
      });
    } catch (err) {
      state.audit = null;
      showFormError('The audit could not be completed. Check the input and try again.');
      hideResults();
      return false;
    }

    if (!result.ok) {
      state.audit = null;
      showFormError(result.error, result.rejectedLines);
      hideResults();
      if (opts.scroll) scrollToWorkspace();
      return false;
    }

    var activeDuplicateIds = new Set(result.duplicateFindings.map(function (finding) { return finding.id; }));
    state.confirmed.forEach(function (id) {
      if (!activeDuplicateIds.has(id)) state.confirmed.delete(id);
    });

    state.audit = result;
    state.auditTime = new Date();
    state.hasRun = true;
    clearFormError();
    renderAll(result);

    var wasHidden = el.results.hidden;
    el.results.hidden = false;
    el.navReportLink.hidden = false;

    if (opts.focusSelector) {
      window.requestAnimationFrame(function () {
        var target = document.querySelector(opts.focusSelector);
        if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
      });
    }

    if (opts.scroll) {
      window.requestAnimationFrame(function () {
        if (wasHidden || opts.scroll) {
          el.results.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
        }
        el.results.focus({ preventScroll: true });
      });
    }
    return true;
  }

  function scrollToWorkspace() {
    if (!el.workspace) return;
    el.workspace.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
  }

  function loadSample() {
    window.clearTimeout(refTimer);
    window.clearTimeout(liveTimer);
    state.audit = null;
    state.auditTime = null;
    state.hasRun = false;
    state.isSample = true;
    state.confirmed = new Set();
    state.checklist = {};
    state.refs = {};
    state.referenceGroups = [];
    state.refsSignature = '';

    el.boq.value = E.SAMPLE_BOQ;
    el.boqName.value = E.SAMPLE_BOQ_NAME;
    el.currency.value = E.DEFAULT_CURRENCY;
    el.threshold.value = String(E.DEFAULT_THRESHOLD_PERCENT);
    validateThresholdField();
    el.sampleBanner.hidden = false;
    clearFormError();
    hideResults();
    updateCharCount();
    state.refsSignature = '\u0000';
    updateReferenceGroups();
    runAudit({ scroll: true });
  }

  function clearAll() {
    window.clearTimeout(refTimer);
    window.clearTimeout(liveTimer);
    state.audit = null;
    state.auditTime = null;
    state.hasRun = false;
    state.isSample = false;
    state.confirmed = new Set();
    state.checklist = {};
    state.refs = {};
    state.referenceGroups = [];
    state.refsSignature = '';

    el.boq.value = '';
    el.boqName.value = '';
    el.currency.value = E.DEFAULT_CURRENCY;
    el.threshold.value = String(E.DEFAULT_THRESHOLD_PERCENT);
    validateThresholdField();
    el.sampleBanner.hidden = true;
    clearFormError();
    hideResults();
    updateCharCount();
    renderReferenceRows();
    updateRefCurrencyLabels();
    scrollToWorkspace();
    window.setTimeout(function () {
      el.boq.focus({ preventScroll: true });
    }, prefersReducedMotion() ? 0 : 280);
  }

  /* ------------------------------------------------------------------ *
   * Rendering: dashboard and shared pieces
   * ------------------------------------------------------------------ */

  function renderMeta(audit) {
    var d = audit.dashboard;
    var bits = [
      '<strong>' + esc(audit.meta.boqName) + '</strong>',
      esc(E.formatReportDate(state.auditTime)),
      esc(audit.meta.formatLabel),
      d.lineItemsAnalysed + ' line item' + (d.lineItemsAnalysed === 1 ? '' : 's'),
      d.rejectedLines + ' rejected'
    ];
    if (audit.sections && audit.sections.length) {
      bits.push(audit.sections.length + ' section' + (audit.sections.length === 1 ? '' : 's'));
    }
    if (d.lumpSumsReviewed) {
      bits.push(d.lumpSumsReviewed + ' lump sum' + (d.lumpSumsReviewed === 1 ? '' : 's') + ' reviewed');
    }
    var html = bits.join('<span class="meta-sep">\u00b7</span>');
    if (state.isSample) html += ' <span class="badge badge-warn">Sample data \u00b7 planted errors</span>';
    el.resultsMeta.innerHTML = html;
  }

  function renderDashboard(audit) {
    var d = audit.dashboard;
    var s = audit.meta.currencySymbol;
    var status = d.overallStatus;
    var risk = d.amountAtRisk;
    var checklistSub = d.checklistWarnings
      ? d.checklistReviewed + ' of ' + d.checklistWarnings + ' marked reviewed / required / N/A'
      : 'No contextual prompts triggered';

    var rateTone = d.rateOutliers > 0 ? 'danger' : (d.rateBenchmarked > 0 && d.rateInvalidReferences === 0 ? 'ok' : 'neutral');
    var rateSub;
    if (d.rateOutliers > 0) {
      rateSub = 'At risk (rate): ' + money(risk.rate, s) + ' \u00b7 ' + d.rateBenchmarked + ' benchmarked';
    } else if (d.rateBenchmarked > 0) {
      rateSub = d.rateBenchmarked + ' benchmarked \u00b7 ' + d.rateNotBenchmarked + ' not benchmarked';
    } else {
      rateSub = 'All ' + d.rateNotBenchmarked + ' lines not benchmarked';
    }
    if (d.rateInvalidReferences > 0) {
      rateSub += ' \u00b7 ' + d.rateInvalidReferences + ' invalid reference' + (d.rateInvalidReferences === 1 ? '' : 's');
    }

    var totalValue;
    var totalSub;
    var totalTone;
    if (!d.grandTotalDiscrepancy.statedGrandTotalProvided) {
      totalValue = '\u2014';
      totalSub = 'No grand-total row provided';
      totalTone = 'neutral';
    } else if (d.grandTotalDiscrepancy.exists) {
      totalValue = '1';
      totalSub = 'At risk (total): ' + money(risk.total, s);
      totalTone = 'danger';
    } else {
      totalValue = '0';
      totalSub = 'Stated total matches the line sum';
      totalTone = 'ok';
    }

    var metrics = [
      {
        tone: 'neutral',
        icon: 'list',
        label: 'Line items analysed',
        value: String(d.lineItemsAnalysed),
        sub: audit.meta.formatLabel + ' \u00b7 ' + d.rejectedLines + ' rejected' +
          (d.lumpSumsReviewed ? ' \u00b7 ' + d.lumpSumsReviewed + ' lump sum' + (d.lumpSumsReviewed === 1 ? '' : 's') + ' reviewed' : '')
      },
      {
        tone: d.arithmeticErrors > 0 ? 'danger' : 'ok',
        icon: 'calc',
        label: 'Arithmetic errors',
        value: String(d.arithmeticErrors),
        sub: d.arithmeticErrors > 0 ? 'At risk (arithmetic): ' + money(risk.arithmetic, s) : 'No line errors found'
      },
      {
        tone: d.duplicates.total > 0 ? 'warn' : 'ok',
        icon: 'layers',
        label: 'Duplicates',
        value: String(d.duplicates.total),
        sub: 'Exact ' + d.duplicates.exact + ' \u00b7 Possible ' + d.duplicates.possible + ' \u00b7 Review ' + d.duplicates.requiresReview
      },
      {
        tone: totalTone,
        icon: 'sum',
        label: 'Grand-total discrepancy',
        value: totalValue,
        sub: totalSub
      },
      {
        tone: d.checklistWarnings > 0 ? 'warn' : 'ok',
        icon: 'clipboard',
        label: 'Checklist warnings',
        value: String(d.checklistWarnings),
        sub: checklistSub
      },
      {
        tone: rateTone,
        icon: 'gauge',
        label: 'Rate outliers',
        value: String(d.rateOutliers),
        sub: rateSub
      }
    ];

    var metricHtml = metrics.map(function (m) {
      return '<article class="metric metric-' + m.tone + '">' +
        '<div class="metric-head">' +
          '<span class="metric-label">' + esc(m.label) + '</span>' +
          '<span class="metric-icon">' + icon(m.icon) + '</span>' +
        '</div>' +
        '<div class="metric-value">' + esc(m.value) + '</div>' +
        '<p class="metric-sub">' + esc(m.sub) + '</p>' +
      '</article>';
    }).join('');

    var riskHtml = [
      ['Arithmetic', risk.arithmetic, 'amount at risk'],
      ['Duplicate', risk.duplicate, 'if all removed'],
      ['Grand total', risk.total, 'stated vs line sum'],
      ['Rate', risk.rate, 'vs your reference']
    ].map(function (item) {
      return '<div class="risk-chip">' +
        '<span class="risk-label">' + esc(item[0]) + '</span>' +
        '<strong class="risk-value">' + esc(money(item[1], s)) + '</strong>' +
        '<span class="risk-note">' + esc(item[2]) + '</span>' +
      '</div>';
    }).join('');

    el.dashboard.innerHTML =
      '<div class="dashboard">' +
        '<div class="status-strip status-' + esc(status.code) + '">' +
          '<div class="status-main">' +
            '<span class="status-kicker">Overall status</span>' +
            '<div class="status-line"><span class="status-dot" aria-hidden="true"></span><h3>' + esc(status.label) + '</h3></div>' +
            '<p class="status-detail">' + esc(status.detail) + '</p>' +
          '</div>' +
          '<div class="risk-strip" aria-label="Amount at risk by category">' + riskHtml + '</div>' +
        '</div>' +
        '<div class="metric-grid">' + metricHtml + '</div>' +
        '<p class="dashboard-note">' + icon('info') + '<span>' + esc(risk.note) +
          ' Overall status reflects detected findings and prompts; review marks are recorded in the report but do not clear them.</span></p>' +
      '</div>';
  }

  function renderRejected(audit) {
    if (!audit.rejectedLines.length) {
      el.rejectedAlert.innerHTML = '';
      return;
    }
    var items = audit.rejectedLines.map(function (line) {
      return '<li>Line ' + esc(line.lineNumber) + ': ' + esc(line.reason) + ' <code>' + esc(line.raw) + '</code></li>';
    }).join('');
    el.rejectedAlert.innerHTML = '<div class="alert alert-warn rejected-alert" role="alert">' +
      '<strong>' + audit.rejectedLines.length + ' input ' + (audit.rejectedLines.length === 1 ? 'line was' : 'lines were') +
      ' rejected \u2014 the rest of the BOQ was still checked.</strong>' +
      'Rejected lines are not included in totals, findings or counts.' +
      '<ul>' + items + '</ul>' +
    '</div>';
  }

  function updateNavCounts(audit) {
    var d = audit.dashboard;
    var map = [
      ['navCountArithmetic', d.arithmeticErrors],
      ['navCountDuplicates', d.duplicates.total],
      ['navCountChecklist', d.checklistWarnings],
      ['navCountRate', d.rateOutliers]
    ];
    map.forEach(function (pair) {
      var node = el[pair[0]];
      if (!node) return;
      node.textContent = String(pair[1]);
      node.classList.toggle('has-issues', pair[1] > 0);
      node.classList.toggle('is-zero', pair[1] === 0);
    });
    if (el.navCountLumpSums) {
      var lumpCount = d.lumpSumsReviewed || 0;
      el.navCountLumpSums.textContent = String(lumpCount);
      el.navCountLumpSums.classList.toggle('is-zero', lumpCount === 0);
    }
  }

  /* ------------------------------------------------------------------ *
   * Rendering: reconciliation
   * ------------------------------------------------------------------ */

  function renderReconciliation(audit) {
    var r = audit.reconciliation;
    var s = audit.meta.currencySymbol;
    var hasProvisional = r.provisionalCorrectedTotal !== null;
    var cards = [];

    var aSub = r.hasStatedGrandTotal
      ? 'Taken from the grand-total row at input line ' + r.statedGrandTotalLine + '.'
      : 'No grand-total row was found in the pasted input, so this figure is not provided.';
    var aFlag;
    if (!r.hasStatedGrandTotal) {
      aFlag = '<span class="recon-flag recon-flag--neutral">Not provided</span>';
    } else if (r.grandTotalDiscrepancy) {
      var lower = r.grandTotalVariance < 0;
      aFlag = '<span class="recon-flag recon-flag--danger">' + esc(money(Math.abs(r.grandTotalVariance), s)) + ' ' +
        (lower ? 'lower' : 'higher') + ' than line sum</span>';
    } else {
      aFlag = '<span class="recon-flag recon-flag--ok">Agrees with line sum</span>';
    }
    cards.push(
      '<article class="recon-card">' +
        '<div class="recon-top"><span class="recon-tag">(a)</span><span class="recon-badge">Original</span></div>' +
        '<p class="recon-label">Original stated grand total</p>' +
        '<p class="recon-value">' + esc(r.hasStatedGrandTotal ? money(r.statedGrandTotal, s) : 'Not provided') + '</p>' +
        '<p class="recon-sub">' + esc(aSub) + '</p>' + aFlag +
      '</article>'
    );

    var netFlag;
    if (r.arithmeticAdjustment === 0) {
      netFlag = '<span class="recon-flag recon-flag--ok">No arithmetic adjustment</span>';
    } else {
      netFlag = '<span class="recon-flag recon-flag--warn">Net arithmetic correction ' + esc(signedMoney(r.arithmeticAdjustment, s)) + '</span>';
    }
    cards.push(
      '<article class="recon-card">' +
        '<div class="recon-top"><span class="recon-tag">(b)</span><span class="recon-badge">Stated lines</span></div>' +
        '<p class="recon-label">Sum of stated line amounts</p>' +
        '<p class="recon-value">' + esc(money(r.sumStatedLineAmounts, s)) + '</p>' +
        '<p class="recon-sub">Total of the stated amounts on all ' + audit.lines.length + ' valid line items.</p>' +
      '</article>'
    );
    cards.push(
      '<article class="recon-card">' +
        '<div class="recon-top"><span class="recon-tag">(c)</span><span class="recon-badge">Corrected</span></div>' +
        '<p class="recon-label">Corrected total using quantity \u00d7 rate</p>' +
        '<p class="recon-value">' + esc(money(r.correctedTotal, s)) + '</p>' +
        '<p class="recon-sub">Every valid line item recalculated as quantity \u00d7 rate; duplicates are still included.</p>' + netFlag +
      '</article>'
    );

    if (hasProvisional) {
      cards.push(
        '<article class="recon-card recon-card--provisional">' +
          '<div class="recon-top"><span class="recon-tag">(d)</span><span class="recon-badge">Provisional</span></div>' +
          '<p class="recon-label">Provisional corrected total, excluding confirmed accidental duplicates</p>' +
          '<p class="recon-value">' + esc(money(r.provisionalCorrectedTotal, s)) + '</p>' +
          '<p class="recon-sub">Corrected total minus ' + r.confirmedDuplicateCount + ' confirmed accidental ' +
            (r.confirmedDuplicateCount === 1 ? 'duplicate' : 'duplicates') + ' (' + esc(money(r.confirmedDuplicateExclusion, s)) + ').</p>' +
          '<span class="recon-flag recon-flag--warn">Appears only because you confirmed a duplicate</span>' +
        '</article>'
      );
    }

    var totalCardHtml = '';
    if (audit.totalFinding) {
      var tf = audit.totalFinding;
      totalCardHtml = '<div class="finding-card finding-card--danger recon-total-card">' +
        '<div class="finding-head">' +
          '<div class="finding-title-wrap">' +
            '<div class="finding-badges"><span class="badge badge-danger">Grand total \u00b7 Discrepancy</span><span class="badge badge-neutral">Input line ' + tf.lineNumber + '</span></div>' +
            '<h3 class="finding-title">Stated grand total vs sum of stated line amounts</h3>' +
            '<p class="finding-meta">The grand-total row does not agree with the stated amounts on the valid line items.</p>' +
          '</div>' +
          '<div class="finding-risk">' +
            '<span class="risk-tag">Amount at risk</span>' +
            '<strong class="risk-amount">' + esc(money(tf.amountAtRisk, s)) + '</strong>' +
            '<span class="risk-caption">Total</span>' +
          '</div>' +
        '</div>' +
        '<div class="formula-grid">' +
          '<div class="formula-item"><span class="formula-label">Stated grand total</span><span class="formula-value">' + esc(money(tf.statedGrandTotal, s)) + '</span></div>' +
          '<div class="formula-item"><span class="formula-label">Sum of stated line amounts</span><span class="formula-value">' + esc(money(tf.sumStatedLineAmounts, s)) + '</span></div>' +
          '<div class="formula-item"><span class="formula-label">Difference (stated \u2212 line sum)</span><span class="formula-value formula-value--neg">' + esc(signedMoney(tf.difference, s)) + '</span></div>' +
          '<div class="formula-item"><span class="formula-label">Corrected total (quantity \u00d7 rate)</span><span class="formula-value">' + esc(money(r.correctedTotal, s)) + '</span></div>' +
        '</div>' +
        '<p class="finding-note">The stated grand total is <strong>' + esc(money(tf.absDifference, s)) + ' ' + (tf.direction === 'understated' ? 'below' : 'above') +
          '</strong> the sum of stated line amounts.</p>' +
      '</div>';
    }

    var adjustmentsHtml = r.adjustments.length
      ? '<ul class="adjust-list">' + r.adjustments.map(function (item) {
          return '<li data-type="' + esc(item.type) + '">' + esc(item.text) + '</li>';
        }).join('') + '</ul>'
      : '<p class="explain-empty">No adjustments were required.</p>';

    var notesHtml = r.notes.length
      ? '<ul class="note-list">' + r.notes.map(function (note) { return '<li>' + esc(note) + '</li>'; }).join('') + '</ul>'
      : '<p class="explain-empty">No reconciliation notes.</p>';

    el.reconciliation.innerHTML =
      '<div class="section-head">' +
        '<div>' +
          '<div class="section-title-row"><h2 id="reconciliation-heading">Reconciliation</h2></div>' +
          '<p class="section-sub">Three separate figures \u2014 stated grand total, sum of stated line amounts and corrected total \u2014 are never silently merged. A fourth, provisional figure appears only when you confirm a duplicate as accidental.</p>' +
        '</div>' +
      '</div>' +
      totalCardHtml +
      '<div class="recon-grid' + (hasProvisional ? ' has-provisional' : '') + '">' + cards.join('') + '</div>' +
      '<div class="recon-detail">' +
        '<div class="explain-block">' +
          '<h3>Adjustments <span>one line each</span></h3>' + adjustmentsHtml +
        '</div>' +
        '<div class="explain-block">' +
          '<h3>Reconciliation notes</h3>' + notesHtml +
        '</div>' +
      '</div>';
  }

  /* ------------------------------------------------------------------ *
   * Rendering: arithmetic
   * ------------------------------------------------------------------ */

  function renderArithmetic(audit) {
    var s = audit.meta.currencySymbol;
    var findings = audit.arithmeticFindings;
    var body;
    if (!findings.length) {
      body = '<div class="empty-state">' +
        '<span class="empty-icon">' + icon('check') + '</span>' +
        '<div><strong>No line arithmetic errors found.</strong><span>Every valid line item has a stated amount equal to quantity \u00d7 rate, at 2 decimal places.</span></div>' +
      '</div>';
    } else {
      body = '<div class="finding-list">' + findings.map(function (f) {
        var under = f.direction === 'understated';
        var diffClass = under ? 'formula-value--neg' : 'formula-value--pos';
        return '<article class="finding-card finding-card--danger">' +
          '<div class="finding-head">' +
            '<div class="finding-title-wrap">' +
              '<div class="finding-badges"><span class="badge badge-danger">Arithmetic \u00b7 ' + esc(f.label) + '</span><span class="badge badge-neutral">Line ' + f.lineNumber + '</span>' +
                (f.sectionKey ? '<span class="badge badge-neutral">' + esc(f.section) + '</span>' : '') + '</div>' +
              '<h3 class="finding-title">Line ' + f.lineNumber + ' \u00b7 ' + esc(f.item) + '</h3>' +
              '<p class="finding-meta">Quantity \u00d7 rate does not match the stated amount.</p>' +
            '</div>' +
            '<div class="finding-risk">' +
              '<span class="risk-tag">Amount at risk</span>' +
              '<strong class="risk-amount">' + esc(money(f.amountAtRisk, s)) + '</strong>' +
              '<span class="risk-caption">Arithmetic</span>' +
            '</div>' +
          '</div>' +
          '<div class="formula-grid">' +
            '<div class="formula-item"><span class="formula-label">Quantity \u00d7 rate</span><span class="formula-value">' + esc(E.formatQuantity(f.quantity) + ' ' + f.unit + ' \u00d7 ' + money(f.rate, s)) + '</span></div>' +
            '<div class="formula-item"><span class="formula-label">Calculated amount</span><span class="formula-value">' + esc(money(f.calculatedAmount, s)) + '</span></div>' +
            '<div class="formula-item"><span class="formula-label">Stated amount</span><span class="formula-value">' + esc(money(f.statedAmount, s)) + '</span></div>' +
            '<div class="formula-item"><span class="formula-label">Difference (stated \u2212 calculated)</span><span class="formula-value ' + diffClass + '">' + esc(signedMoney(f.difference, s)) + '</span></div>' +
          '</div>' +
          '<p class="finding-note">The stated amount is <strong>' + esc(money(f.absDifference, s)) + ' ' + (under ? 'below' : 'above') +
            '</strong> quantity \u00d7 rate. The corrected line amount is <strong>' + esc(money(f.calculatedAmount, s)) + '</strong>.</p>' +
        '</article>';
      }).join('') + '</div>';
    }

    el.arithmetic.innerHTML =
      '<div class="section-head">' +
        '<div>' +
          '<div class="section-title-row"><h2 id="arithmetic-heading">Line arithmetic</h2><span class="count-pill ' + (findings.length ? 'is-danger' : 'is-ok') + '">' + findings.length + '</span></div>' +
          '<p class="section-sub">Each line is checked as quantity \u00d7 rate against its stated amount, rounded to 2 decimal places.</p>' +
        '</div>' +
      '</div>' + body;
  }

  /* ------------------------------------------------------------------ *
   * Rendering: duplicates
   * ------------------------------------------------------------------ */

  function renderDuplicates(audit) {
    var s = audit.meta.currencySymbol;
    var findings = audit.duplicateFindings;
    var body;
    if (!findings.length) {
      body = '<div class="empty-state">' +
        '<span class="empty-icon">' + icon('check') + '</span>' +
        '<div><strong>No duplicate indicators found.</strong><span>No two lines had similar descriptions with matching details.</span></div>' +
      '</div>';
    } else {
      var toneMap = { exact: 'danger', possible: 'warn', 'requires-review': 'info' };
      var badgeMap = { exact: 'badge-danger', possible: 'badge-warn', 'requires-review': 'badge-info' };
      body = '<p class="dup-note">' + icon('info') + '<span>Duplicates are never removed automatically. Confirm a duplicate as accidental only after checking it \u2014 that affects the provisional corrected total only; the corrected total (c) and the line items stay unchanged.</span></p>' +
        '<div class="finding-list">' + findings.map(function (f) {
          var tone = toneMap[f.confidence] || 'info';
          var badgeClass = badgeMap[f.confidence] || 'badge-info';
          var confirmedClass = f.confirmed ? ' is-confirmed' : '';
          return '<article class="finding-card finding-card--' + tone + '">' +
            '<div class="finding-head">' +
              '<div class="finding-title-wrap">' +
                '<div class="finding-badges">' +
                  '<span class="badge ' + badgeClass + '">' + esc(f.confidenceLabel) + '</span>' +
                  (f.crossSection ? '<span class="badge badge-info">Different section</span>' : '') +
                  (f.confirmed ? '<span class="badge badge-confirmed">Confirmed accidental</span>' : '') +
                '</div>' +
                '<h3 class="finding-title">Lines ' + f.lineA + ' and ' + f.lineB + ' \u00b7 ' + esc(f.itemB) + '</h3>' +
                '<p class="finding-meta">Both line numbers are shown so you can compare them in the source BOQ.</p>' +
              '</div>' +
              '<div class="finding-risk">' +
                '<span class="risk-tag">Amount at risk</span>' +
                '<strong class="risk-amount">' + esc(money(f.amountAtRisk, s)) + '</strong>' +
                '<span class="risk-caption">Duplicate \u00b7 if accidental (line ' + f.lineB + ')</span>' +
              '</div>' +
            '</div>' +
            '<div class="dup-compare">' +
              '<div class="dup-panel">' +
                '<div class="dup-panel-head"><span class="dup-line-tag">Line ' + f.lineA + '</span><span class="dup-role">Original' + (f.sectionKeyA ? ' \u00b7 ' + esc(f.sectionA) : '') + '</span></div>' +
                '<p class="dup-item">' + esc(f.itemA) + '</p>' +
                '<p class="dup-facts">' + esc(E.formatQuantity(f.quantityA) + ' ' + f.unitA + ' \u00d7 ' + money(f.rateA, s)) + '<br>' +
                  'Stated amount <strong>' + esc(money(f.statedAmountA, s)) + '</strong> \u00b7 Corrected <strong>' + esc(money(f.correctedAmountA, s)) + '</strong></p>' +
              '</div>' +
              '<div class="dup-panel dup-panel--duplicate">' +
                '<div class="dup-panel-head"><span class="dup-line-tag">Line ' + f.lineB + '</span><span class="dup-role">Duplicate candidate' + (f.sectionKeyB ? ' \u00b7 ' + esc(f.sectionB) : '') + '</span></div>' +
                '<p class="dup-item">' + esc(f.itemB) + '</p>' +
                '<p class="dup-facts">' + esc(E.formatQuantity(f.quantityB) + ' ' + f.unitB + ' \u00d7 ' + money(f.rateB, s)) + '<br>' +
                  'Stated amount <strong>' + esc(money(f.statedAmountB, s)) + '</strong> \u00b7 Corrected <strong>' + esc(money(f.correctedAmountB, s)) + '</strong></p>' +
              '</div>' +
            '</div>' +
            '<p class="dup-reason">' + esc(f.reason) + '</p>' +
            '<div class="confirm-box' + confirmedClass + '">' +
              '<label class="confirm-check">' +
                '<input type="checkbox" data-confirm-duplicate="' + esc(f.id) + '"' + (f.confirmed ? ' checked' : '') + '>' +
                '<span>' +
                  '<span class="confirm-text">' + (f.confirmed ? 'Confirmed as accidental duplicate' : 'Confirm as accidental duplicate') + '</span>' +
                  '<span class="confirm-sub">Exclude line ' + f.lineB + ' from the provisional corrected total. Nothing is removed automatically, and the BOQ lines remain unchanged.</span>' +
                '</span>' +
              '</label>' +
            '</div>' +
            '<p class="finding-note">Duplicate amount at risk is the corrected value of line ' + f.lineB + ' (quantity \u00d7 rate) \u2014 what the provisional total would exclude if you confirm it.</p>' +
          '</article>';
        }).join('') + '</div>';
    }

    el.duplicates.innerHTML =
      '<div class="section-head">' +
        '<div>' +
          '<div class="section-title-row"><h2 id="duplicates-heading">Duplicates</h2><span class="count-pill ' + (findings.length ? 'is-warn' : 'is-ok') + '">' + findings.length + '</span></div>' +
          '<p class="section-sub">Exact means the same item, quantity, unit and rate. Possible means a similar description with matching quantity and rate. Requires review means a similar description only.</p>' +
        '</div>' +
      '</div>' + body;
  }

  /* ------------------------------------------------------------------ *
   * Rendering: lump sums reviewed
   * ------------------------------------------------------------------ */

  function renderLumpSums(audit) {
    var s = audit.meta.currencySymbol;
    var lumps = audit.lumpSums || [];
    var total = audit.reconciliation ? audit.reconciliation.lumpSumTotal : 0;
    var body;
    if (!lumps.length) {
      body = '<div class="empty-state">' +
        '<span class="empty-icon">' + icon('check') + '</span>' +
        '<div><strong>No lump-sum lines were identified.</strong><span>Item/LS, Provisional Sum, Prime Cost/PC Sum, contingency, allowance, client-supplied and carting-away lump-sum lines are listed here separately when present.</span></div>' +
      '</div>';
    } else {
      var rows = lumps.map(function (item) {
        return '<tr>' +
          '<td class="cell-line">' + item.lineNumber + '</td>' +
          '<td>' + esc(item.sectionKey ? item.section : '\u2014') + '</td>' +
          '<td class="cell-item">' + esc(item.item) + '</td>' +
          '<td class="num">' + esc(money(item.amount, s)) + '</td>' +
          '<td class="cell-status"><span class="badge badge-info">Lump sum reviewed</span> <span class="cell-note">' + esc(item.reasonText) + '</span></td>' +
        '</tr>';
      }).join('');
      body = '<p class="dup-note">' + icon('info') + '<span>Lump-sum lines are reviewed separately as lump sums. They are not flagged for missing quantity/rate or arithmetic; their stated amounts are included in the totals.</span></p>' +
        '<div class="table-wrap" tabindex="0" role="region" aria-label="Lump sums reviewed">' +
          '<table class="data-table">' +
            '<thead><tr><th>Line</th><th>Section</th><th>Item</th><th class="num">Stated amount</th><th>Status</th></tr></thead>' +
            '<tbody>' + rows + '</tbody>' +
          '</table>' +
        '</div>' +
        '<p class="table-scroll-hint">' + lumps.length + ' lump sum' + (lumps.length === 1 ? '' : 's') +
          ' reviewed, totalling <strong>' + esc(money(total, s)) + '</strong>. Scroll the table sideways to see every column.</p>';
    }

    el.lumpSums.innerHTML =
      '<div class="section-head">' +
        '<div>' +
          '<div class="section-title-row"><h2 id="lump-sums-heading">Lump sums reviewed</h2><span class="count-pill ' + (lumps.length ? '' : 'is-ok') + '">' + lumps.length + '</span></div>' +
          '<p class="section-sub">Lump-sum lines are tracked separately and never flagged for missing quantity/rate or arithmetic. Their stated amounts stay in the totals.</p>' +
        '</div>' +
      '</div>' + body;
  }

  /* ------------------------------------------------------------------ *
   * Rendering: client-safe summary
   * ------------------------------------------------------------------ */

  function renderClientSummary(audit) {
    if (!el.clientSummaryBody) return;
    var m = E.buildClientSummaryModel(audit);

    var arithmeticDetails = m.arithmetic.details.length
      ? '<ul class="client-list">' + m.arithmetic.details.map(function (detail) {
          return '<li>' + esc(detail) + '</li>';
        }).join('') + '</ul>'
      : '';
    var lumpNote = m.arithmetic.lumpSumsNote
      ? '<p class="client-note">' + esc(m.arithmetic.lumpSumsNote) + '</p>'
      : '';

    var duplicateItems = m.duplicates.items.length
      ? '<ul class="client-list">' + m.duplicates.items.map(function (item) {
          return '<li><strong>' + esc(item.title) + '</strong><br>' + esc(item.text) + ' <span class="client-status">' + esc(item.status) + '</span></li>';
        }).join('') + '</ul>'
      : '<p class="client-empty">' + esc(m.duplicates.noneText) + '</p>';

    var missingItems = m.missingItems.items.length
      ? '<ul class="client-list">' + m.missingItems.items.map(function (item) {
          return '<li><strong>' + esc(item.title) + '</strong> <span class="client-status">' + esc(item.statusLabel) + '</span><br>' + esc(item.context) + '</li>';
        }).join('') + '</ul>'
      : '<p class="client-empty">' + esc(m.missingItems.noneText) + '</p>';

    var totalRows = m.totals.rows.slice();
    if (m.totals.provisionalRow) totalRows.push(m.totals.provisionalRow);
    var totalsHtml = '<dl class="client-totals">' + totalRows.map(function (row) {
      return '<div><dt>' + esc(row.label) + '</dt><dd>' + esc(row.value) + '</dd></div>';
    }).join('') + '</dl>' +
      (m.totals.note ? '<p class="client-note">' + esc(m.totals.note) + '</p>' : '');

    el.clientSummaryBody.innerHTML =
      '<div class="client-summary-card client-summary--' + esc(m.overall.tone) + '">' +
        '<div class="client-summary-overall">' +
          '<span class="client-summary-kicker">In short</span>' +
          '<p>' + esc(m.overall.sentence) + '</p>' +
        '</div>' +
        '<div class="client-summary-grid">' +
          '<article class="client-summary-block">' +
            '<h3>Arithmetic</h3>' +
            '<p class="client-headline">' + esc(m.arithmetic.headline) + '</p>' +
            arithmeticDetails + lumpNote +
          '</article>' +
          '<article class="client-summary-block">' +
            '<h3>Duplicates</h3>' +
            '<p class="client-headline">' + esc(m.duplicates.headline) + '</p>' +
            duplicateItems +
          '</article>' +
          '<article class="client-summary-block">' +
            '<h3>Missing items checked</h3>' +
            '<p class="client-headline">' + esc(m.missingItems.headline) + '</p>' +
            '<p class="client-note">' + esc(m.missingItems.wording) + '</p>' +
            missingItems +
          '</article>' +
          '<article class="client-summary-block">' +
            '<h3>Totals</h3>' +
            totalsHtml +
          '</article>' +
        '</div>' +
        '<div class="client-summary-foot">' +
          '<p><strong>Rate check:</strong> ' + esc(m.rateCheck.text) + '</p>' +
          '<p class="client-confidentiality">' + icon('lock') + '<span><strong>Confidentiality:</strong> ' + esc(m.confidentiality) + '</span></p>' +
          '<p class="client-disclaimer">' + esc(m.disclaimer) + '</p>' +
        '</div>' +
      '</div>';
  }

  /* ------------------------------------------------------------------ *
   * Rendering: checklist
   * ------------------------------------------------------------------ */

  function renderChecklist(audit) {
    var items = audit.checklist;
    var body;
    if (!items.length) {
      body = '<div class="empty-state">' +
        '<span class="empty-icon">' + icon('check') + '</span>' +
        '<div><strong>No contextual checklist prompts were triggered.</strong><span>Nothing in the item descriptions matched the checklist contexts.</span></div>' +
      '</div>';
    } else {
      body = '<div class="checklist-grid">' + items.map(function (item) {
        var options = CHECKLIST_OPTIONS.map(function (option) {
          var value = option[0];
          var label = option[1];
          var checked = item.status === value ? ' checked' : '';
          return '<label class="seg-option">' +
            '<input type="radio" name="checklist-' + esc(item.key) + '" value="' + esc(value) + '" data-checklist-key="' + esc(item.key) + '"' + checked + '>' +
            '<span>' + esc(label) + '</span>' +
          '</label>';
        }).join('');
        return '<article class="checklist-card">' +
          '<div class="checklist-head">' +
            '<span class="badge badge-warn">Checklist prompt</span>' +
            '<h3>' + esc(item.title) + '</h3>' +
          '</div>' +
          '<p class="checklist-context">' + esc(item.context) + '</p>' +
          '<p class="checklist-wording">' + esc(item.wording) + '</p>' +
          '<fieldset class="status-fieldset">' +
            '<legend>Mark your review status</legend>' +
            '<div class="segmented">' + options + '</div>' +
          '</fieldset>' +
          '<p class="checklist-foot">No quantity, rate or amount is added. Your mark is recorded in the report.</p>' +
        '</article>';
      }).join('') + '</div>';
    }

    el.checklist.innerHTML =
      '<div class="section-head">' +
        '<div>' +
          '<div class="section-title-row"><h2 id="checklist-heading">Missing-items checklist</h2><span class="count-pill ' + (items.length ? 'is-warn' : 'is-ok') + '">' + items.length + '</span></div>' +
          '<p class="section-sub">Contextual prompts only. They add no quantity, rate or amount and are not proof that an item is required.</p>' +
        '</div>' +
      '</div>' +
      '<div class="wording-callout"><strong>' + esc(E.CHECKLIST_WORDING) + '</strong><span>Mark each prompt as reviewed, required but absent, or not applicable. Nothing is added to your BOQ.</span></div>' +
      body;
  }

  /* ------------------------------------------------------------------ *
   * Rendering: rate check
   * ------------------------------------------------------------------ */

  function rateStatusBadge(benchmark) {
    if (benchmark.status === 'not-benchmarked') return '<span class="badge badge-neutral">Not benchmarked</span>';
    if (benchmark.status === 'within') return '<span class="badge badge-ok">Within threshold</span>';
    if (benchmark.status === 'outlier') {
      return '<span class="badge badge-outlier">Outlier \u00b7 ' + esc(benchmark.direction === 'above' ? 'above' : (benchmark.direction === 'below' ? 'below' : 'equal')) + '</span>';
    }
    return '<span class="badge badge-danger">Invalid reference</span>';
  }

  function renderRate(audit) {
    var s = audit.meta.currencySymbol;
    var ra = audit.rateAnalysis;
    var thresholdText = trimPercent(ra.thresholdPercent);

    var summary = '<div class="rate-summary">' +
      '<div class="rate-stat"><span>Threshold</span><strong>' + esc(thresholdText) + '</strong></div>' +
      '<div class="rate-stat"><span>Benchmarked</span><strong>' + ra.benchmarkedCount + ' of ' + audit.lines.length + '</strong></div>' +
      '<div class="rate-stat"><span>Outliers</span><strong>' + ra.outlierCount + '</strong></div>' +
      '<div class="rate-stat"><span>Not benchmarked</span><strong>' + ra.notBenchmarkedCount + '</strong></div>' +
    '</div>';

    var rule = '<p class="rate-rule">A line is flagged only when its BOQ rate is more than <strong>' + esc(thresholdText) +
      '</strong> above or below the reference rate you entered for that item and unit. BOQGuard supplies no market rates and never changes a BOQ rate.</p>';

    var invalidHtml = '';
    if (ra.invalidReferences.length) {
      invalidHtml = '<div class="alert alert-warn rejected-alert" role="alert"><strong>' + ra.invalidReferences.length +
        ' reference rate ' + (ra.invalidReferences.length === 1 ? 'entry could' : 'entries could') + ' not be read.</strong>' +
        'Those lines are not benchmarked until the reference rate is fixed.' +
        '<ul>' + ra.invalidReferences.map(function (item) {
          return '<li>Line ' + esc(item.lineNumber) + ' \u00b7 ' + esc(item.item) + ': ' + esc(item.reason) + '</li>';
        }).join('') + '</ul></div>';
    }

    var outliersHtml = '';
    if (ra.outliers.length) {
      outliersHtml = '<div class="finding-list">' + ra.outliers.map(function (f) {
        var varianceText = f.percentDifference === null ? 'n/a (reference is zero)' : signedPercent(f.percentDifference) + ' vs ' + thresholdText + ' threshold';
        return '<article class="finding-card finding-card--danger">' +
          '<div class="finding-head">' +
            '<div class="finding-title-wrap">' +
              '<div class="finding-badges"><span class="badge badge-outlier">Rate \u00b7 ' + esc(f.label) + '</span><span class="badge badge-neutral">Line ' + f.lineNumber + '</span>' +
                (f.sectionKey ? '<span class="badge badge-neutral">' + esc(f.section) + '</span>' : '') + '</div>' +
              '<h3 class="finding-title">Line ' + f.lineNumber + ' \u00b7 ' + esc(f.item) + '</h3>' +
              '<p class="finding-meta">Compared only with the reference rate you entered. The BOQ rate has not been changed.</p>' +
            '</div>' +
            '<div class="finding-risk">' +
              '<span class="risk-tag">Amount at risk</span>' +
              '<strong class="risk-amount">' + esc(money(f.amountAtRisk, s)) + '</strong>' +
              '<span class="risk-caption">Rate \u00b7 vs your reference</span>' +
            '</div>' +
          '</div>' +
          '<div class="formula-grid">' +
            '<div class="formula-item"><span class="formula-label">BOQ rate</span><span class="formula-value">' + esc(money(f.rate, s)) + ' / ' + esc(f.unit) + '</span></div>' +
            '<div class="formula-item"><span class="formula-label">Your reference rate</span><span class="formula-value">' + esc(money(f.referenceRate, s)) + ' / ' + esc(f.unit) + '</span></div>' +
            '<div class="formula-item"><span class="formula-label">Variance vs threshold</span><span class="formula-value formula-value--neg">' + esc(varianceText) + '</span></div>' +
            '<div class="formula-item"><span class="formula-label">Reference amount at BOQ quantity</span><span class="formula-value">' + esc(money(f.referenceAmount, s)) + '</span></div>' +
          '</div>' +
          '<p class="finding-note">At the BOQ quantity of <strong>' + esc(E.formatQuantity(f.quantity) + ' ' + f.unit) + '</strong>, the BOQ amount is <strong>' +
            esc(money(f.boqAmount, s)) + '</strong> versus <strong>' + esc(money(f.referenceAmount, s)) + '</strong> at your reference rate. BOQ rate left unchanged.</p>' +
        '</article>';
      }).join('') + '</div>';
    } else {
      var emptySub = ra.notBenchmarkedCount > 0
        ? ra.notBenchmarkedCount + ' line' + (ra.notBenchmarkedCount === 1 ? ' is' : 's are') + ' not benchmarked because no reference rate was entered.'
        : 'Every line item is within your threshold.';
      outliersHtml = '<div class="empty-state">' +
        '<span class="empty-icon">' + icon('check') + '</span>' +
        '<div><strong>No rate outliers against the reference rates entered.</strong><span>' + esc(emptySub) + '</span></div>' +
      '</div>';
    }

    var rows = audit.lines.map(function (line) {
      var b = line.rateBenchmark;
      var rowClass = '';
      if (b.status === 'outlier') rowClass = ' class="row-outlier"';
      else if (b.status === 'invalid-reference') rowClass = ' class="row-invalid"';
      var refText = b.referenceRate !== null ? money(b.referenceRate, s) : '\u2014';
      var varianceText = b.percentDifference !== null ? signedPercent(b.percentDifference) : '\u2014';
      var note = '';
      if (b.status === 'invalid-reference') note = '<span class="cell-note">Fix the reference rate above.</span>';
      if (b.status === 'outlier') note = '<span class="cell-note">At risk (rate): ' + esc(money(b.amountAtRisk, s)) + '</span>';
      return '<tr' + rowClass + '>' +
        '<td class="cell-line">' + line.lineNumber + '</td>' +
        '<td class="cell-item">' + esc(line.item) + '</td>' +
        '<td class="num">' + esc(E.formatQuantity(line.quantity) + ' ' + line.unit) + '</td>' +
        '<td class="num">' + esc(money(line.rate, s)) + '</td>' +
        '<td class="num">' + esc(refText) + '</td>' +
        '<td class="num">' + esc(varianceText) + '</td>' +
        '<td class="cell-status">' + rateStatusBadge(b) + note + '</td>' +
      '</tr>';
    }).join('');

    el.rateCheck.innerHTML =
      '<div class="section-head">' +
        '<div>' +
          '<div class="section-title-row"><h2 id="rate-heading">Rate outliers</h2><span class="count-pill ' + (ra.outlierCount ? 'is-danger' : 'is-ok') + '">' + ra.outlierCount + '</span></div>' +
          '<p class="section-sub">Benchmarked only against reference rates you enter. No reference rate means <strong>Not benchmarked</strong> \u2014 never an invented market rate.</p>' +
        '</div>' +
      '</div>' +
      summary + rule + invalidHtml + outliersHtml +
      '<div class="table-wrap" tabindex="0" role="region" aria-label="Rate benchmark status by line">' +
        '<table class="data-table">' +
          '<thead><tr><th>Line</th><th>Item</th><th class="num">Quantity</th><th class="num">BOQ rate</th><th class="num">Your reference</th><th class="num">Variance</th><th>Status</th></tr></thead>' +
          '<tbody>' + rows + '</tbody>' +
        '</table>' +
      '</div>' +
      '<p class="table-scroll-hint">Scroll the table sideways to see every column.</p>';
  }

  /* ------------------------------------------------------------------ *
   * Rendering: print-ready report
   * ------------------------------------------------------------------ */

  function checklistStatusTone(status) {
    if (status === 'reviewed') return 'is-ok';
    if (status === 'required-absent') return '';
    if (status === 'not-applicable') return 'is-neutral';
    return 'is-warn';
  }

  function renderReport(audit) {
    var d = audit.dashboard;
    var r = audit.reconciliation;
    var ra = audit.rateAnalysis;
    var s = audit.meta.currencySymbol;
    var dateText = E.formatReportDate(state.auditTime);
    var hasProvisional = r.provisionalCorrectedTotal !== null;
    var thresholdText = trimPercent(ra.thresholdPercent);
    var rejectedCount = audit.rejectedLines.length;
    var assumptionsNumber = rejectedCount ? 5 : 4;

    var metaItems = [
      ['Audit date', dateText],
      ['Currency', s],
      ['Input format', audit.meta.formatLabel],
      ['Line items analysed', String(d.lineItemsAnalysed) + (rejectedCount ? ' \u00b7 ' + rejectedCount + ' rejected' : '')],
      ['Sections detected', String(audit.sections ? audit.sections.length : 0)],
      ['Lump sums reviewed', String(d.lumpSumsReviewed || 0) + (d.lumpSumsReviewed ? ' \u00b7 ' + money(r.lumpSumTotal, s) : '')]
    ].map(function (pair) {
      return '<div class="report-meta-item"><span>' + esc(pair[0]) + '</span><strong>' + esc(pair[1]) + '</strong></div>';
    }).join('');

    var stats = [
      ['Line items analysed', String(d.lineItemsAnalysed), ''],
      ['Arithmetic errors', String(d.arithmeticErrors), d.arithmeticErrors ? 'is-danger' : ''],
      ['Duplicates', String(d.duplicates.total) + ' (' + d.duplicates.exact + ' exact \u00b7 ' + d.duplicates.possible + ' possible \u00b7 ' + d.duplicates.requiresReview + ' review)', d.duplicates.total ? 'is-warn' : ''],
      ['Grand-total discrepancy', d.grandTotalDiscrepancy.statedGrandTotalProvided ? String(d.grandTotalDiscrepancy.count) : 'Not assessed', d.grandTotalDiscrepancy.exists ? 'is-danger' : ''],
      ['Checklist warnings', String(d.checklistWarnings), d.checklistWarnings ? 'is-warn' : ''],
      ['Rate outliers', String(d.rateOutliers), d.rateOutliers ? 'is-danger' : ''],
      ['Rejected input lines', String(d.rejectedLines), d.rejectedLines ? 'is-danger' : ''],
      ['Rate coverage', d.rateBenchmarked + ' benchmarked \u00b7 ' + d.rateNotBenchmarked + ' not benchmarked', ''],
      ['Overall status', d.overallStatus.label, d.overallStatus.code === 'clear' ? '' : 'is-warn']
    ].map(function (item) {
      return '<div class="report-stat ' + item[2] + '"><span>' + esc(item[0]) + '</span><strong>' + esc(item[1]) + '</strong></div>';
    }).join('');

    var riskCards = [
      ['Arithmetic', d.amountAtRisk.arithmetic, 'amount at risk'],
      ['Duplicate', d.amountAtRisk.duplicate, 'if every duplicate finding is accidental'],
      ['Grand total', d.amountAtRisk.total, 'stated total vs line sum'],
      ['Rate', d.amountAtRisk.rate, 'against your reference rates']
    ].map(function (item) {
      return '<div class="report-risk"><span>' + esc(item[0]) + '</span><strong>' + esc(money(item[1], s)) + '</strong><small>' + esc(item[2]) + '</small></div>';
    }).join('');

    var reconRows = [];
    reconRows.push('<div class="report-recon-row">' +
      '<div class="report-recon-label"><strong>(a) Original stated grand total</strong><small>' +
      (r.hasStatedGrandTotal ? 'From the grand-total row at input line ' + r.statedGrandTotalLine : 'No grand-total row was provided') +
      '</small></div>' +
      '<div class="report-recon-value">' + esc(r.hasStatedGrandTotal ? money(r.statedGrandTotal, s) : 'Not provided') + '</div></div>');
    reconRows.push('<div class="report-recon-row">' +
      '<div class="report-recon-label"><strong>(b) Sum of stated line amounts</strong><small>Total of the stated amounts on all valid line items</small></div>' +
      '<div class="report-recon-value">' + esc(money(r.sumStatedLineAmounts, s)) + '</div></div>');
    reconRows.push('<div class="report-recon-row">' +
      '<div class="report-recon-label"><strong>(c) Corrected total using quantity \u00d7 rate</strong><small>Duplicates still included</small></div>' +
      '<div class="report-recon-value">' + esc(money(r.correctedTotal, s)) + '</div></div>');
    if (hasProvisional) {
      reconRows.push('<div class="report-recon-row is-provisional">' +
        '<div class="report-recon-label"><strong>(d) Provisional corrected total, excluding confirmed accidental duplicates</strong><small>' +
        r.confirmedDuplicateCount + ' confirmed accidental ' + (r.confirmedDuplicateCount === 1 ? 'duplicate' : 'duplicates') + ' \u00b7 ' + esc(money(r.confirmedDuplicateExclusion, s)) + ' excluded</small></div>' +
        '<div class="report-recon-value">' + esc(money(r.provisionalCorrectedTotal, s)) + '</div></div>');
    }

    var adjustmentsHtml = r.adjustments.length
      ? '<ul class="report-list">' + r.adjustments.map(function (item) { return '<li>' + esc(item.text) + '</li>'; }).join('') + '</ul>'
      : '<p class="report-empty">No adjustments were required.</p>';
    var notesHtml = r.notes.length
      ? '<ul class="report-list notes">' + r.notes.map(function (note) { return '<li>' + esc(note) + '</li>'; }).join('') + '</ul>'
      : '<p class="report-empty">No reconciliation notes.</p>';

    var arithmeticHtml;
    if (!audit.arithmeticFindings.length) {
      arithmeticHtml = '<p class="report-empty">No line arithmetic errors found.</p>';
    } else {
      arithmeticHtml = '<div class="report-table-wrap"><table class="report-table">' +
        '<thead><tr><th>Line</th><th>Item</th><th>Quantity \u00d7 rate</th><th class="num">Stated</th><th class="num">Calculated</th><th class="num">Difference</th><th class="num">Amount at risk (arithmetic)</th></tr></thead>' +
        '<tbody>' + audit.arithmeticFindings.map(function (f) {
          return '<tr>' +
            '<td>' + f.lineNumber + '</td>' +
            '<td class="strong">' + esc(f.item) + '</td>' +
            '<td>' + esc(E.formatQuantity(f.quantity) + ' ' + f.unit + ' \u00d7 ' + money(f.rate, s)) + '</td>' +
            '<td class="num">' + esc(money(f.statedAmount, s)) + '</td>' +
            '<td class="num">' + esc(money(f.calculatedAmount, s)) + '</td>' +
            '<td class="num">' + esc(signedMoney(f.difference, s)) + '<br><small>' + esc(f.label) + '</small></td>' +
            '<td class="num strong">' + esc(money(f.amountAtRisk, s)) + '</td>' +
          '</tr>';
        }).join('') + '</tbody></table></div>';
    }

    var duplicatesHtml;
    if (!audit.duplicateFindings.length) {
      duplicatesHtml = '<p class="report-empty">No duplicate indicators found.</p>';
    } else {
      duplicatesHtml = audit.duplicateFindings.map(function (f) {
        var tone = f.confidence === 'exact' ? '' : (f.confidence === 'possible' ? 'is-warn' : 'is-neutral');
        return '<div class="report-finding">' +
          '<div class="report-finding-head">' +
            '<strong>' + esc(f.confidenceLabel) + ' \u2014 lines ' + f.lineA + ' and ' + f.lineB + '</strong>' +
            '<span class="report-finding-tag ' + tone + '">' + (f.confirmed ? 'Confirmed accidental' : 'Not confirmed') + '</span>' +
          '</div>' +
          '<p><strong>Line ' + f.lineA + ':</strong> ' + esc(f.itemA + ' \u00b7 ' + E.formatQuantity(f.quantityA) + ' ' + f.unitA + ' \u00d7 ' + money(f.rateA, s) + ' \u00b7 stated ' + money(f.statedAmountA, s)) + '</p>' +
          '<p><strong>Line ' + f.lineB + ':</strong> ' + esc(f.itemB + ' \u00b7 ' + E.formatQuantity(f.quantityB) + ' ' + f.unitB + ' \u00d7 ' + money(f.rateB, s) + ' \u00b7 stated ' + money(f.statedAmountB, s)) + '</p>' +
          '<p>' + esc(f.reason) + '</p>' +
          '<p class="report-finding-sub">' + (f.confirmed
            ? 'Confirmed accidental duplicate \u2014 excluded from the provisional corrected total only.'
            : 'Not confirmed as accidental \u2014 not excluded from totals.') + '</p>' +
          '<p><strong>Amount at risk (duplicate, if accidental):</strong> ' + esc(money(f.amountAtRisk, s)) + ' \u2014 corrected value of line ' + f.lineB + '.</p>' +
        '</div>';
      }).join('');
    }

    var totalHtml;
    if (audit.totalFinding) {
      var tf = audit.totalFinding;
      totalHtml = '<div class="report-finding">' +
        '<div class="report-finding-head"><strong>Grand-total row at input line ' + tf.lineNumber + '</strong><span class="report-finding-tag">Discrepancy</span></div>' +
        '<p>Stated grand total <strong>' + esc(money(tf.statedGrandTotal, s)) + '</strong> vs sum of stated line amounts <strong>' + esc(money(tf.sumStatedLineAmounts, s)) + '</strong>.</p>' +
        '<p>Difference (stated \u2212 line sum): <strong>' + esc(signedMoney(tf.difference, s)) + '</strong> \u2014 ' + esc(tf.label.toLowerCase()) + '.</p>' +
        '<p><strong>Amount at risk (total):</strong> ' + esc(money(tf.amountAtRisk, s)) + '</p>' +
      '</div>';
    } else if (!r.hasStatedGrandTotal) {
      totalHtml = '<p class="report-empty">Not assessed: no grand-total row was provided in the pasted BOQ.</p>';
    } else {
      totalHtml = '<p class="report-empty">The stated grand total agrees with the sum of stated line amounts.</p>';
    }

    var checklistHtml;
    if (!audit.checklist.length) {
      checklistHtml = '<p class="report-empty">No contextual checklist prompts were triggered.</p>';
    } else {
      checklistHtml = audit.checklist.map(function (item) {
        return '<div class="report-finding">' +
          '<div class="report-finding-head"><strong>' + esc(item.title) + '</strong><span class="report-finding-tag ' + checklistStatusTone(item.status) + '">' + esc(item.statusLabel) + '</span></div>' +
          '<p>' + esc(item.context) + '</p>' +
          '<p class="report-finding-sub">' + esc(item.wording) + ' No quantity, rate or amount added.</p>' +
        '</div>';
      }).join('');
    }

    var rateHtml = '<p class="report-note">Threshold: a rate is an outlier only when it is more than <strong>' + esc(thresholdText) +
      '</strong> above or below the reference rate you entered. BOQ rates are never changed.</p>';
    if (!ra.outliers.length) {
      rateHtml += '<p class="report-empty">No rate outliers against the reference rates entered.</p>';
    } else {
      rateHtml += ra.outliers.map(function (f) {
        return '<div class="report-finding">' +
          '<div class="report-finding-head"><strong>Line ' + f.lineNumber + ' \u00b7 ' + esc(f.item) + '</strong><span class="report-finding-tag">' + esc(f.label) + '</span></div>' +
          '<p>BOQ rate <strong>' + esc(money(f.rate, s)) + '</strong> vs your reference <strong>' + esc(money(f.referenceRate, s)) + '</strong> \u00b7 ' +
            esc(f.percentDifference === null ? 'variance n/a (reference is zero)' : signedPercent(f.percentDifference) + ' (threshold ' + thresholdText + ')') + '</p>' +
          '<p><strong>Amount at risk (rate):</strong> ' + esc(money(f.amountAtRisk, s)) + ' \u00b7 BOQ rate left unchanged.</p>' +
        '</div>';
      }).join('');
    }
    var notBenchmarkedLines = audit.lines.filter(function (line) { return line.rateBenchmark.status === 'not-benchmarked'; }).map(function (line) { return line.lineNumber; });
    var withinLines = audit.lines.filter(function (line) { return line.rateBenchmark.status === 'within'; }).map(function (line) { return line.lineNumber; });
    rateHtml += '<p class="report-note">Not benchmarked: ' + notBenchmarkedLines.length + ' of ' + audit.lines.length + ' line items' +
      (notBenchmarkedLines.length ? ' (line' + (notBenchmarkedLines.length === 1 ? ' ' : 's ') + esc(lineNumberList(notBenchmarkedLines)) + ')' : '') +
      '. Within threshold: ' + withinLines.length + (withinLines.length ? ' (line' + (withinLines.length === 1 ? ' ' : 's ') + esc(lineNumberList(withinLines)) + ')' : '') + '.' +
      (ra.invalidReferenceCount ? ' Invalid reference entries: ' + ra.invalidReferenceCount + '.' : '') + '</p>';
    if (ra.invalidReferences.length) {
      rateHtml += ra.invalidReferences.map(function (item) {
        return '<div class="report-finding">' +
          '<div class="report-finding-head"><strong>Line ' + item.lineNumber + ' \u00b7 ' + esc(item.item) + '</strong><span class="report-finding-tag">Invalid reference</span></div>' +
          '<p>' + esc(item.reason) + '</p>' +
        '</div>';
      }).join('');
    }

    var lumpSums = audit.lumpSums || [];
    var lumpSumsHtml;
    if (!lumpSums.length) {
      lumpSumsHtml = '<p class="report-empty">No lump-sum lines were identified.</p>';
    } else {
      lumpSumsHtml = '<p class="report-note">Listed separately as lump sums reviewed. They are not checked for missing quantity/rate or arithmetic; stated amounts are included in totals.</p>' +
        '<div class="report-table-wrap"><table class="report-table">' +
          '<thead><tr><th>Line</th><th>Section</th><th>Item</th><th class="num">Stated amount</th><th>Status</th></tr></thead>' +
          '<tbody>' + lumpSums.map(function (item) {
            return '<tr>' +
              '<td>' + item.lineNumber + '</td>' +
              '<td>' + esc(item.sectionKey ? item.section : '\u2014') + '</td>' +
              '<td class="strong">' + esc(item.item) + '</td>' +
              '<td class="num strong">' + esc(money(item.amount, s)) + '</td>' +
              '<td>Lump sum reviewed \u00b7 ' + esc(item.reasonText) + '</td>' +
            '</tr>';
          }).join('') + '</tbody>' +
        '</table></div>' +
        '<p class="report-note">' + lumpSums.length + ' lump sum' + (lumpSums.length === 1 ? '' : 's') +
          ' reviewed, totalling <strong>' + esc(money(r.lumpSumTotal, s)) + '</strong>.</p>';
    }

    var rejectedHtml = '';
    if (rejectedCount) {
      rejectedHtml = '<div class="report-block">' +
        '<h3 class="report-block-title">4. Rejected input lines <small>' + rejectedCount + '</small></h3>' +
        '<p class="report-note">These lines were not included in totals, findings or counts. The remaining valid lines were still checked.</p>' +
        '<ul class="report-list">' + audit.rejectedLines.map(function (line) {
          return '<li><strong>Line ' + esc(line.lineNumber) + ':</strong> ' + esc(line.reason) + ' <span class="report-finding-sub">[raw: ' + esc(line.raw) + ']</span></li>';
        }).join('') + '</ul>' +
      '</div>';
    }

    var assumptionsHtml = '<ul class="report-assumptions">' + E.ASSUMPTIONS.map(function (note) {
      return '<li>' + esc(note) + '</li>';
    }).join('') + '</ul>';

    el.reportBody.innerHTML = '<div class="report-paper" id="report-paper">' +
      '<div class="report-top">' +
        '<div class="report-brand"><span class="brand-mark">' + icon('logo') + '</span><span class="brand-text">BOQ<span>Guard</span></span></div>' +
        '<div class="report-doc-label"><strong>BOQ Audit Report</strong>Rules-based \u00b7 Not a certification</div>' +
      '</div>' +
      '<h2 class="report-title">' + esc(audit.meta.boqName) + '</h2>' +
      '<p class="report-subtitle">Automated bill of quantities quality-assurance report' + (state.isSample ? ' \u00b7 sample data with planted errors' : '') + '</p>' +
      '<div class="report-meta-grid">' + metaItems + '</div>' +

      '<div class="report-block">' +
        '<h3 class="report-block-title">1. Summary</h3>' +
        '<div class="report-status-box ' + (d.overallStatus.code === 'clear' ? 'is-clear' : (d.overallStatus.code === 'incomplete' ? 'is-incomplete' : '')) + '">' +
          '<span class="report-status-label">Overall status</span>' +
          '<p class="report-status-value">' + esc(d.overallStatus.label) + '</p>' +
          '<p>' + esc(d.overallStatus.detail) + '</p>' +
        '</div>' +
        '<div class="report-stats">' + stats + '</div>' +
        '<h4 class="report-subhead">Amounts at risk by category</h4>' +
        '<div class="report-risk-grid">' + riskCards + '</div>' +
        '<p class="report-note">' + esc(d.amountAtRisk.note) + '</p>' +
      '</div>' +

      '<div class="report-block">' +
        '<h3 class="report-block-title">2. Findings</h3>' +
        '<h4 class="report-subhead">2.1 Line arithmetic (' + audit.arithmeticFindings.length + ')</h4>' + arithmeticHtml +
        '<h4 class="report-subhead">2.2 Duplicates (' + audit.duplicateFindings.length + ')</h4>' + duplicatesHtml +
        '<h4 class="report-subhead">2.3 Grand-total discrepancy (' + d.grandTotalDiscrepancy.count + ')</h4>' + totalHtml +
        '<h4 class="report-subhead">2.4 Missing-items checklist (' + audit.checklist.length + ')</h4>' +
        '<p class="report-note">Wording for every prompt: <strong>' + esc(E.CHECKLIST_WORDING) + '</strong> Contextual prompts only; no quantity, rate or amount is added.</p>' + checklistHtml +
        '<h4 class="report-subhead">2.5 Rate outliers against your reference rates (' + ra.outlierCount + ')</h4>' + rateHtml +
        '<h4 class="report-subhead">2.6 Lump sums reviewed (' + lumpSums.length + ')</h4>' + lumpSumsHtml +
      '</div>' +

      '<div class="report-block">' +
        '<h3 class="report-block-title">3. Reconciliation</h3>' +
        '<div class="report-recon">' + reconRows.join('') + '</div>' +
        '<h4 class="report-subhead">Adjustments (one line each)</h4>' + adjustmentsHtml +
        '<h4 class="report-subhead">Reconciliation notes</h4>' + notesHtml +
      '</div>' +

      rejectedHtml +

      '<div class="report-block">' +
        '<h3 class="report-block-title">' + assumptionsNumber + '. Assumptions &amp; limitations</h3>' +
        assumptionsHtml +
      '</div>' +

      '<div class="report-disclaimer">' +
        '<strong>Not a professional certification</strong>' +
        'This report is an automated, rules-based check of the pasted data. It does not certify the BOQ, its value or its completeness, and it is not a replacement for review by a qualified quantity surveyor or engineer. Verify every finding against the drawings, specifications and contract documents.' +
      '</div>' +
      '<div class="report-footer">' +
        '<span>Generated by BOQGuard v' + esc(E.VERSION) + ' \u00b7 ' + esc(dateText) + '</span>' +
        '<span>Automated rules-based audit \u2014 not a professional certification.</span>' +
      '</div>' +
    '</div>';
  }

  function markInvalidReferenceInputs(audit) {
    var invalid = new Map();
    audit.rateAnalysis.invalidReferences.forEach(function (item) {
      invalid.set(item.referenceKey, item.reason);
    });
    var inputs = el.refRows.querySelectorAll('input[data-ref-key]');
    for (var i = 0; i < inputs.length; i++) {
      var key = inputs[i].getAttribute('data-ref-key');
      if (invalid.has(key)) {
        inputs[i].classList.add('is-invalid');
        inputs[i].setAttribute('aria-invalid', 'true');
        inputs[i].title = invalid.get(key);
      } else {
        inputs[i].classList.remove('is-invalid');
        inputs[i].removeAttribute('aria-invalid');
        inputs[i].removeAttribute('title');
      }
    }
  }

  function renderAll(audit) {
    renderMeta(audit);
    renderDashboard(audit);
    renderRejected(audit);
    updateNavCounts(audit);
    renderReconciliation(audit);
    renderArithmetic(audit);
    renderDuplicates(audit);
    renderLumpSums(audit);
    renderChecklist(audit);
    renderRate(audit);
    renderClientSummary(audit);
    renderReport(audit);
    markInvalidReferenceInputs(audit);
  }

  /* ------------------------------------------------------------------ *
   * Report actions
   * ------------------------------------------------------------------ */

  function copyTextFallback(text) {
    var proxy = document.createElement('textarea');
    proxy.value = text;
    proxy.setAttribute('readonly', '');
    proxy.className = 'clipboard-proxy';
    document.body.appendChild(proxy);
    proxy.select();
    var ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (err) {
      ok = false;
    }
    document.body.removeChild(proxy);
    return ok;
  }

  async function copyPlainText(text, successMessage) {
    var ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch (err) {
      ok = false;
    }
    if (!ok) ok = copyTextFallback(text);
    if (ok) showToast(successMessage);
    else showToast('Copy failed \u2014 your browser blocked clipboard access.', true);
  }

  async function copyReport() {
    if (!state.audit) return;
    var text = E.buildPlainTextReport(state.audit, { reportDate: state.auditTime });
    await copyPlainText(text, 'Audit report copied as plain text.');
  }

  async function copyClientSummary() {
    if (!state.audit) return;
    var text = E.buildClientSummary(state.audit, { reportDate: state.auditTime });
    await copyPlainText(text, 'Client summary copied as plain text.');
  }

  function downloadCsv() {
    if (!state.audit) return;
    try {
      var csv = E.buildAnnotatedCSV(state.audit);
      var blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var link = document.createElement('a');
      link.href = url;
      link.download = slugify(state.audit.meta.boqName) + '-boqguard-annotated.csv';
      link.className = 'clipboard-proxy';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(function () { URL.revokeObjectURL(url); }, 1200);
      showToast('Annotated CSV downloaded.');
    } catch (err) {
      showToast('The CSV could not be downloaded.', true);
    }
  }

  function printReport() {
    if (!state.audit) return;
    var previousTitle = document.title;
    document.title = state.audit.meta.boqName + ' \u2014 BOQGuard Audit Report';
    var restored = false;
    function restore() {
      if (restored) return;
      restored = true;
      document.title = previousTitle;
      window.removeEventListener('afterprint', restore);
    }
    window.addEventListener('afterprint', restore);
    window.print();
    window.setTimeout(restore, 1500);
  }

  /* ------------------------------------------------------------------ *
   * Event wiring
   * ------------------------------------------------------------------ */

  function bindEvents() {
    el.form.addEventListener('submit', function (event) {
      event.preventDefault();
      runAudit({ scroll: true });
    });

    var sampleButtons = document.querySelectorAll('[data-load-sample]');
    for (var i = 0; i < sampleButtons.length; i++) {
      sampleButtons[i].addEventListener('click', loadSample);
    }

    el.clearBtn.addEventListener('click', clearAll);

    el.boq.addEventListener('input', function () {
      if (state.isSample) {
        state.isSample = false;
        el.sampleBanner.hidden = true;
      }
      // Confirmations and checklist marks apply to the lines the user reviewed.
      // Once the BOQ text changes, reset them so an old exclusion never carries over
      // to a different duplicate that happens to reuse the same line numbers.
      state.confirmed.clear();
      state.checklist = {};
      updateCharCount();
      scheduleReferenceUpdate();
      if (state.hasRun) scheduleLiveAudit(null);
    });

    el.boqName.addEventListener('input', function () {
      if (state.hasRun) scheduleLiveAudit(null);
    });

    el.currency.addEventListener('input', function () {
      updateRefCurrencyLabels();
      if (state.hasRun) scheduleLiveAudit(null);
    });

    el.currency.addEventListener('blur', function () {
      if (!String(el.currency.value || '').trim()) {
        el.currency.value = E.DEFAULT_CURRENCY;
        updateRefCurrencyLabels();
        if (state.hasRun) scheduleLiveAudit(null);
      }
    });

    el.threshold.addEventListener('input', function () {
      validateThresholdField();
      if (state.hasRun) scheduleLiveAudit(null);
    });

    el.refRows.addEventListener('input', function (event) {
      var target = event.target;
      if (!target || !target.matches || !target.matches('input[data-ref-key]')) return;
      var key = target.getAttribute('data-ref-key');
      state.refs[key] = target.value;
      target.classList.remove('is-invalid');
      target.removeAttribute('aria-invalid');
      target.removeAttribute('title');
      updateRefSummary();
      if (state.hasRun) scheduleLiveAudit('input[data-ref-key="' + key.replace(/"/g, '\\"') + '"]');
    });

    el.duplicates.addEventListener('change', function (event) {
      var target = event.target;
      if (!target || !target.matches || !target.matches('input[data-confirm-duplicate]')) return;
      var id = target.getAttribute('data-confirm-duplicate');
      if (target.checked) state.confirmed.add(id);
      else state.confirmed.delete(id);
      if (state.hasRun) scheduleLiveAudit('input[data-confirm-duplicate="' + id + '"]');
    });

    el.checklist.addEventListener('change', function (event) {
      var target = event.target;
      if (!target || !target.matches || !target.matches('input[data-checklist-key]')) return;
      var key = target.getAttribute('data-checklist-key');
      state.checklist[key] = target.value;
      if (state.hasRun) {
        scheduleLiveAudit('input[data-checklist-key="' + key + '"][value="' + target.value + '"]');
      }
    });

    el.editBoqBtn.addEventListener('click', function () {
      scrollToWorkspace();
      window.setTimeout(function () {
        el.boq.focus({ preventScroll: true });
      }, prefersReducedMotion() ? 0 : 280);
    });

    el.printReportBtn.addEventListener('click', printReport);
    el.copyReportBtn.addEventListener('click', copyReport);
    el.copyClientSummaryBtn.addEventListener('click', copyClientSummary);
    el.downloadCsvBtn.addEventListener('click', downloadCsv);
  }

  function init() {
    el = {
      form: $('audit-form'),
      boq: $('boq-input'),
      boqName: $('boq-name'),
      currency: $('currency-symbol'),
      threshold: $('threshold-percent'),
      thresholdError: $('threshold-error'),
      charCount: $('char-count'),
      sampleBanner: $('sample-banner'),
      formError: $('form-error'),
      refRows: $('ref-rows'),
      refEmpty: $('ref-empty'),
      refCapNote: $('ref-cap-note'),
      refSummaryMeta: $('ref-summary-meta'),
      clearBtn: $('clear-btn'),
      workspace: $('workspace'),
      results: $('results'),
      resultsMeta: $('results-meta'),
      dashboard: $('dashboard'),
      rejectedAlert: $('rejected-alert'),
      reconciliation: $('reconciliation'),
      arithmetic: $('arithmetic'),
      duplicates: $('duplicates'),
      lumpSums: $('lump-sums'),
      checklist: $('checklist'),
      rateCheck: $('rate-check'),
      clientSummaryBody: $('client-summary-body'),
      reportBody: $('report-body'),
      editBoqBtn: $('edit-boq-btn'),
      printReportBtn: $('print-report-btn'),
      copyReportBtn: $('copy-report-btn'),
      copyClientSummaryBtn: $('copy-client-summary-btn'),
      downloadCsvBtn: $('download-csv-btn'),
      navReportLink: $('nav-report-link'),
      toast: $('toast'),
      navCountArithmetic: $('nav-count-arithmetic'),
      navCountDuplicates: $('nav-count-duplicates'),
      navCountLumpSums: $('nav-count-lump-sums'),
      navCountChecklist: $('nav-count-checklist'),
      navCountRate: $('nav-count-rate')
    };
    if (!el.form || !el.boq) return;
    bindEvents();
    updateCharCount();
    updateReferenceGroups();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
