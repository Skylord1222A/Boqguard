'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../lib/engine.js');

const N = '\u20A6';
const HEADER = 'item,quantity,unit,rate,amount';

function auditSample(extra) {
  return engine.auditBOQ(engine.SAMPLE_BOQ, Object.assign({ boqName: engine.SAMPLE_BOQ_NAME }, extra || {}));
}

test('sample BOQ finds every planted issue and the expected figures', () => {
  const r = auditSample();
  assert.equal(r.ok, true);
  assert.equal(r.error, null);
  assert.equal(r.meta.inputFormat, 'csv');
  assert.equal(r.meta.headerRowsSkipped, 1);
  assert.equal(r.meta.grandTotalRowCount, 1);
  assert.equal(r.meta.rejectedCount, 0);
  assert.equal(r.lines.length, 7);
  assert.equal(r.lumpSums.length, 0);
  assert.equal(r.sections.length, 0);
  assert.equal(r.dashboard.lumpSumsReviewed, 0);
  assert.deepEqual(r.lines.map((l) => l.lineNumber), [2, 3, 4, 5, 6, 7, 8]);

  // 1. Two arithmetic errors.
  assert.equal(r.dashboard.arithmeticErrors, 2);
  assert.equal(r.arithmeticFindings.length, 2);
  const cement = r.arithmeticFindings[0];
  assert.equal(cement.lineNumber, 2);
  assert.equal(cement.item, 'Cement 50kg bags');
  assert.equal(cement.calculatedAmount, 2280000);
  assert.equal(cement.statedAmount, 2052000);
  assert.equal(cement.difference, -228000);
  assert.equal(cement.absDifference, 228000);
  assert.equal(cement.direction, 'understated');
  assert.equal(cement.amountAtRisk, 228000);

  const granite = r.arithmeticFindings[1];
  assert.equal(granite.lineNumber, 4);
  assert.equal(granite.calculatedAmount, 728000);
  assert.equal(granite.statedAmount, 772800);
  assert.equal(granite.difference, 44800);
  assert.equal(granite.absDifference, 44800);
  assert.equal(granite.direction, 'overstated');
  assert.equal(granite.amountAtRisk, 44800);

  // 2. Three reconciliation figures; no fourth figure before confirmation.
  const rec = r.reconciliation;
  assert.equal(rec.statedGrandTotal, 4336800);
  assert.equal(rec.statedGrandTotalLine, 9);
  assert.equal(rec.sumStatedLineAmounts, 4436800);
  assert.equal(rec.correctedTotal, 4620000);
  assert.equal(rec.arithmeticAdjustment, 183200);
  assert.equal(rec.grandTotalVariance, -100000);
  assert.equal(rec.grandTotalDiscrepancy, true);
  assert.equal(rec.provisionalCorrectedTotal, null);
  assert.equal(rec.confirmedDuplicateCount, 0);
  assert.equal(rec.adjustments.length, 3);
  assert.match(rec.adjustments[0].text, /Line 2 .*2,052,000\.00.*2,280,000\.00.*add .*228,000\.00.*understated/);
  assert.match(rec.adjustments[1].text, /Line 4 .*772,800\.00.*728,000\.00.*subtract .*44,800\.00.*overstated/);
  assert.match(rec.adjustments[2].text, /Net arithmetic adjustment: \+.*183,200\.00/);
  assert.match(rec.grandTotalExplanation, /4,336,800\.00.*100,000\.00 lower.*4,436,800\.00/);
  assert.ok(rec.notes.some((note) => /not excluded from the corrected total/.test(note)));

  // 3. One exact duplicate, lines 3 and 8.
  assert.equal(r.dashboard.duplicates.total, 1);
  assert.deepEqual(r.dashboard.duplicates, { total: 1, exact: 1, possible: 0, requiresReview: 0 });
  assert.equal(r.duplicateFindings.length, 1);
  const dup = r.duplicateFindings[0];
  assert.equal(dup.id, 'dup-L3-L8');
  assert.equal(dup.confidence, 'exact');
  assert.equal(dup.lineA, 3);
  assert.equal(dup.lineB, 8);
  assert.equal(dup.confirmed, false);
  assert.equal(dup.amountAtRisk, 396000);

  // 4. Checklist flags DPM and nails, with no invented amounts.
  assert.deepEqual(r.checklist.map((item) => item.key), ['dpm', 'nails']);
  assert.deepEqual(r.checklist.map((item) => item.title), ['Damp-proof membrane (DPM)', 'Nails (for timber formwork)']);
  assert.equal(r.checklist[0].triggerLine, 5);
  assert.match(r.checklist[0].context, /BRC mesh/);
  assert.equal(r.checklist[1].triggerLine, 7);
  assert.match(r.checklist[1].context, /Formwork timber/);
  r.checklist.forEach((item) => {
    assert.equal(item.wording, 'Potentially overlooked - check if required by drawings/specifications.');
    assert.equal(item.status, 'unreviewed');
    assert.equal('quantity' in item, false);
    assert.equal('rate' in item, false);
    assert.equal('amount' in item, false);
  });
  assert.equal(r.dashboard.checklistWarnings, 2);

  // 5. No reference rates entered -> everything is Not benchmarked, no invented market rates.
  assert.equal(r.dashboard.rateOutliers, 0);
  assert.equal(r.rateAnalysis.outlierCount, 0);
  assert.equal(r.rateAnalysis.benchmarkedCount, 0);
  assert.equal(r.rateAnalysis.notBenchmarkedCount, 7);
  r.lines.forEach((line) => {
    assert.equal(line.rateBenchmark.status, 'not-benchmarked');
    assert.equal(line.rateBenchmark.statusLabel, 'Not benchmarked');
    assert.equal(line.rateBenchmark.referenceRate, null);
  });

  // Dashboard and category-separated amounts at risk.
  const d = r.dashboard;
  assert.equal(d.lineItemsAnalysed, 7);
  assert.equal(d.grandTotalDiscrepancy.count, 1);
  assert.equal(d.grandTotalDiscrepancy.amountAtRisk, 100000);
  assert.equal(d.rejectedLines, 0);
  assert.equal(d.overallStatus.code, 'review');
  assert.equal(d.overallStatus.label, 'Review required');
  assert.equal(d.amountAtRisk.arithmetic, 272800);
  assert.equal(d.amountAtRisk.duplicate, 396000);
  assert.equal(d.amountAtRisk.total, 100000);
  assert.equal(d.amountAtRisk.rate, 0);
  assert.equal('loss' in d.amountAtRisk, false);
  assert.equal('totalRisk' in d.amountAtRisk, false);
  assert.match(d.amountAtRisk.note, /never added together/i);
});

test('line arithmetic error is flagged with stated, calculated, difference and original line number', () => {
  const r = engine.auditBOQ([
    HEADER,
    'Cement 50kg bags,240,bags,9500,2052000',
    'Sharp sand,18,m3,22000,396000'
  ].join('\n'));
  assert.equal(r.ok, true);
  assert.equal(r.lines.length, 2);
  assert.equal(r.arithmeticFindings.length, 1);
  const f = r.arithmeticFindings[0];
  assert.equal(f.lineNumber, 2);
  assert.equal(f.statedAmount, 2052000);
  assert.equal(f.calculatedAmount, 2280000);
  assert.equal(f.difference, -228000);
  assert.equal(f.direction, 'understated');
  assert.equal(f.amountAtRisk, 228000);
  assert.equal(r.lines[1].lineNumber, 3);
  assert.equal(r.lines[1].arithmeticStatus, 'ok');
});

test('correct lines produce no arithmetic findings', () => {
  const r = engine.auditBOQ([
    HEADER,
    'Cement 50kg bags,240,bags,9500,2280000',
    'Sharp sand,18,m3,22000,396000',
    'Granite 3/4 inch,26,m3,28000,728000'
  ].join('\n'));
  assert.equal(r.ok, true);
  assert.equal(r.arithmeticFindings.length, 0);
  assert.equal(r.dashboard.arithmeticErrors, 0);
  r.lines.forEach((line) => {
    assert.equal(line.arithmeticStatus, 'ok');
    assert.equal(line.difference, 0);
    assert.equal(line.statedAmount, line.calculatedAmount);
  });
});

test('overstated line arithmetic is flagged separately from understated lines', () => {
  const r = engine.auditBOQ([
    HEADER,
    'Granite 3/4 inch,26,m3,28000,772800',
    'Cement 50kg bags,240,bags,9500,2052000'
  ].join('\n'));
  assert.equal(r.arithmeticFindings.length, 2);
  assert.equal(r.arithmeticFindings[0].direction, 'overstated');
  assert.equal(r.arithmeticFindings[0].difference, 44800);
  assert.equal(r.arithmeticFindings[0].amountAtRisk, 44800);
  assert.equal(r.arithmeticFindings[1].direction, 'understated');
  assert.equal(r.arithmeticFindings[1].difference, -228000);
  assert.equal(r.dashboard.amountAtRisk.arithmetic, 272800);
});

