'use strict';

/*
 * BOQGuard zero-dependency Node server.
 * Start with: node server.js
 * - PORT set   -> binds 0.0.0.0 on PORT
 * - PORT unset -> binds 127.0.0.1:3000
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('./lib/engine.js');

const VERSION = engine.VERSION;
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 3000;
const PUBLIC_HOST = '0.0.0.0';
const MAX_BODY_BYTES = 160 * 1024; // JSON wrapper around the 100,000-character input limit

const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': [
    "default-src 'self'",
    "img-src 'self' data:",
    "style-src 'self'",
    "script-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'"
  ].join('; ')
};

const STATIC_FILES = new Map([
  ['/', { file: 'public/index.html', type: 'text/html; charset=utf-8', cache: 'no-cache' }],
  ['/index.html', { file: 'public/index.html', type: 'text/html; charset=utf-8', cache: 'no-cache' }],
  ['/styles.css', { file: 'public/styles.css', type: 'text/css; charset=utf-8', cache: 'no-cache' }],
  ['/app.js', { file: 'public/app.js', type: 'text/javascript; charset=utf-8', cache: 'no-cache' }],
  ['/engine.js', { file: 'lib/engine.js', type: 'text/javascript; charset=utf-8', cache: 'no-cache' }],
  ['/favicon.svg', { file: 'public/favicon.svg', type: 'image/svg+xml', cache: 'public, max-age=3600' }]
]);

function resolveServerConfig(env) {
  const source = env || {};
  const rawPort = source.PORT;
  if (rawPort === undefined || rawPort === null || String(rawPort).trim() === '') {
    return { host: DEFAULT_HOST, port: DEFAULT_PORT, portWasSet: false };
  }
  const text = String(rawPort).trim();
  if (!/^\d+$/.test(text)) {
    throw new Error('PORT must be an integer between 0 and 65535.');
  }
  const port = Number(text);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('PORT must be an integer between 0 and 65535.');
  }
  return { host: PUBLIC_HOST, port: port, portWasSet: true };
}

function responseHeaders(extra) {
  return Object.assign({}, BASE_HEADERS, extra || {});
}

function sendJson(res, statusCode, payload, extraHeaders) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, responseHeaders(Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  }, extraHeaders || {})));
  res.end(body);
}

function sendText(res, statusCode, text, extraHeaders) {
  const body = String(text);
  res.writeHead(statusCode, responseHeaders(Object.assign({
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  }, extraHeaders || {})));
  res.end(body);
}

function readJsonBody(req, limitBytes) {
  const limit = limitBytes || MAX_BODY_BYTES;
  return new Promise(function (resolve, reject) {
    const declared = Number(req.headers['content-length'] || 0);
    if (Number.isFinite(declared) && declared > limit) {
      const err = new Error('Request body is too large.');
      err.statusCode = 413;
      req.resume();
      reject(err);
      return;
    }

    let settled = false;
    let size = 0;
    const chunks = [];

    req.on('data', function (chunk) {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        settled = true;
        chunks.length = 0;
        const err = new Error('Request body is too large.');
        err.statusCode = 413;
        reject(err);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', function () {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) {
        const err = new Error('Request body is empty.');
        err.statusCode = 400;
        reject(err);
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch (parseError) {
        const err = new Error('Request body must be valid JSON.');
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on('error', function (err) {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

async function handleStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendText(res, 405, 'Method not allowed.', { Allow: 'GET, HEAD' });
    return;
  }
  const entry = STATIC_FILES.get(pathname);
  if (!entry) {
    sendText(res, 404, 'Not found.');
    return;
  }
  let body;
  try {
    body = await fs.promises.readFile(path.join(__dirname, entry.file));
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      sendText(res, 404, 'Not found.');
    } else {
      sendText(res, 500, 'The file could not be read.');
    }
    return;
  }
  res.writeHead(200, responseHeaders({
    'Content-Type': entry.type,
    'Content-Length': body.length,
    'Cache-Control': entry.cache
  }));
  if (req.method === 'HEAD') res.end();
  else res.end(body);
}

async function handleAudit(req, res) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed. Use POST.' }, { Allow: 'POST' });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req, MAX_BODY_BYTES);
  } catch (err) {
    const status = err && err.statusCode ? err.statusCode : 400;
    const message = status === 413
      ? 'Request body is too large. Limit: ' + Math.round(MAX_BODY_BYTES / 1024) + ' KB.'
      : (err && err.message) || 'Request body could not be read.';
    sendJson(res, status, { ok: false, error: message });
    return;
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    sendJson(res, 400, { ok: false, error: 'Send a JSON object with a "boq" string.' });
    return;
  }

  const boq = body.boq !== undefined ? body.boq : (body.input !== undefined ? body.input : body.text);
  if (typeof boq !== 'string') {
    sendJson(res, 400, { ok: false, error: 'Send a JSON object with a "boq" string.' });
    return;
  }

  const options = {};
  if (body.boqName !== undefined) options.boqName = body.boqName;
  if (body.currencySymbol !== undefined) options.currencySymbol = body.currencySymbol;
  if (body.referenceRates !== undefined) options.referenceRates = body.referenceRates;
  if (body.thresholdPercent !== undefined) options.thresholdPercent = body.thresholdPercent;
  if (body.confirmedDuplicates !== undefined) options.confirmedDuplicates = body.confirmedDuplicates;
  if (body.checklistStatuses !== undefined) options.checklistStatuses = body.checklistStatuses;

  let result;
  try {
    result = engine.auditBOQ(boq, options);
  } catch (err) {
    console.error('BOQGuard audit error:', err && err.message ? err.message : err);
    sendJson(res, 500, { ok: false, error: 'The audit could not be completed.' });
    return;
  }

  if (!result.ok) {
    const tooLarge = /too long|too many lines/i.test(result.error || '');
    sendJson(res, tooLarge ? 413 : 400, result);
    return;
  }
  sendJson(res, 200, result);
}

async function handleRequest(req, res) {
  let pathname;
  try {
    const url = new URL(req.url, 'http://localhost');
    pathname = decodeURIComponent(url.pathname);
  } catch (err) {
    sendJson(res, 400, { ok: false, error: 'Bad request.' });
    return;
  }

  if (pathname === '/api/health') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: 'Method not allowed. Use GET.' }, { Allow: 'GET, HEAD' });
      return;
    }
    sendJson(res, 200, { ok: true, status: 'ok', service: 'BOQGuard', version: VERSION });
    return;
  }

  if (pathname === '/api/audit') {
    await handleAudit(req, res);
    return;
  }

  if (pathname.indexOf('/api/') === 0) {
    sendJson(res, 404, { ok: false, error: 'Not found.' });
    return;
  }

  await handleStatic(req, res, pathname);
}

function createAppServer() {
  return http.createServer(function (req, res) {
    handleRequest(req, res).catch(function (err) {
      console.error('BOQGuard request error:', err && err.message ? err.message : err);
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: 'Internal server error.' });
      } else {
        res.end();
      }
    });
  });
}

function startServer(env) {
  const config = resolveServerConfig(env || process.env);
  const server = createAppServer();
  server.on('error', function (err) {
    console.error('BOQGuard failed to start:', err && err.message ? err.message : err);
    process.exitCode = 1;
  });
  server.listen(config.port, config.host, function () {
    const address = server.address();
    const actualPort = address && typeof address === 'object' ? address.port : config.port;
    const suffix = config.portWasSet
      ? ' (PORT is set; binding 0.0.0.0)'
      : ' (PORT not set; binding 127.0.0.1 by default)';
    console.log('BOQGuard listening on http://' + config.host + ':' + actualPort + suffix);
  });
  return server;
}

if (require.main === module) {
  try {
    startServer(process.env);
  } catch (err) {
    console.error('BOQGuard failed to start:', err && err.message ? err.message : err);
    process.exit(1);
  }
}

module.exports = {
  createAppServer: createAppServer,
  startServer: startServer,
  resolveServerConfig: resolveServerConfig,
  readJsonBody: readJsonBody,
  MAX_BODY_BYTES: MAX_BODY_BYTES,
  DEFAULT_HOST: DEFAULT_HOST,
  DEFAULT_PORT: DEFAULT_PORT,
  PUBLIC_HOST: PUBLIC_HOST
};
