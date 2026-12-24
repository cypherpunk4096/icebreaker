// SPDX-License-Identifier: GPL-3.0-or-later
// server.js: the icebreaker interface on this machine, with the Node engine behind it.
// Pure Node.js (node:http, node:fs), no dependencies. It listens on the loopback address only,
// so nothing outside this computer can reach it, and it sends nothing anywhere.
// Copyright (C) 2026 Professor Codephreak and the cypherpunk4096 contributors. See LICENSE.
//
//   node server.js            or            node icebreaker.mjs serve --port 4096
//
// The page is a display: the engine in this process does the work on worker threads and reports
// it over one event stream (GET /events). The page asks for things with small POSTs.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { Icebreaker, CORES, TOTAL_MEMORY, MEMORY_STEPS, DEFAULTS, STAGES, SHOR_KEYS, RHYTHM_KEYS, qubitsFor, ramFor } from './lib/engine.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
// the only files this server will ever send: a fixed list, never a path taken from the request
const FILES = {
  '/': ['ui/index.html', 'text/html; charset=utf-8'], '/ui.js': ['ui/ui.js', 'text/javascript; charset=utf-8'],
  '/styled.css': ['styled.css', 'text/css; charset=utf-8'], '/ice.css': ['ice.css', 'text/css; charset=utf-8'],
  '/theme.js': ['theme.js', 'text/javascript; charset=utf-8'], '/ethkey.js': ['ethkey.js', 'text/javascript; charset=utf-8'], '/LICENSE': ['LICENSE', 'text/plain; charset=utf-8'],
};
for (const name of ['server.js', 'icebreaker.mjs', 'lib/engine.mjs', 'lib/worker.mjs', 'lib/maths.mjs', 'ui/ui.js'])
  FILES['/source/' + name] = [name, 'text/plain; charset=utf-8'];          // read what you are running

export function serve({ port = 4096, settings = {}, seed } = {}) {
  const ice = new Icebreaker(settings, seed);
  const clients = new Set(), recent = [];                                  // recent: replayed to a page that connects mid-run
  const measured = [];
  const send = (event, data) => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    if (event === 'sheet') for (let i = recent.length - 1; i >= 0; i--) if (recent[i].exp === data.exp && recent[i].kind !== 'figure') recent.splice(i, 1);
    if (['sheet', 'step', 'update', 'stage', 'figure', 'status'].includes(event)) { recent.push({ exp: data.exp, kind: event, frame }); if (recent.length > 400) recent.shift(); }
    for (const client of clients) client.write(frame);
  };
  for (const event of ['sheet', 'step', 'update', 'stage', 'figure', 'live', 'status', 'settings']) ice.on(event, (data) => send(event, data));
  ice.on('measured', (entry) => { measured.push(entry); if (measured.length > 50) measured.shift(); send('measured', measured); });

  const state = () => ({ cores: CORES, totalMemory: TOTAL_MEMORY, memorySteps: MEMORY_STEPS, defaults: DEFAULTS, settings: ice.settings, stages: STAGES,
    shorKeys: SHOR_KEYS.map((N) => ({ N, qubits: qubitsFor(N), memory: ramFor(qubitsFor(N)) })), rhythmKeys: RHYTHM_KEYS,
    wall: Icebreaker.ladder(), running: ice.running, node: process.version, platform: `${process.platform} ${process.arch}`, measured });
  const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
  const fail = (run) => Promise.resolve().then(run).catch((error) => send('problem', { text: error.message }));

  const server = http.createServer(async (req, res) => {
    // Only this machine, and only this page: a request must name the loopback host, and a POST must
    // come from this server's own page. That stops any other website from driving the engine.
    const host = req.headers.host || '', own = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!own.includes(host)) return json(res, 403, { error: 'this server answers only on its loopback address' });
    const url = new URL(req.url, `http://${host}`);
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('content-security-policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'");
    if (req.method === 'GET') {
      if (url.pathname === '/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write(`event: state\ndata: ${JSON.stringify(state())}\n\n`);
        for (const item of recent) res.write(item.frame);
        clients.add(res); req.on('close', () => clients.delete(res));
        return;
      }
      if (url.pathname === '/state') return json(res, 200, state());
      const file = FILES[url.pathname];
      if (!file) return json(res, 404, { error: 'not found' });
      res.writeHead(200, { 'content-type': file[1], 'cache-control': 'no-store' });
      return res.end(await readFile(path.join(ROOT, file[0])));
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'GET or POST' });
    if (!own.map((h) => 'http://' + h).includes(req.headers.origin || '')) return json(res, 403, { error: 'POST only from this page' });
    let body = '';
    for await (const chunk of req) { body += chunk; if (body.length > 4096) return json(res, 413, { error: 'too large' }); }
    let data = {};
    try { data = body ? JSON.parse(body) : {}; } catch { return json(res, 400, { error: 'the body must be JSON' }); }
    const whole = (x) => (Number.isInteger(x) ? x : undefined);
    switch (url.pathname) {
      case '/limits': return json(res, 200, ice.setSettings({ threads: whole(data.threads), share: whole(data.share), memoryMB: whole(data.memoryMB) }));
      case '/stop': return json(res, 200, { stopped: ice.stop() });
      case '/run/rhythm': fail(() => ice.rhythm(whole(data.N) ?? 15)); return json(res, 202, { started: 'rhythm' });
      case '/run/curve': fail(() => ice.curve()); return json(res, 202, { started: 'curve' });
      case '/run/slow': case '/run/shor':
        if (ice.running) return json(res, 409, { error: 'another experiment is running: stop it first' });
        fail(() => (url.pathname === '/run/slow' ? ice.slow() : ice.shor(whole(data.N) ?? 143)));
        return json(res, 202, { started: url.pathname.slice(5) });
      default: return json(res, 404, { error: 'not found' });
    }
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`icebreaker is at http://127.0.0.1:${port}/  (this machine only; Ctrl-C to stop)`);
    console.log(`limits: ${ice.settings.threads} of ${CORES} threads at ${ice.settings.share}%, ${ice.settings.memoryMB} MB ceiling. Change them on the page.`);
  });
  server.on('error', (error) => { console.error(`icebreaker: ${error.code === 'EADDRINUSE' ? `port ${port} is in use; try --port` : error.message}`); process.exit(1); });
  process.on('SIGINT', () => { ice.stop(); for (const client of clients) client.end(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 500).unref(); });
  return { server, ice };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) serve({ port: Number(process.env.PORT) || 4096 });