test('grand-total discrepancy compares the stated grand total with the sum of stated line amounts', () => {
  const r = engine.auditBOQ([
    HEADER,
    'Paint,10,litres,1500,15000',
    'Brush,2,pieces,2500,5000',
    'GRAND TOTAL,,,,19000'
  ].join('\n'));
  assert.equal(r.ok, true);
  assert.equal(r.reconciliation.sumStatedLineAmounts, 20000);
  assert.equal(r.reconciliation.statedGrandTotal, 19000);
  assert.equal(r.reconciliation.grandTotalVariance, -1000);
  assert.equal(r.reconciliation.grandTotalDiscrepancy, true);
  assert.equal(r.totalFinding.lineNumber, 4);
  assert.equal(r.totalFinding.amountAtRisk, 1000);
  assert.equal(r.totalFinding.direction, 'understated');
  assert.equal(r.dashboard.grandTotalDiscrepancy.count, 1);
  assert.equal(r.dashboard.grandTotalDiscrepancy.amountAtRisk, 1000);
  assert.match(r.reconciliation.grandTotalExplanation, /1,000\.00 lower/);
});

test('reconciliation keeps three figures separate and explains every adjustment in one line each', () => {
  const r = auditSample();
  const rec = r.reconciliation;
  assert.equal(rec.statedGrandTotal, 4336800);
  assert.equal(rec.sumStatedLineAmounts, 4436800);
  assert.equal(rec.correctedTotal, 4620000);
  assert.notEqual(rec.statedGrandTotal, rec.sumStatedLineAmounts);
  assert.notEqual(rec.sumStatedLineAmounts, rec.correctedTotal);
  assert.equal(rec.provisionalCorrectedTotal, null);
  assert.equal(rec.adjustments.filter((a) => a.type === 'arithmetic').length, 2);
  assert.equal(rec.adjustments.filter((a) => a.type === 'arithmetic-net').length, 1);
  rec.adjustments.forEach((item) => {
    assert.equal(typeof item.text, 'string');
    assert.equal(item.text.includes('\n'), false);
  });
});

test('provisional corrected total appears only after a duplicate is explicitly confirmed as accidental', () => {
  const base = auditSample();
  assert.equal(base.reconciliation.provisionalCorrectedTotal, null);

  const bogus = auditSample({ confirmedDuplicates: ['not-a-real-id'] });
  assert.equal(bogus.reconciliation.provisionalCorrectedTotal, null);
  assert.equal(bogus.reconciliation.confirmedDuplicateCount, 0);

  const confirmed = auditSample({ confirmedDuplicates: ['dup-L3-L8'] });
  assert.equal(confirmed.reconciliation.provisionalCorrectedTotal, 4224000);
  assert.equal(confirmed.reconciliation.confirmedDuplicateCount, 1);
  assert.equal(confirmed.reconciliation.confirmedDuplicateExclusion, 396000);
  assert.equal(confirmed.reconciliation.correctedTotal, 4620000);
  assert.equal(confirmed.reconciliation.sumStatedLineAmounts, 4436800);
  assert.equal(confirmed.duplicateFindings[0].confirmed, true);
  assert.equal(confirmed.duplicateFindings[0].amountAtRisk, 396000);
  assert.equal(confirmed.lines.length, 7);
  assert.ok(confirmed.reconciliation.adjustments.some((a) => a.type === 'confirmed-duplicate' && /line 8/.test(a.text) && /396,000\.00/.test(a.text)));
  assert.ok(confirmed.reconciliation.notes.some((n) => /Provisional corrected total: .*4,620,000\.00.*396,000\.00.*4,224,000\.00/.test(n)));

  const unconfirmedAgain = auditSample({ confirmedDuplicates: [] });
  assert.equal(unconfirmedAgain.reconciliation.provisionalCorrectedTotal, null);
});

test('only the explicitly confirmed duplicate is excluded when several duplicates exist', () => {
  const input = [
    HEADER,
    'Sharp sand,18,m3,22000,396000',
    'Sharp sand,18,m3,22000,396000',
    'BRC mesh,12,sheets,45000,540000',
    'BRC mesh,12,sheets,45000,540000',
    'GRAND TOTAL,,,,1872000'
  ].join('\n');
  const r = engine.auditBOQ(input, { confirmedDuplicates: ['dup-L2-L3'] });
  assert.equal(r.duplicateFindings.length, 2);
  assert.equal(r.duplicateFindings[0].confirmed, true);
  assert.equal(r.duplicateFindings[1].confirmed, false);
  assert.equal(r.reconciliation.correctedTotal, 1872000);
  assert.equal(r.reconciliation.provisionalCorrectedTotal, 1476000);
  assert.equal(r.reconciliation.confirmedDuplicateCount, 1);
  assert.equal(r.reconciliation.confirmedDuplicateExclusion, 396000);
});

test('duplicates are classified as exact, possible and requires-review, with both line numbers', () => {
  const r = engine.auditBOQ([
    HEADER,
    'Cement 50kg bags,10,bags,9500,95000',
    'cement 50 kg bags,10,bags,9500,95000',
    'Cement OPC 50kg bags,10,bags,9500,95000',
    'Cement 50kg bags,20,bags,9500,190000'
  ].join('\n'));
  assert.equal(r.ok, true);
  assert.equal(r.duplicateFindings.length, 3);
  const exact = r.duplicateFindings.find((f) => f.confidence === 'exact');
  const possible = r.duplicateFindings.find((f) => f.confidence === 'possible');
  const review = r.duplicateFindings.find((f) => f.confidence === 'requires-review');
  assert.ok(exact);
  assert.ok(possible);
  assert.ok(review);
  assert.deepEqual([exact.lineA, exact.lineB], [2, 3]);
  assert.deepEqual([possible.lineA, possible.lineB], [2, 4]);
  assert.deepEqual([review.lineA, review.lineB], [2, 5]);
  assert.match(exact.reason, /Same item, quantity, unit and rate/);
  assert.match(possible.reason, /Similar description and the same quantity and rate/);
  assert.match(review.reason, /quantity and\/or rate differ/);
  assert.equal(exact.confidenceLabel, 'Exact duplicate');
  assert.equal(possible.confidenceLabel, 'Possible duplicate');
  assert.equal(review.confidenceLabel, 'Requires review');
  // Never auto-removed.
  assert.equal(r.reconciliation.correctedTotal, 475000);
  assert.equal(r.reconciliation.provisionalCorrectedTotal, null);
  assert.equal(r.dashboard.duplicates.requiresReview, 1);
});

test('exact duplicates are classified as exact even when a vaguer earlier line is also similar', () => {
  const genericFirst = engine.auditBOQ([
    HEADER,
    'Cement,10,bags,9500,95000',
    'Cement 50kg bags,10,bags,9500,95000',
    'Cement 50kg bags,10,bags,9500,95000'
  ].join('\n'));
  assert.equal(genericFirst.duplicateFindings.length, 1);
  assert.equal(genericFirst.duplicateFindings[0].id, 'dup-L3-L4');
  assert.equal(genericFirst.duplicateFindings[0].confidence, 'exact');

  const possiblePlusExact = engine.auditBOQ([
    HEADER,
    'Cement 50kg bags,10,bags,9500,95000',
    'Cement OPC 50kg bags,10,bags,9500,95000',
    'Cement 50kg bags,10,bags,9500,95000'
  ].join('\n'));
  const possible = possiblePlusExact.duplicateFindings.find((f) => f.confidence === 'possible');
  const exact = possiblePlusExact.duplicateFindings.find((f) => f.confidence === 'exact');
  assert.ok(possible);
  assert.ok(exact);
  assert.deepEqual([possible.lineA, possible.lineB], [2, 3]);
  assert.deepEqual([exact.lineA, exact.lineB], [2, 4]);

  const triple = engine.auditBOQ([
    HEADER,
    'Sharp sand,18,m3,22000,396000',
    'Sharp sand,18,m3,22000,396000',
    'Sharp sand,18,m3,22000,396000'
  ].join('\n'));
  assert.deepEqual(triple.duplicateFindings.map((f) => [f.id, f.confidence]), [
    ['dup-L2-L3', 'exact'],
    ['dup-L2-L4', 'exact']
  ]);
  assert.equal(triple.dashboard.duplicates.exact, 2);
});

test('possible duplicate requires a similar description with matching quantity and rate', () => {
  const r = engine.auditBOQ([
    HEADER,
    'Cement 50kg bags,10,bags,9500,95000',
    'Cement OPC 50kg bags,10,bags,9500,95000'
  ].join('\n'));
  assert.equal(r.duplicateFindings.length, 1);
  assert.equal(r.duplicateFindings[0].confidence, 'possible');
});

test('exact duplicate follows item + quantity + unit + rate even when the stated amount differs', () => {
  const r = engine.auditBOQ([
    HEADER,
    'Cement 50kg bags,10,bags,9500,95000',
    'Cement 50kg bags,10,bags,9500,90000'
  ].join('\n'));
  assert.equal(r.duplicateFindings.length, 1);
  assert.equal(r.duplicateFindings[0].confidence, 'exact');
  assert.equal(r.duplicateFindings[0].amountAtRisk, 95000);
  assert.equal(r.reconciliation.provisionalCorrectedTotal, null);
  const confirmed = engine.auditBOQ([
    HEADER,
    'Cement 50kg bags,10,bags,9500,95000',
    'Cement 50kg bags,10,bags,9500,90000'
  ].join('\n'), { confirmedDuplicates: ['dup-L2-L3'] });
  // Duplicate at risk is the corrected value of the duplicate line (10 x 9,500), not its misstated amount.
  assert.equal(confirmed.reconciliation.confirmedDuplicateExclusion, 95000);
  assert.equal(confirmed.reconciliation.provisionalCorrectedTotal, 95000);
});

