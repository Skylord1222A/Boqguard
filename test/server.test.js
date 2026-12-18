'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../lib/engine.js');
const { createAppServer, resolveServerConfig, MAX_BODY_BYTES } = require('../server.js');

let server;
let baseUrl;

before(async () => {
  server = createAppServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  baseUrl = 'http://127.0.0.1:' + address.port;
});

after(async () => {
  if (!server) return;
  await new Promise((resolve) => server.close(resolve));
});

function postAudit(body) {
  return fetch(baseUrl + '/api/audit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
}

test('server config binds 0.0.0.0 when PORT is set and 127.0.0.1:3000 otherwise', () => {
  assert.deepEqual(resolveServerConfig({}), { host: '127.0.0.1', port: 3000, portWasSet: false });
  assert.deepEqual(resolveServerConfig({ PORT: '' }), { host: '127.0.0.1', port: 3000, portWasSet: false });
  assert.deepEqual(resolveServerConfig({ PORT: '8080' }), { host: '0.0.0.0', port: 8080, portWasSet: true });
  assert.deepEqual(resolveServerConfig({ PORT: '0' }), { host: '0.0.0.0', port: 0, portWasSet: true });
  assert.throws(() => resolveServerConfig({ PORT: 'abc' }), /PORT must be an integer/);
  assert.throws(() => resolveServerConfig({ PORT: '-1' }), /PORT must be an integer/);
  assert.throws(() => resolveServerConfig({ PORT: '70000' }), /PORT must be an integer/);
  assert.throws(() => resolveServerConfig({ PORT: '3000.5' }), /PORT must be an integer/);
});

test('GET /api/health returns ok', async () => {
  const res = await fetch(baseUrl + '/api/health');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /application\/json/);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.status, 'ok');
  assert.equal(body.service, 'BOQGuard');
  assert.equal(body.version, engine.VERSION);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
});

test('POST /api/audit runs the sample audit and returns the planted issues', async () => {
  const res = await postAudit({ boq: engine.SAMPLE_BOQ, boqName: engine.SAMPLE_BOQ_NAME });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.dashboard.lineItemsAnalysed, 7);
  assert.equal(body.dashboard.arithmeticErrors, 2);
  assert.equal(body.dashboard.duplicates.total, 1);
  assert.equal(body.dashboard.duplicates.exact, 1);
  assert.equal(body.dashboard.grandTotalDiscrepancy.count, 1);
  assert.deepEqual(body.checklist.map((item) => item.key), ['dpm', 'nails']);
  assert.equal(body.reconciliation.statedGrandTotal, 4336800);
  assert.equal(body.reconciliation.sumStatedLineAmounts, 4436800);
  assert.equal(body.reconciliation.correctedTotal, 4620000);
  assert.equal(body.reconciliation.provisionalCorrectedTotal, null);
  assert.equal(body.dashboard.rateOutliers, 0);
  assert.equal(body.dashboard.rateNotBenchmarked, 7);
});

test('POST /api/audit accepts options for references, threshold, confirmations and checklist marks', async () => {
  const res = await postAudit({
    boq: engine.SAMPLE_BOQ,
    boqName: 'API sample',
    currencySymbol: '$',
    referenceRates: [{ item: 'Cement 50kg bags', unit: 'bags', rate: 8000 }],
    thresholdPercent: 10,
    confirmedDuplicates: ['dup-L3-L8'],
    checklistStatuses: { dpm: 'reviewed', nails: 'not-applicable' }
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.meta.currencySymbol, '$');
  assert.equal(body.reconciliation.provisionalCorrectedTotal, 4224000);
  assert.equal(body.rateAnalysis.outlierCount, 1);
  assert.equal(body.rateAnalysis.outliers[0].lineNumber, 2);
  assert.equal(body.rateAnalysis.outliers[0].amountAtRisk, 360000);
  assert.equal(body.checklist[0].status, 'reviewed');
  assert.equal(body.checklist[1].status, 'not-applicable');
});

test('POST /api/audit returns 400 for empty or malformed audit requests', async () => {
  const empty = await postAudit({ boq: '' });
  assert.equal(empty.status, 400);
  const emptyBody = await empty.json();
  assert.equal(emptyBody.ok, false);
  assert.match(emptyBody.error, /empty/i);

  const missing = await postAudit({ boqName: 'No BOQ' });
  assert.equal(missing.status, 400);
  const missingBody = await missing.json();
  assert.equal(missingBody.ok, false);
  assert.match(missingBody.error, /boq/i);

  const badJson = await fetch(baseUrl + '/api/audit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{not json'
  });
  assert.equal(badJson.status, 400);
  const badJsonBody = await badJson.json();
  assert.equal(badJsonBody.ok, false);
  assert.match(badJsonBody.error, /valid JSON/);

  const badThreshold = await postAudit({ boq: 'Cement,1,bags,100,100', thresholdPercent: 'abc' });
  assert.equal(badThreshold.status, 400);
  const badThresholdBody = await badThreshold.json();
  assert.equal(badThresholdBody.ok, false);
  assert.match(badThresholdBody.error, /threshold/i);
});

