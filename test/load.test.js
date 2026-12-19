'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../lib/engine.js');
const { createAppServer } = require('../server.js');

let server;
let baseUrl;

before(async () => {
  server = createAppServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  if (!server) return;
  await new Promise((resolve) => server.close(resolve));
});

function roundMs(value) {
  return Math.round(value * 100) / 100;
}

function percentile(sortedTimes, fraction) {
  if (!sortedTimes.length) return 0;
  const index = Math.min(sortedTimes.length - 1, Math.max(0, Math.ceil(sortedTimes.length * fraction) - 1));
  return sortedTimes[index];
}

function summarize(label, results, totalMs) {
  const times = results.map((result) => result.ms).sort((a, b) => a - b);
  const sum = times.reduce((acc, value) => acc + value, 0);
  const failures = results.filter((result) => result.failure);
  return {
    label: label,
    requests: results.length,
    failures: failures.length,
    failureSamples: failures.slice(0, 5),
    minMs: roundMs(times[0] || 0),
    avgMs: roundMs(times.length ? sum / times.length : 0),
    medianMs: roundMs(percentile(times, 0.5)),
    p95Ms: roundMs(percentile(times, 0.95)),
    maxMs: roundMs(times[times.length - 1] || 0),
    totalMs: roundMs(totalMs)
  };
}

function formatSummary(summary) {
  return 'LOAD ' + summary.label + ': requests=' + summary.requests +
    ' failures=' + summary.failures +
    ' min=' + summary.minMs + 'ms' +
    ' avg=' + summary.avgMs + 'ms' +
    ' median=' + summary.medianMs + 'ms' +
    ' p95=' + summary.p95Ms + 'ms' +
    ' max=' + summary.maxMs + 'ms' +
    ' total=' + summary.totalMs + 'ms' +
    (summary.failureSamples.length ? ' failureSamples=' + JSON.stringify(summary.failureSamples) : '');
}

async function timedSampleAudit() {
  const started = process.hrtime.bigint();
  let failure = null;
  try {
    const response = await fetch(baseUrl + '/api/audit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        boq: engine.SAMPLE_BOQ,
        boqName: engine.SAMPLE_BOQ_NAME
      })
    });
    const body = await response.json();
    if (response.status !== 200) {
      failure = 'HTTP ' + response.status;
    } else if (!body || body.ok !== true) {
      failure = 'Response ok !== true';
    } else if (body.dashboard.lineItemsAnalysed !== 7 ||
      body.dashboard.arithmeticErrors !== 2 ||
      body.dashboard.duplicates.exact !== 1 ||
      body.dashboard.grandTotalDiscrepancy.count !== 1 ||
      body.lumpSums.length !== 0 ||
      body.sections.length !== 0 ||
      body.reconciliation.correctedTotal !== 4620000 ||
      body.checklist.map((item) => item.key).join(',') !== 'dpm,nails') {
      failure = 'Unexpected sample audit result';
    }
  } catch (err) {
    failure = err && err.message ? err.message : String(err);
  }
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1000000;
  return { ms: elapsedMs, failure: failure };
}

test('load: 100 sequential audits complete without failures and report response times', async (t) => {
  const started = process.hrtime.bigint();
  const results = [];
  for (let i = 0; i < 100; i++) {
    results.push(await timedSampleAudit());
  }
  const totalMs = Number(process.hrtime.bigint() - started) / 1000000;
  const summary = summarize('sequential-100', results, totalMs);
  t.diagnostic(formatSummary(summary));
  assert.equal(summary.requests, 100);
  assert.equal(summary.failures, 0, JSON.stringify(summary.failureSamples));
});

test('load: 50 concurrent audits complete without failures and report response times', async (t) => {
  const started = process.hrtime.bigint();
  const results = await Promise.all(Array.from({ length: 50 }, () => timedSampleAudit()));
  const totalMs = Number(process.hrtime.bigint() - started) / 1000000;
  const summary = summarize('concurrent-50', results, totalMs);
  t.diagnostic(formatSummary(summary));
  assert.equal(summary.requests, 50);
  assert.equal(summary.failures, 0, JSON.stringify(summary.failureSamples));
});