test('similarity is deterministic and does not pair unrelated descriptions or different granite sizes', () => {
  assert.equal(engine.areDescriptionsSimilar('Sharp sand', 'Sharp river sand'), true);
  assert.equal(engine.areDescriptionsSimilar('Supply and install sharp sand', 'Sharp sand'), true);
  assert.equal(engine.areDescriptionsSimilar('Timber formwork', 'Formwork timber'), true);
  assert.equal(engine.areDescriptionsSimilar('Granite 3/4 inch', 'Granite 1/2 inch'), false);
  assert.equal(engine.areDescriptionsSimilar('Sharp sand', 'Plaster sand'), false);
  assert.equal(engine.areDescriptionsSimilar('Binding wire', 'BRC mesh'), false);
  assert.equal(engine.areDescriptionsSimilar('Cement 50kg bags', 'Cement 42.5R 50kg bags'), true);
});

test('checklist is contextual, adds no amounts and supports all three review marks', () => {
  const r = auditSample({
    checklistStatuses: { dpm: 'required-absent', nails: 'not-applicable' }
  });
  assert.deepEqual(r.checklist.map((item) => item.key), ['dpm', 'nails']);
  assert.equal(r.checklist[0].status, 'required-absent');
  assert.equal(r.checklist[0].statusLabel, 'Required but absent');
  assert.equal(r.checklist[1].status, 'not-applicable');
  assert.equal(r.checklist[1].statusLabel, 'Not applicable');
  assert.equal(r.dashboard.checklistWarnings, 2);
  assert.equal(r.dashboard.checklistReviewed, 2);
  r.checklist.forEach((item) => {
    assert.equal(item.wording, engine.CHECKLIST_WORDING);
    assert.equal(item.wording, 'Potentially overlooked - check if required by drawings/specifications.');
    assert.equal('quantity' in item, false);
    assert.equal('rate' in item, false);
    assert.equal('amount' in item, false);
  });

  const reviewed = auditSample({ checklistStatuses: { dpm: 'reviewed', nails: 'unreviewed' } });
  assert.equal(reviewed.checklist[0].status, 'reviewed');
  assert.equal(reviewed.checklist[0].statusLabel, 'Reviewed');
  assert.equal(reviewed.checklist[1].status, 'unreviewed');

  const invalidMark = auditSample({ checklistStatuses: { dpm: 'looks-fine', nails: 123 } });
  assert.equal(invalidMark.checklist[0].status, 'unreviewed');
  assert.equal(invalidMark.checklist[1].status, 'unreviewed');
});

test('checklist triggers for concrete/slab, ground-floor slab, reinforcement and timber formwork contexts', () => {
  const concrete = engine.auditBOQ([
    HEADER,
    'Concrete slab,10,m3,50000,500000'
  ].join('\n'));
  assert.deepEqual(concrete.checklist.map((item) => item.key), ['reinforcement', 'formwork', 'brc-mesh']);

  const completeGroundFloor = engine.auditBOQ([
    HEADER,
    'Ground-floor slab,10,m3,50000,500000',
    'Reinforcement Y16,1,tonne,1200000,1200000',
    'Formwork,20,m2,5000,100000',
    'BRC mesh,5,sheets,45000,225000',
    'Binding wire,2,rolls,6500,13000'
  ].join('\n'));
  assert.deepEqual(completeGroundFloor.checklist.map((item) => item.key), ['dpm']);
  assert.match(completeGroundFloor.checklist[0].context, /Ground-floor slab/);

  const timber = engine.auditBOQ([
    HEADER,
    'Timber formwork,20,m2,5000,100000'
  ].join('\n'));
  assert.deepEqual(timber.checklist.map((item) => item.key), ['nails']);

  const reinforcement = engine.auditBOQ([
    HEADER,
    'Reinforcement Y16,1,tonne,1200000,1200000'
  ].join('\n'));
  assert.deepEqual(reinforcement.checklist.map((item) => item.key), ['binding-wire']);

  const dpmPresent = engine.auditBOQ([
    HEADER,
    'Ground-floor slab,10,m3,50000,500000',
    'DPM,50,m2,1500,75000',
    'Reinforcement Y16,1,tonne,1200000,1200000',
    'Formwork,20,m2,5000,100000',
    'BRC mesh,5,sheets,45000,225000',
    'Binding wire,2,rolls,6500,13000'
  ].join('\n'));
  assert.equal(dpmPresent.checklist.length, 0);

  const nailsPresent = engine.auditBOQ([
    HEADER,
    'Timber formwork,20,m2,5000,100000',
    'Nails,10,kg,1200,12000'
  ].join('\n'));
  assert.equal(nailsPresent.checklist.length, 0);
});

test('suspended slab with BRC mesh does not trigger the ground-floor DPM prompt', () => {
  const r = engine.auditBOQ([
    HEADER,
    'Suspended slab,10,m3,50000,500000',
    'BRC mesh,5,sheets,45000,225000',
    'Formwork,20,m2,5000,100000',
    'Binding wire,2,rolls,6500,13000'
  ].join('\n'));
  assert.equal(r.checklist.some((item) => item.key === 'dpm'), false);
});

test('rate outlier is flagged only against a user-entered reference rate and the BOQ rate is never changed', () => {
  const input = [
    HEADER,
    'Cement 50kg bags,10,bags,9500,95000',
    'Sharp sand,10,m3,22000,220000'
  ].join('\n');
  const r = engine.auditBOQ(input, {
    referenceRates: [{ item: 'Cement 50kg bags', unit: 'bags', rate: 8000 }],
    thresholdPercent: 10
  });
  assert.equal(r.ok, true);
  assert.equal(r.rateAnalysis.outlierCount, 1);
  assert.equal(r.rateAnalysis.benchmarkedCount, 1);
  assert.equal(r.rateAnalysis.notBenchmarkedCount, 1);
  const f = r.rateAnalysis.outliers[0];
  assert.equal(f.lineNumber, 2);
  assert.equal(f.rate, 9500);
  assert.equal(f.referenceRate, 8000);
  assert.equal(f.direction, 'above');
  assert.equal(f.absPercentDifference, 18.75);
  assert.equal(f.amountAtRisk, 15000);
  assert.equal(f.boqAmount, 95000);
  assert.equal(f.referenceAmount, 80000);
  assert.equal(f.thresholdPercent, 10);

  // The BOQ rate and line amount are left unchanged.
  assert.equal(r.lines[0].rate, 9500);
  assert.equal(r.lines[0].calculatedAmount, 95000);
  assert.equal(r.lines[0].rateBenchmark.status, 'outlier');
  // The line without a reference rate is Not benchmarked.
  assert.equal(r.lines[1].rateBenchmark.status, 'not-benchmarked');
  assert.equal(r.lines[1].rateBenchmark.statusLabel, 'Not benchmarked');
  assert.equal(r.dashboard.rateOutliers, 1);
  assert.equal(r.dashboard.rateBenchmarked, 1);
  assert.equal(r.dashboard.rateNotBenchmarked, 1);
  assert.equal(r.dashboard.amountAtRisk.rate, 15000);
});

test('rate outlier below a user reference is flagged as below and amount at risk uses BOQ quantity', () => {
  const r = engine.auditBOQ([
    HEADER,
    'Sharp sand,10,m3,8000,80000'
  ].join('\n'), {
    referenceRates: [{ item: 'Sharp sand', unit: 'm3', rate: 10000 }],
    thresholdPercent: 10
  });
  assert.equal(r.rateAnalysis.outlierCount, 1);
  const f = r.rateAnalysis.outliers[0];
  assert.equal(f.direction, 'below');
  assert.equal(f.absPercentDifference, 20);
  assert.equal(f.amountAtRisk, 20000);
  assert.equal(f.label, 'Below your reference');
});

test('threshold is editable and strictly exceeded before a rate is called an outlier', () => {
  const input = [HEADER, 'Cement,10,bags,11000,110000'].join('\n');
  const refs = [{ item: 'Cement', unit: 'bags', rate: 10000 }];
  const atBoundary = engine.auditBOQ(input, { referenceRates: refs, thresholdPercent: 10 });
  assert.equal(atBoundary.rateAnalysis.outlierCount, 0);
  assert.equal(atBoundary.lines[0].rateBenchmark.status, 'within');
  assert.equal(atBoundary.lines[0].rateBenchmark.percentDifference, 10);

  const lowerThreshold = engine.auditBOQ(input, { referenceRates: refs, thresholdPercent: 9.99 });
  assert.equal(lowerThreshold.rateAnalysis.outlierCount, 1);
  assert.equal(lowerThreshold.lines[0].rateBenchmark.status, 'outlier');
  assert.equal(lowerThreshold.rateAnalysis.outliers[0].amountAtRisk, 10000);

  const generous = engine.auditBOQ(input, { referenceRates: refs, thresholdPercent: 25 });
  assert.equal(generous.rateAnalysis.outlierCount, 0);

  const invalid = engine.auditBOQ(input, { referenceRates: refs, thresholdPercent: 'abc' });
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /threshold/i);
  const negative = engine.auditBOQ(input, { referenceRates: refs, thresholdPercent: -1 });
  assert.equal(negative.ok, false);
});