test('POST /api/audit rejects oversized bodies with 413', async () => {
  const huge = JSON.stringify({ boq: 'x'.repeat(MAX_BODY_BYTES + 100) });
  const res = await fetch(baseUrl + '/api/audit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: huge
  });
  assert.equal(res.status, 413);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.match(body.error, /too large/i);

  const overBoqLimit = await postAudit({ boq: 'x'.repeat(engine.MAX_INPUT_CHARS + 1) });
  assert.equal(overBoqLimit.status, 413);
  const overBody = await overBoqLimit.json();
  assert.equal(overBody.ok, false);
  assert.match(overBody.error, /too long/i);
});

test('GET / serves the single-page app with security headers', async () => {
  const res = await fetch(baseUrl + '/');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  const html = await res.text();
  assert.match(html, /<title>BOQGuard/);
  assert.match(html, /Catch BOQ errors/);
  assert.match(html, /before<\/span> they become construction losses\./);
  assert.match(html, /id="audit-form"/);
  assert.match(html, /data-load-sample/);
  assert.match(html, /Built with help from Nexus/);
  assert.match(html, /no AI or LLM is used at audit time/);
  assert.match(html, /audited in your browser/);
  assert.match(html, /not stored or shared by BOQGuard/);
  assert.match(html, /id="client-summary"/);
  assert.match(html, /id="lump-sums"/);
  assert.equal(/https?:\/\/(?!www\.w3\.org)/.test(html), false, 'page should not load external resources');
});

test('static assets are served with the right content types and HEAD is supported', async () => {
  const css = await fetch(baseUrl + '/styles.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);
  assert.match(await css.text(), /@media print/);

  const app = await fetch(baseUrl + '/app.js');
  assert.equal(app.status, 200);
  assert.match(app.headers.get('content-type'), /javascript/);
  assert.match(await app.text(), /BOQGuardEngine/);

  const engineRes = await fetch(baseUrl + '/engine.js');
  assert.equal(engineRes.status, 200);
  assert.match(engineRes.headers.get('content-type'), /javascript/);
  assert.match(await engineRes.text(), /auditBOQ/);

  const favicon = await fetch(baseUrl + '/favicon.svg');
  assert.equal(favicon.status, 200);
  assert.match(favicon.headers.get('content-type'), /image\/svg\+xml/);

  const head = await fetch(baseUrl + '/', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.ok(Number(head.headers.get('content-length')) > 1000);
});

test('unknown routes, wrong methods and path traversal attempts are refused', async () => {
  const api404 = await fetch(baseUrl + '/api/unknown');
  assert.equal(api404.status, 404);
  assert.equal((await api404.json()).ok, false);

  const static404 = await fetch(baseUrl + '/does-not-exist');
  assert.equal(static404.status, 404);

  const healthPost = await fetch(baseUrl + '/api/health', { method: 'POST' });
  assert.equal(healthPost.status, 405);
  assert.equal(healthPost.headers.get('allow'), 'GET, HEAD');

  const auditGet = await fetch(baseUrl + '/api/audit');
  assert.equal(auditGet.status, 405);
  assert.equal(auditGet.headers.get('allow'), 'POST');

  const traversal = await fetch(baseUrl + '/..%2fserver.js');
  assert.equal(traversal.status, 404);
  const traversalBody = await traversal.text();
  assert.equal(traversalBody.includes('createAppServer'), false);

  const staticPost = await fetch(baseUrl + '/', { method: 'POST' });
  assert.equal(staticPost.status, 405);
});