test('reference rates can be keyed by makeReferenceKey or by item alone', () => {
  const input = [HEADER, 'Cement 50kg bags,10,bags,9500,95000'].join('\n');
  const key = engine.makeReferenceKey('Cement 50kg bags', 'bags');
  assert.equal(key, 'cement 50 kg bags||bags');

  const byKey = engine.auditBOQ(input, {
    referenceRates: { [key]: N + '8,000.00' },
    thresholdPercent: 10
  });
  assert.equal(byKey.rateAnalysis.outlierCount, 1);
  assert.equal(byKey.rateAnalysis.outliers[0].referenceRate, 8000);

  const byItemOnly = engine.auditBOQ(input, {
    referenceRates: { 'Cement 50kg bags': '8,000' },
    thresholdPercent: 10
  });
  assert.equal(byItemOnly.rateAnalysis.outlierCount, 1);
  assert.equal(byItemOnly.rateAnalysis.outliers[0].referenceRate, 8000);
});

test('not benchmarked when no reference rate is entered, including partial reference coverage', () => {
  const noRefs = engine.auditBOQ([HEADER, 'Cement 50kg bags,10,bags,9500,95000'].join('\n'));
  assert.equal(noRefs.rateAnalysis.outlierCount, 0);
  assert.equal(noRefs.rateAnalysis.notBenchmarkedCount, 1);
  assert.equal(noRefs.rateAnalysis.benchmarkedCount, 0);
  assert.equal(noRefs.lines[0].rateBenchmark.statusLabel, 'Not benchmarked');
  assert.equal(noRefs.lines[0].rateBenchmark.referenceRate, null);
  assert.equal(noRefs.dashboard.amountAtRisk.rate, 0);

  const partial = engine.auditBOQ([
    HEADER,
    'Cement 50kg bags,10,bags,9500,95000',
    'Sharp sand,10,m3,22000,220000'
  ].join('\n'), {
    referenceRates: [{ item: 'Cement 50kg bags', unit: 'bags', rate: 9000 }],
    thresholdPercent: 10
  });
  assert.equal(partial.rateAnalysis.benchmarkedCount, 1);
  assert.equal(partial.rateAnalysis.notBenchmarkedCount, 1);
  assert.equal(partial.lines[1].rateBenchmark.statusLabel, 'Not benchmarked');
  assert.equal(partial.lines[0].rateBenchmark.status, 'within');
});

test('invalid reference rates are reported as invalid instead of falling back to an invented rate', () => {
  const r = engine.auditBOQ([HEADER, 'Cement 50kg bags,10,bags,9500,95000'].join('\n'), {
    referenceRates: [{ item: 'Cement 50kg bags', unit: 'bags', rate: 'about 8k' }],
    thresholdPercent: 10
  });
  assert.equal(r.ok, true);
  assert.equal(r.rateAnalysis.outlierCount, 0);
  assert.equal(r.rateAnalysis.invalidReferenceCount, 1);
  assert.equal(r.lines[0].rateBenchmark.status, 'invalid-reference');
  assert.equal(r.lines[0].rateBenchmark.referenceRate, null);
  assert.equal(r.dashboard.rateInvalidReferences, 1);
  assert.equal(r.dashboard.overallStatus.code, 'review');
  assert.match(r.rateAnalysis.invalidReferences[0].reason, /not a valid number/);
});

test('zero reference rates are handled without division errors', () => {
  const zeroBoth = engine.auditBOQ([HEADER, 'Sample,2,pcs,0,0'].join('\n'), {
    referenceRates: [{ item: 'Sample', unit: 'pcs', rate: 0 }],
    thresholdPercent: 10
  });
  assert.equal(zeroBoth.lines[0].rateBenchmark.status, 'within');
  assert.equal(zeroBoth.lines[0].rateBenchmark.percentDifference, 0);

  const zeroRef = engine.auditBOQ([HEADER, 'Sample,2,pcs,500,1000'].join('\n'), {
    referenceRates: [{ item: 'Sample', unit: 'pcs', rate: 0 }],
    thresholdPercent: 10
  });
  assert.equal(zeroRef.lines[0].rateBenchmark.status, 'outlier');
  assert.equal(zeroRef.lines[0].rateBenchmark.percentDifference, null);
  assert.equal(zeroRef.rateAnalysis.outliers[0].amountAtRisk, 1000);
});

test('quoted CSV descriptions containing commas and escaped quotes parse correctly', () => {
  const input = [
    HEADER,
    '"Cement, OPC 42.5R (50kg)",10,bags,"9,500.00","' + N + '95,000.00"',
    '"Cement ""Grade 42.5"", 50kg",2,bags,1000,2000',
    '"Sharp sand, washed", 18, m3, 22000, 396000'
  ].join('\n');
  const r = engine.auditBOQ(input);
  assert.equal(r.ok, true);
  assert.equal(r.rejectedLines.length, 0);
  assert.equal(r.lines.length, 3);
  assert.equal(r.lines[0].item, 'Cement, OPC 42.5R (50kg)');
  assert.equal(r.lines[0].rate, 9500);
  assert.equal(r.lines[0].statedAmount, 95000);
  assert.equal(r.lines[0].calculatedAmount, 95000);
  assert.equal(r.lines[0].arithmeticStatus, 'ok');
  assert.equal(r.lines[1].item, 'Cement "Grade 42.5", 50kg');
  assert.equal(r.lines[2].item, 'Sharp sand, washed');
  assert.equal(r.lines[2].statedAmount, 396000);
  assert.equal(r.arithmeticFindings.length, 0);
});

test('TSV input is detected and audited', () => {
  const input = [
    'item\tquantity\tunit\trate\tamount',
    'Cement 50kg bags\t240\tbags\t9500\t2280000',
    'Sharp sand\t18.5\tm3\t22000\t407000'
  ].join('\n');
  const r = engine.auditBOQ(input);
  assert.equal(r.ok, true);
  assert.equal(r.meta.inputFormat, 'tsv');
  assert.equal(r.meta.formatLabel, 'TSV (tab-separated)');
  assert.equal(r.rejectedLines.length, 0);
  assert.equal(r.lines.length, 2);
  assert.equal(r.lines[0].item, 'Cement 50kg bags');
  assert.equal(r.lines[1].quantity, 18.5);
  assert.equal(r.lines[1].calculatedAmount, 407000);
  assert.equal(r.arithmeticFindings.length, 0);
});

test('delimiter detection prefers the delimiter that produces valid five-column rows', () => {
  const tsv = [
    'item\tquantity\tunit\trate\tamount',
    'Cement, OPC, 42.5R, 50kg, bag, note\t10\tbags\t9500\t95000',
    'Sharp sand, washed, dry, fine, clean, bagged\t10\tm3\t22000\t220000',
    'Granite, 3/4 inch, crushed, washed, clean, graded\t10\tm3\t28000\t280000',
    'BRC mesh, square, 6mm, galvanised, sheets, bundle\t10\tsheets\t45000\t450000',
    'Binding wire, black, annealed, 1.5mm, roll, coil\t10\trolls\t6500\t65000'
  ].join('\n');
  const tabResult = engine.auditBOQ(tsv);
  assert.equal(tabResult.ok, true);
  assert.equal(tabResult.meta.inputFormat, 'tsv');
  assert.equal(tabResult.rejectedLines.length, 0);
  assert.equal(tabResult.lines.length, 5);
  assert.equal(tabResult.lines[0].item, 'Cement, OPC, 42.5R, 50kg, bag, note');
  assert.equal(tabResult.lines[0].calculatedAmount, 95000);

  const csvWithPipes = [
    HEADER,
    'Cement | OPC | 42.5R | 50kg | bag | note,10,bags,9500,95000',
    'Sharp sand | washed | dry | fine | clean | bagged,10,m3,22000,220000',
    'Granite | 3/4 inch | crushed | washed | clean | graded,10,m3,28000,280000',
    'BRC mesh | square | 6mm | galvanised | sheets | bundle,10,sheets,45000,450000',
    'Binding wire | black | annealed | 1.5mm | roll | coil,10,rolls,6500,65000'
  ].join('\n');
  const csvResult = engine.auditBOQ(csvWithPipes);
  assert.equal(csvResult.ok, true);
  assert.equal(csvResult.meta.inputFormat, 'csv');
  assert.equal(csvResult.rejectedLines.length, 0);
  assert.equal(csvResult.lines.length, 5);
  assert.equal(csvResult.lines[0].item, 'Cement | OPC | 42.5R | 50kg | bag | note');
  assert.equal(csvResult.lines[4].calculatedAmount, 65000);
});

test('pipe-separated input is detected and audited', () => {
  const input = [
    'item|quantity|unit|rate|amount',
    'Cement 50kg bags|240|bags|9500|2280000',
    'Sharp sand|18|m3|22000|396000',
    'GRAND TOTAL||||2640000'
  ].join('\n');
  const r = engine.auditBOQ(input);
  assert.equal(r.ok, true);
  assert.equal(r.meta.inputFormat, 'pipe');
  assert.equal(r.meta.formatLabel, 'Pipe-separated (|)');
  assert.equal(r.rejectedLines.length, 0);
  assert.equal(r.lines.length, 2);
  assert.equal(r.lines[0].item, 'Cement 50kg bags');
  assert.equal(r.reconciliation.statedGrandTotal, 2640000);
  assert.equal(r.reconciliation.correctedTotal, 2676000);
  assert.equal(r.reconciliation.grandTotalDiscrepancy, true);
});

test('currency symbols, thousands separators and decimal quantities/rates are parsed correctly', () => {
  const input = [
    HEADER,
    'Cement 50kg bags,240,bags,"' + N + '9,500.00","NGN 2,052,000.00"',
    'Binding wire,8.5,rolls,"6,500.50","55,254.25"',
    'Granite 3/4 inch,1.25,m3,"28,000.00","$35,000.00"'
  ].join('\n');
  const r = engine.auditBOQ(input);
  assert.equal(r.ok, true);
  assert.equal(r.rejectedLines.length, 0);
  assert.equal(r.lines.length, 3);
  assert.equal(r.lines[0].rate, 9500);
  assert.equal(r.lines[0].statedAmount, 2052000);
  assert.equal(r.lines[0].calculatedAmount, 2280000);
  assert.equal(r.lines[0].arithmeticStatus, 'understated');
  assert.equal(r.lines[1].quantity, 8.5);
  assert.equal(r.lines[1].rate, 6500.5);
  assert.equal(r.lines[1].statedAmount, 55254.25);
  assert.equal(r.lines[1].calculatedAmount, 55254.25);
  assert.equal(r.lines[1].arithmeticStatus, 'ok');
  assert.equal(r.lines[2].calculatedAmount, 35000);
  assert.equal(r.lines[2].statedAmount, 35000);
  assert.equal(r.lines[2].arithmeticStatus, 'ok');

  assert.equal(engine.formatMoney(1234567.8), N + '1,234,567.80');
  assert.equal(engine.formatMoney(1234567.8, '$'), '$1,234,567.80');
  assert.equal(engine.formatMoney(1234567.8, 'USD'), 'USD 1,234,567.80');
  assert.equal(engine.formatSignedMoney(-228000, N), '-' + N + '228,000.00');
  assert.equal(engine.formatSignedMoney(44800, N), '+' + N + '44,800.00');
  assert.equal(engine.formatMoney(0, '$'), '$0.00');
});

test('unquoted thousands separators in CSV rate, amount and total rows are tolerated without shifting columns', () => {
  const input = [
    HEADER,
    'Cement 50kg bags,240,bags,' + N + '9,500.00,' + N + '2,052,000.00',
    'Granite 3/4 inch,26,m3,28,000,728,000',
    'Sharp sand,18,m3,9,500,171,000',
    'GRAND TOTAL,,,,2,951,000.00'
  ].join('\n');
  const r = engine.auditBOQ(input);
  assert.equal(r.ok, true);
  assert.equal(r.rejectedLines.length, 0);
  assert.equal(r.lines.length, 3);
  assert.equal(r.lines[0].rate, 9500);
  assert.equal(r.lines[0].statedAmount, 2052000);
  assert.equal(r.lines[0].calculatedAmount, 2280000);
  assert.equal(r.lines[1].rate, 28000);
  assert.equal(r.lines[1].statedAmount, 728000);
  assert.equal(r.lines[1].arithmeticStatus, 'ok');
  assert.equal(r.lines[2].rate, 9500);
  assert.equal(r.lines[2].statedAmount, 171000);
  assert.equal(r.lines[2].arithmeticStatus, 'ok');
  assert.equal(r.reconciliation.statedGrandTotal, 2951000);
  assert.equal(r.reconciliation.statedGrandTotalLine, 5);
  assert.equal(r.reconciliation.sumStatedLineAmounts, 2951000);
  assert.equal(r.reconciliation.correctedTotal, 3179000);
  assert.equal(r.arithmeticFindings.length, 1);
  assert.equal(r.arithmeticFindings[0].lineNumber, 2);
});

test('a two-column total row with unquoted thousands is read as the full amount, not the last digits', () => {
  const r = engine.auditBOQ([
    HEADER,
    'Paint,10,litres,1500,15000',
    'GRAND TOTAL,15,000'
  ].join('\n'));
  assert.equal(r.ok, true);
  assert.equal(r.reconciliation.statedGrandTotal, 15000);
  assert.equal(r.reconciliation.grandTotalDiscrepancy, false);

  const malformed = engine.auditBOQ([
    HEADER,
    'Paint,10,litres,1500,15000',
    'GRAND TOTAL,15,000,extra'
  ].join('\n'));
  assert.equal(malformed.ok, true);
  assert.equal(malformed.reconciliation.hasStatedGrandTotal, false);
  assert.equal(malformed.rejectedLines.length, 1);
  assert.equal(malformed.rejectedLines[0].lineNumber, 3);
  assert.match(malformed.rejectedLines[0].reason, /Grand-total amount/);
});

test('a bad line is rejected with its original line number and reason while the rest is still checked', () => {
  const input = [
    HEADER,                                                       // line 1
    'Cement 50kg bags,240,bags,9500,2280000',                     // line 2 valid
    '',                                                           // line 3 blank
    'Cement 50kg bags,abc,bags,9500,2052000',                     // line 4 bad quantity
    'BRC mesh,12,sheets',                                         // line 5 wrong column count
    '"Unclosed,12,sheets,4500,54000',                             // line 6 unterminated quote
    'Sharp sand,18,m3,22000,396000',                              // line 7 valid
    'Subtotal,,,,2676000',                                        // line 8 subtotal (ignored)
    'GRAND TOTAL,,,,2676000'                                      // line 9 grand total
  ].join('\n');
  const r = engine.auditBOQ(input);
  assert.equal(r.ok, true);
  assert.deepEqual(r.lines.map((line) => line.lineNumber), [2,7]);
  assert.equal(r.meta.blankLinesIgnored, 1);
  assert.equal(r.rejectedLines.length, 3);
  assert.deepEqual(r.rejectedLines.map((line) => line.lineNumber), [4,5,6]);
  assert.match(r.rejectedLines[0].reason, /Quantity 'abc' is not a valid number/);
  assert.match(r.rejectedLines[1].reason, /Expected 5 columns.*found 3/);
  assert.match(r.rejectedLines[2].reason, /Unterminated quoted field/);
  assert.equal(r.reconciliation.sumStatedLineAmounts, 2676000);
  assert.equal(r.reconciliation.correctedTotal, 2676000);
  assert.equal(r.reconciliation.grandTotalDiscrepancy, false);
  assert.equal(r.dashboard.rejectedLines, 3);
  assert.equal(r.dashboard.lineItemsAnalysed, 2);
  assert.equal(r.dashboard.overallStatus.code, 'incomplete');
  assert.equal(r.dashboard.overallStatus.label, 'Review required \u2014 incomplete input');
  assert.match(r.dashboard.overallStatus.detail, /3 rejected input lines/);
});

test('extra columns from an unquoted comma and bad total rows are rejected with helpful reasons', () => {
  const input = [
    HEADER,
    'Cement, OPC 50kg bags,10,bags,9500,95000',   // line 2: 6 columns
    'Sharp sand,18,m3,22000,396000',              // line 3 valid
    'GRAND TOTAL,,,,abc'                          // line 4: bad total amount
  ].join('\n');
  const r = engine.auditBOQ(input);
  assert.equal(r.ok, true);
  assert.equal(r.lines.length, 1);
  assert.equal(r.lines[0].lineNumber, 3);
  assert.deepEqual(r.rejectedLines.map((line) => line.lineNumber), [2,4]);
  assert.match(r.rejectedLines[0].reason, /Expected 5 columns.*found 6.*Quote descriptions/);
  assert.match(r.rejectedLines[1].reason, /Grand-total amount 'abc' is not a valid number/);
  assert.equal(r.reconciliation.hasStatedGrandTotal, false);
});

test('all-malformed input returns a clear error with rejected lines, not a fake result', () => {
  const r = engine.auditBOQ([HEADER, 'foo,bar', 'Cement,abc,bags,9500,95000'].join('\n'));
  assert.equal(r.ok, false);
  assert.match(r.error, /No valid line items found/);
  assert.equal(r.rejectedLines.length, 2);
  assert.deepEqual(r.rejectedLines.map((line) => line.lineNumber), [2,3]);
  assert.equal(r.dashboard, undefined);
  assert.equal(r.lines.length, 0);
});

test('empty, blank, header-only and non-string input return clear errors instead of fake results', () => {
  const empty = engine.auditBOQ('');
  assert.equal(empty.ok, false);
  assert.match(empty.error, /empty/i);
  assert.equal(empty.lines.length, 0);
  assert.equal(empty.dashboard, undefined);

  const blank = engine.auditBOQ('   \n\t\n  ');
  assert.equal(blank.ok, false);
  assert.match(blank.error, /empty/i);

  const headerOnly = engine.auditBOQ(HEADER);
  assert.equal(headerOnly.ok, false);
  assert.match(headerOnly.error, /No line items found/);
  assert.equal(headerOnly.lines.length, 0);

  const notString = engine.auditBOQ(null);
  assert.equal(notString.ok, false);
  assert.match(notString.error, /empty/i);
});

test('input size and line-count limits are enforced with clear errors', () => {
  const tooLong = engine.auditBOQ('x'.repeat(engine.MAX_INPUT_CHARS + 1));
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.error, /too long/i);
  assert.match(tooLong.error, /100,000/);

  const tooManyLines = engine.auditBOQ(new Array(engine.MAX_INPUT_LINES + 1).fill('x').join('\n'));
  assert.equal(tooManyLines.ok, false);
  assert.match(tooManyLines.error, /Too many lines/i);
});

test('header synonyms and repeated header rows are recognised and skipped', () => {
  const r = engine.auditBOQ([
    'Description,Qty,UOM,Unit Rate,Line Total',
    'Paint,10,litres,1500,15000',
    'Description,Qty,UOM,Unit Rate,Line Total',
    'Brush,2,pcs,2500,5000',
    'GRAND TOTAL,,,,20000'
  ].join('\n'));
  assert.equal(r.ok, true);
  assert.equal(r.meta.headerRowsSkipped, 2);
  assert.deepEqual(r.lines.map((line) => [line.lineNumber, line.item]), [[2, 'Paint'], [4, 'Brush']]);
  assert.equal(r.reconciliation.statedGrandTotal, 20000);
  assert.equal(r.dashboard.overallStatus.code, 'clear');
});

test('subtotal rows are ignored for line checks and the last grand-total row is used', () => {
  const input = [
    HEADER,
    'Paint,1,pcs,100,100',
    'Subtotal,,,,100',
    'Brush,2,pcs,50,100',
    'Subtotal,,,,200',
    'GRAND TOTAL,,,,200'
  ].join('\n');
  const r = engine.auditBOQ(input);
  assert.equal(r.ok, true);
  assert.deepEqual(r.lines.map((line) => line.lineNumber), [2,4]);
  assert.equal(r.subtotalRows.length, 2);
  assert.equal(r.grandTotalRows.length, 1);
  assert.equal(r.reconciliation.statedGrandTotal, 200);
  assert.equal(r.reconciliation.sumStatedLineAmounts, 200);
  assert.equal(r.reconciliation.correctedTotal, 200);
  assert.equal(r.reconciliation.grandTotalDiscrepancy, false);
  assert.ok(r.reconciliation.notes.some((note) => /2 subtotal rows were ignored/.test(note)));
  assert.equal(r.dashboard.overallStatus.code, 'clear');

  const multiple = engine.auditBOQ([
    HEADER,
    'Paint,1,pcs,100,100',
    'GRAND TOTAL,,,,999',
    'GRAND TOTAL,,,,100'
  ].join('\n'));
  assert.equal(multiple.reconciliation.statedGrandTotal, 100);
  assert.equal(multiple.reconciliation.statedGrandTotalLine, 4);
  assert.equal(multiple.grandTotalRows.length, 2);
  assert.ok(multiple.reconciliation.notes.some((note) => /Multiple grand-total rows/.test(note)));
});

test('a missing grand-total row is reported as not provided, never invented', () => {
  const r = engine.auditBOQ([HEADER, 'Paint,10,litres,1500,15000'].join('\n'));
  assert.equal(r.ok, true);
  assert.equal(r.reconciliation.hasStatedGrandTotal, false);
  assert.equal(r.reconciliation.statedGrandTotal, null);
  assert.equal(r.reconciliation.statedGrandTotalLine, null);
  assert.equal(r.reconciliation.grandTotalVariance, null);
  assert.equal(r.reconciliation.grandTotalDiscrepancy, false);
  assert.equal(r.totalFinding, null);
  assert.equal(r.dashboard.grandTotalDiscrepancy.statedGrandTotalProvided, false);
  assert.equal(r.dashboard.grandTotalDiscrepancy.count, 0);
  assert.equal(r.dashboard.grandTotalDiscrepancy.amountAtRisk, 0);
  assert.match(r.reconciliation.grandTotalExplanation, /No grand-total row/);
  assert.equal(r.reconciliation.sumStatedLineAmounts, 15000);
  assert.equal(r.reconciliation.correctedTotal, 15000);
  assert.equal(r.dashboard.overallStatus.code, 'clear');
  assert.equal(r.dashboard.overallStatus.label, 'No issues detected');
});

test('section headers are tracked per line; duplicates compare within a section and exact cross-section matches require review', () => {
  const input = [
    HEADER,                                                       // 1
    'SUBSTRUCTURE,,,,',                                           // 2
    'Cement 50kg bags,10,bags,9500,95000',                        // 3
    'Sharp sand,10,m3,22000,220000',                              // 4
    'Sharp sand,10,m3,22000,220000',                              // 5 exact duplicate of 4 (same section)
    'Paint,10,litres,1500,15000',                                 // 6
    'SUPERSTRUCTURE,,,,',                                         // 7
    'Cement 50kg bags,10,bags,9500,95000',                        // 8 exact match to 3, different section
    'Sharp sand,10,m3,22000,220000',                              // 9 exact match to 4, different section
    'Sharp river sand,10,m3,22000,220000'                         // 10 similar to 9, same section
  ].join('\n');
  const r = engine.auditBOQ(input);
  assert.equal(r.ok, true);
  assert.equal(r.rejectedLines.length, 0);
  assert.equal(r.meta.sectionHeaderRows, 2);
  assert.equal(r.meta.sectionCount, 2);
  assert.deepEqual(r.sections.map((section) => [section.index, section.name, section.lineNumber]), [
    [1, 'SUBSTRUCTURE', 2],
    [2, 'SUPERSTRUCTURE', 7]
  ]);
  assert.deepEqual(r.lines.map((line) => [line.lineNumber, line.section]), [
    [3, 'SUBSTRUCTURE'],
    [4, 'SUBSTRUCTURE'],
    [5, 'SUBSTRUCTURE'],
    [6, 'SUBSTRUCTURE'],
    [8, 'SUPERSTRUCTURE'],
    [9, 'SUPERSTRUCTURE'],
    [10, 'SUPERSTRUCTURE']
  ]);
  assert.equal(r.dashboard.lineItemsAnalysed, 7);
  assert.equal(r.arithmeticFindings.length, 0);

  const byId = Object.fromEntries(r.duplicateFindings.map((f) => [f.id, f]));
  assert.deepEqual(r.duplicateFindings.map((f) => [f.id, f.confidence, f.crossSection]), [
    ['dup-L3-L8', 'requires-review', true],
    ['dup-L4-L5', 'exact', false],
    ['dup-L4-L9', 'requires-review', true],
    ['dup-L9-L10', 'possible', false]
  ]);
  assert.equal(byId['dup-L4-L5'].sectionA, 'SUBSTRUCTURE');
  assert.equal(byId['dup-L4-L5'].sectionB, 'SUBSTRUCTURE');
  assert.match(byId['dup-L4-L5'].reason, /Same item, quantity, unit and rate/);
  assert.equal(byId['dup-L3-L8'].sectionA, 'SUBSTRUCTURE');
  assert.equal(byId['dup-L3-L8'].sectionB, 'SUPERSTRUCTURE');
  assert.match(byId['dup-L3-L8'].reason, /Exact match to line 3, but in a different section \(SUBSTRUCTURE vs SUPERSTRUCTURE\)/);
  assert.equal(byId['dup-L4-L9'].crossSection, true);
  assert.equal(byId['dup-L9-L10'].sectionA, 'SUPERSTRUCTURE');
  assert.equal(byId['dup-L9-L10'].sectionB, 'SUPERSTRUCTURE');
  assert.equal(r.dashboard.duplicates.exact, 1);
  assert.equal(r.dashboard.duplicates.possible, 1);
  assert.equal(r.dashboard.duplicates.requiresReview, 2);
  // Cross-section matches are never auto-removed; provisional total stays absent until confirmed.
  assert.equal(r.reconciliation.provisionalCorrectedTotal, null);
  const confirmed = engine.auditBOQ(input, { confirmedDuplicates: ['dup-L4-L5'] });
  assert.equal(confirmed.reconciliation.provisionalCorrectedTotal, r.reconciliation.correctedTotal - 220000);
});

test('malformed rows with all trailing fields empty are rejected, not silently treated as section headers', () => {
  const r = engine.auditBOQ([
    HEADER,
    'Cement 50kg bags,,,,',
    'Sharp sand,18,m3,22000,396000'
  ].join('\n'));
  assert.equal(r.ok, true);
  assert.equal(r.lines.length, 1);
  assert.equal(r.lines[0].lineNumber, 3);
  assert.equal(r.sections.length, 0);
  assert.equal(r.rejectedLines.length, 1);
  assert.equal(r.rejectedLines[0].lineNumber, 2);
  assert.match(r.rejectedLines[0].reason, /Quantity is empty/);
  assert.equal(r.dashboard.overallStatus.code, 'incomplete');

  const headings = engine.auditBOQ([
    HEADER,
    'Excavation,,,,',
    'Piling',
    'Waterproofing,,,,',
    'Cement 50kg bags,10,bags,9500,95000'
  ].join('\n'));
  assert.equal(headings.ok, true);
  assert.equal(headings.rejectedLines.length, 0);
  assert.deepEqual(headings.sections.map((s) => s.name), ['Excavation', 'Piling', 'Waterproofing']);
  assert.equal(headings.lines[0].section, 'Waterproofing');
});

test('similar descriptions in different sections are not treated as duplicates', () => {
  const r = engine.auditBOQ([
    HEADER,
    'SUBSTRUCTURE,,,,',
    'Cement 50kg bags,10,bags,9500,95000',
    'SUPERSTRUCTURE,,,,',
    'Cement OPC 50kg bags,10,bags,9500,95000'
  ].join('\n'));
  assert.equal(r.ok, true);
  assert.equal(r.duplicateFindings.length, 0);
  assert.equal(r.dashboard.duplicates.total, 0);
});

test('single-field section headers and repeated section headers are recognised deterministically', () => {
  const r = engine.auditBOQ([
    HEADER,
    'Substructure',
    'Cement 50kg bags,10,bags,9500,95000',
    'Superstructure',
    'Cement 50kg bags,10,bags,9500,95000',
    'Substructure',
    'Cement 50kg bags,10,bags,9500,95000'
  ].join('\n'));
  assert.equal(r.ok, true);
  assert.equal(r.rejectedLines.length, 0);
  assert.equal(r.sections.length, 2);
  assert.deepEqual(r.sections.map((s) => s.name), ['Substructure', 'Superstructure']);
  assert.deepEqual(r.lines.map((line) => [line.lineNumber, line.section]), [
    [3, 'Substructure'],
    [5, 'Superstructure'],
    [7, 'Substructure']
  ]);
  // Repeated Substructure header reuses the same section, so lines 3 and 7 are an exact within-section duplicate.
  assert.deepEqual(r.duplicateFindings.map((f) => [f.id, f.confidence, f.crossSection]), [
    ['dup-L3-L5', 'requires-review', true],
    ['dup-L3-L7', 'exact', false]
  ]);
});

test('lump-sum lines are listed separately, skip missing qty/rate/arithmetic checks and stay in totals', () => {
  const input = [
    HEADER,                                                              // 1
    'SUBSTRUCTURE,,,,',                                                  // 2
    'Provisional Sum,,,,500000',                                         // 3
    'Prime Cost Sum,,,,250000',                                          // 4
    'PC Sum,,,,150000',                                                  // 5
    'Contingency,1,lot,100000,120000',                                   // 6 qty/rate/amount mismatch ignored
    'Allownce for site clearance,1,item,75000,75000',                    // 7 typo, not a lump-sum keyword -> regular line
    'Allowance for site clearance,,,,75000',                             // 8 lump sum
    'Client supplied tiles,,,,300000',                                   // 9
    'Carting away debris (lump sum),,,,45000',                           // 10
    'Item/LS,1,item,80000,90000',                                        // 11 mismatch ignored
    'Mobilisation,1,LS,200000,200000',                                   // 12 unit LS
    'Cement 50kg bags,10,bags,9500,95000',                               // 13 regular line
    'GRAND TOTAL,,,,1900000'                                             // 14
  ].join('\n');
  const r = engine.auditBOQ(input);
  assert.equal(r.ok, true);
  assert.equal(r.lines.length, 2); // line 7 typo row + line 13 Cement
  assert.equal(r.lumpSums.length, 9);
  assert.equal(r.arithmeticFindings.length, 0);
  assert.equal(r.duplicateFindings.length, 0);
  assert.equal(r.rejectedLines.length, 0);
  assert.equal(r.dashboard.lineItemsAnalysed, 2);
  assert.equal(r.dashboard.lumpSumsReviewed, 9);
  assert.equal(r.dashboard.lumpSumAmount, 1730000);
  assert.equal(r.dashboard.overallStatus.code, 'clear');
  assert.equal(r.reconciliation.lumpSumCount, 9);
  assert.equal(r.reconciliation.lumpSumTotal, 1730000);
  assert.equal(r.reconciliation.sumStatedLineAmounts, 1900000);
  assert.equal(r.reconciliation.correctedTotal, 1900000);
  assert.equal(r.reconciliation.grandTotalDiscrepancy, false);
  assert.equal(r.rateAnalysis.benchmarkedCount, 0);
  assert.equal(r.rateAnalysis.notBenchmarkedCount, 2);

  assert.deepEqual(r.lumpSums.map((item) => [item.lineNumber, item.item, item.amount, item.reason]), [
    [3, 'Provisional Sum', 500000, 'label'],
    [4, 'Prime Cost Sum', 250000, 'label'],
    [5, 'PC Sum', 150000, 'label'],
    [6, 'Contingency', 120000, 'label'],
    [8, 'Allowance for site clearance', 75000, 'label'],
    [9, 'Client supplied tiles', 300000, 'label'],
    [10, 'Carting away debris (lump sum)', 45000, 'label'],
    [11, 'Item/LS', 90000, 'label'],
    [12, 'Mobilisation', 200000, 'unit']
  ]);
  r.lumpSums.forEach((item) => {
    assert.equal('quantity' in item, false);
    assert.equal('rate' in item, false);
    assert.equal(item.section, 'SUBSTRUCTURE');
    assert.equal(item.sectionKey, 'substructure');
  });
  assert.ok(r.reconciliation.notes.some((note) => /9 lump-sum lines totalling .*1,730,000\.00.*included at the stated amounts in \(b\) and \(c\).*not arithmetic-checked/.test(note)));
  assert.equal(r.arithmeticFindings.some((f) => f.lineNumber === 6 || f.lineNumber === 11 || f.lineNumber === 12), false);

  const csv = engine.buildAnnotatedCSV(r);
  const rows = csv.split('\r\n').filter(Boolean);
  const provisional = rows.find((row) => row.startsWith('3,lump_sum,SUBSTRUCTURE,Provisional Sum,'));
  assert.ok(provisional);
  assert.match(provisional, /^3,lump_sum,SUBSTRUCTURE,Provisional Sum,,,,500000\.00,500000\.00,0\.00,lump_sum_reviewed,/);
  const mobilisation = rows.find((row) => row.startsWith('12,lump_sum,SUBSTRUCTURE,Mobilisation,'));
  assert.match(mobilisation, /Lump sum reviewed: Unit is LS \(lump sum\)/);
});

test('a BOQ containing only lump sums audits successfully; missing lump-sum amounts are rejected', () => {
  const only = engine.auditBOQ([
    HEADER,
    'Provisional Sum,,,,500000',
    'Contingency,,,,100000',
    'GRAND TOTAL,,,,600000'
  ].join('\n'));
  assert.equal(only.ok, true);
  assert.equal(only.lines.length, 0);
  assert.equal(only.lumpSums.length, 2);
  assert.equal(only.dashboard.lineItemsAnalysed, 0);
  assert.equal(only.dashboard.lumpSumsReviewed, 2);
  assert.equal(only.reconciliation.sumStatedLineAmounts, 600000);
  assert.equal(only.reconciliation.correctedTotal, 600000);
  assert.equal(only.reconciliation.grandTotalDiscrepancy, false);
  assert.equal(only.dashboard.overallStatus.code, 'clear');
  assert.equal(only.arithmeticFindings.length, 0);

  const missing = engine.auditBOQ([
    HEADER,
    'Provisional Sum,,,,',
    'Provisional Sums,,,,', // plural label-only row is treated as a section header
    'Contingency,,,,150000'
  ].join('\n'));
  assert.equal(missing.ok, true);
  assert.equal(missing.lumpSums.length, 1);
  assert.equal(missing.lumpSums[0].lineNumber, 4);
  assert.equal(missing.rejectedLines.length, 1);
  assert.equal(missing.rejectedLines[0].lineNumber, 2);
  assert.match(missing.rejectedLines[0].reason, /Lump-sum amount is empty/);
  assert.equal(missing.sections.length, 1);
  assert.equal(missing.sections[0].name, 'Provisional Sums');
});

test('lump sums are not duplicate-checked and can satisfy checklist evidence without adding amounts', () => {
  const r = engine.auditBOQ([
    HEADER,
    'SUBSTRUCTURE,,,,',
    'Provisional Sum,,,,500000',
    'Provisional Sum,,,,500000',
    'SUPERSTRUCTURE,,,,',
    'Provisional Sum,,,,500000',
    'Ground-floor slab,10,m3,50000,500000',
    'DPM (lump sum),,,,75000',
    'Reinforcement,1,tonne,1200000,1200000',
    'Formwork,20,m2,5000,100000',
    'BRC mesh,5,sheets,45000,225000',
    'Binding wire,2,rolls,6500,13000'
  ].join('\n'));
  assert.equal(r.ok, true);
  assert.equal(r.lumpSums.length, 4);
  assert.equal(r.duplicateFindings.length, 0);
  // The DPM lump sum counts as DPM evidence, so only the nails prompt remains (no timber formwork).
  assert.equal(r.checklist.some((item) => item.key === 'dpm'), false);
});

test('client-safe summary uses plain language, includes the four required areas and keeps the provisional total conditional', () => {
  const sample = auditSample();
  const text = engine.buildClientSummary(sample, { reportDate: '18 Dec 2026, 12:00' });
  assert.match(text, /BOQGUARD CLIENT SUMMARY/);
  assert.match(text, /BOQ: Sample BOQ/);
  assert.match(text, /ARITHMETIC/);
  assert.match(text, /5 of 7 checked lines verified; 2 errors found\./);
  assert.match(text, /Line 2 .*Cement 50kg bags.*stated .*2,052,000\.00.*calculated .*2,280,000\.00/);
  assert.match(text, /DUPLICATES/);
  assert.match(text, /1 duplicate indicator found\./);
  assert.match(text, /Lines 3 and 8 .*Sharp sand/);
  assert.match(text, /MISSING ITEMS CHECKED/);
  assert.match(text, /2 items to check against the drawings\/specifications\./);
  assert.match(text, /Damp-proof membrane \(DPM\)/);
  assert.match(text, /Nails \(for timber formwork\)/);
  assert.match(text, /Potentially overlooked - check if required by drawings\/specifications\./);
  assert.match(text, /TOTALS/);
  assert.match(text, /Stated grand total \(as written in the BOQ\): .*4,336,800\.00/);
  assert.match(text, /Sum of line amounts as written: .*4,436,800\.00/);
  assert.match(text, /Corrected line-by-line total \(quantity . rate\): .*4,620,000\.00/);
  assert.match(text, /This BOQ was audited in the browser\. It is not stored or shared by BOQGuard\./);
  assert.match(text, /not a professional certification/i);
  assert.equal(text.includes('4,224,000'), false);
  assert.equal(/amount at risk|reconciliation|provisional corrected total|outlier|requires-review|confidence|heuristic|parser/i.test(text), false);

  const confirmed = auditSample({ confirmedDuplicates: ['dup-L3-L8'] });
  const confirmedText = engine.buildClientSummary(confirmed, { reportDate: '18 Dec 2026, 12:00' });
  assert.match(confirmedText, /Total if confirmed duplicate is excluded \(provisional\): .*4,224,000\.00/);
  assert.match(confirmedText, /Confirmed as accidental by the reviewer/);

  const lump = engine.auditBOQ([
    HEADER,
    'Provisional Sum,,,,500000',
    'Cement 50kg bags,10,bags,9500,95000',
    'GRAND TOTAL,,,,595000'
  ].join('\n'));
  const lumpModel = engine.buildClientSummaryModel(lump);
  assert.equal(lumpModel.lumpSums.count, 1);
  assert.match(lumpModel.arithmetic.lumpSumsNote, /1 lump sum .*500,000\.00.*not checked against quantity/);
  assert.match(lumpModel.totals.note, /Includes 1 lump sum totalling .*500,000\.00/);
  assert.match(lumpModel.rateCheck.text, /Reference rates were not used/);
});

test('plain-text report includes required sections and shows the provisional figure only after confirmation', () => {
  const r = auditSample();
  const text = engine.buildPlainTextReport(r, { reportDate: '18 Dec 2026, 12:00' });
  assert.match(text, /BOQGUARD AUDIT REPORT/);
  assert.match(text, /BOQ name: Sample BOQ/);
  assert.match(text, /Audit date: 18 Dec 2026, 12:00/);
  assert.match(text, /OVERALL STATUS: REVIEW REQUIRED/);
  assert.match(text, /SUMMARY/);
  assert.match(text, /Line items analysed: 7/);
  assert.match(text, /Arithmetic errors: 2/);
  assert.match(text, /Duplicates: 1 \(exact: 1, possible: 0, requires review: 0\)/);
  assert.match(text, /Grand-total discrepancy: 1/);
  assert.match(text, /Checklist warnings: 2/);
  assert.match(text, /Rate outliers: 0/);
  assert.match(text, /AMOUNTS AT RISK BY CATEGORY/);
  assert.match(text, /Arithmetic: .*272,800\.00/);
  assert.match(text, /Duplicate \(if every duplicate finding is accidental\): .*396,000\.00/);
  assert.match(text, /Grand total: .*100,000\.00/);
  assert.match(text, /Rate \(against your reference rates\): .*0\.00/);
  assert.match(text, /\(a\) Original stated grand total: .*4,336,800\.00/);
  assert.match(text, /\(b\) Sum of stated line amounts: .*4,436,800\.00/);
  assert.match(text, /\(c\) Corrected total \(quantity . rate\): .*4,620,000\.00/);
  assert.match(text, /FINDINGS/);
  assert.match(text, /1\. LINE ARITHMETIC \(2\)/);
  assert.match(text, /2\. DUPLICATES \(1\)/);
  assert.match(text, /3\. GRAND-TOTAL DISCREPANCY \(1\)/);
  assert.match(text, /4\. MISSING-ITEMS CHECKLIST \(2\)/);
  assert.match(text, /Potentially overlooked - check if required by drawings\/specifications\./);
  assert.match(text, /5\. RATE OUTLIERS AGAINST YOUR REFERENCE RATES \(0\)/);
  assert.match(text, /Not benchmarked/);
  assert.match(text, /ASSUMPTIONS & LIMITATIONS/);
  assert.match(text, /not a professional certification/i);
  assert.match(text, /No AI or LLM is used at audit time/i);
  assert.match(text, /Nexus, a coding assistant, helped build BOQGuard/);
  assert.equal(text.includes('(d) Provisional'), false);
  assert.equal(text.includes('4,224,000'), false);

  const confirmed = auditSample({ confirmedDuplicates: ['dup-L3-L8'] });
  const confirmedText = engine.buildPlainTextReport(confirmed, { reportDate: '18 Dec 2026, 12:00' });
  assert.match(confirmedText, /\(d\) Provisional corrected total \(excludes 1 confirmed accidental duplicate\): .*4,224,000\.00/);
  assert.match(confirmedText, /Confirmed accidental duplicate \u2014 line 8/);
});

test('annotated CSV includes original lines, annotations, totals and confirmation state', () => {
  const confirmed = auditSample({ confirmedDuplicates: ['dup-L3-L8'] });
  const csv = engine.buildAnnotatedCSV(confirmed);
  const rows = csv.split('\r\n').filter(Boolean);
  assert.equal(rows[0], 'line_number,record_type,section,item,quantity,unit,rate,stated_amount,calculated_amount,difference,arithmetic_status,duplicate_role,duplicate_confidence,duplicate_linked_line,duplicate_confirmed_accidental,rate_benchmark_status,reference_rate,rate_variance_percent,rate_amount_at_risk,notes');
  assert.equal(rows.length, 1 + 7 + 1); // header + 7 line items + grand total

  const cement = rows.find((row) => row.startsWith('2,line_item,,Cement 50kg bags,'));
  assert.ok(cement);
  assert.match(cement, /^2,line_item,,Cement 50kg bags,240,bags,9500\.00,2052000\.00,2280000\.00,-228000\.00,understated,/);
  assert.match(cement, /Not benchmarked/);

  const original = rows.find((row) => row.startsWith('3,line_item,,Sharp sand,'));
  assert.ok(original);
  assert.match(original, /,ok,original,exact,8,,Not benchmarked,/);

  const duplicate = rows.find((row) => row.startsWith('8,line_item,,Sharp sand,'));
  assert.ok(duplicate);
  assert.match(duplicate, /,ok,duplicate,exact,3,yes,Not benchmarked,/);

  const total = rows.find((row) => row.startsWith('9,grand_total,,GRAND TOTAL,'));
  assert.ok(total);
  assert.match(total, /4336800\.00/);

  const unconfirmedCsv = engine.buildAnnotatedCSV(auditSample());
  const unconfirmedDuplicate = unconfirmedCsv.split('\r\n').find((row) => row.startsWith('8,line_item,,Sharp sand,'));
  assert.match(unconfirmedDuplicate, /,ok,duplicate,exact,3,no,Not benchmarked,/);
});

test('annotated CSV includes rejected lines and protects text cells from spreadsheet formula injection', () => {
  const input = [
    HEADER,
    '"=HYPERLINK(""http://example.invalid"",""click"")",2,pcs,100,200',
    'Bad line'
  ].join('\n');
  const r = engine.auditBOQ(input);
  assert.equal(r.ok, true);
  const csv = engine.buildAnnotatedCSV(r);
  const rows = csv.split('\r\n').filter(Boolean);
  const itemRow = rows.find((row) => row.startsWith('2,line_item,,'));
  assert.ok(itemRow);
  assert.ok(itemRow.includes('"\'=HYPERLINK(""http://example.invalid"",""click"")"'));
  const rejected = rows.find((row) => row.startsWith('3,rejected,,'));
  assert.ok(rejected);
  assert.match(rejected, /Rejected: Expected 5 columns/);
});

test('overall status is clear only when there is nothing to flag, and review marks do not hide findings', () => {
  const clean = engine.auditBOQ([
    HEADER,
    'Paint,10,litres,1500,15000',
    'GRAND TOTAL,,,,15000'
  ].join('\n'), {
    referenceRates: [{ item: 'Paint', unit: 'litres', rate: 1400 }],
    thresholdPercent: 10
  });
  assert.equal(clean.dashboard.overallStatus.code, 'clear');
  assert.equal(clean.dashboard.overallStatus.label, 'No issues detected');
  assert.match(clean.dashboard.overallStatus.detail, /not a certification/i);

  const marked = auditSample({ checklistStatuses: { dpm: 'reviewed', nails: 'not-applicable' } });
  assert.equal(marked.dashboard.overallStatus.code, 'review');
  assert.equal(marked.dashboard.checklistWarnings, 2);
  assert.equal(marked.dashboard.checklistReviewed, 2);
});

test('report date formatting accepts a Date or a preformatted string', () => {
  const fixed = new Date(2026, 11, 18, 9, 5, 0);
  assert.equal(engine.formatReportDate(fixed), '18 Dec 2026, 09:05');
  assert.equal(engine.formatReportDate('18 Dec 2026, 12:00'), '18 Dec 2026, 12:00');
});
