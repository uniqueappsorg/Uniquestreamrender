'use strict';
// Run with node --test admin.test.js. The service gets a fresh SQLite database and no production credentials.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WebSocket } = require('ws');
const { randomBytes } = require('node:crypto');

test('admin controls, shared budget and open rooms', {timeout: 15000}, async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'unique-admin-'));
  const password = randomBytes(24).toString('hex');
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    cwd, env: { NODE_PATH: process.env.NODE_PATH, PORT: String(port), ADMIN_PASSWORD: password, DB_PATH: './test.db' },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  t.after(() => { server.kill(); fs.rmSync(cwd, {recursive:true, force:true}); });
  await once(server.stdout, 'data');
  const call = async (route, token = password, data, expected = 200) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/${route}`, {
      method: !data ? 'GET' : route === 'admin/config' ? 'PUT' : 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    const json = await res.json();
    assert.equal(res.status, expected, JSON.stringify(json));
    return json;
  };
  const {token} = await call('auth/guest', '', {});
  await call('admin/state', token, undefined, 401);
  const {config} = await call('admin/config', password, {
    youtubeViewerPollIntervalMs: 25000, youtubeSubscriberPollIntervalMs: 15000,
    youtubeSubscriberStatsEnabled: false, youtubeChatQuotaBudget: 100, youtubeChatSendUnits: 100
  });
  assert.equal(config.youtubeViewerPollIntervalMs, 25000);
  assert.equal(config.youtubeSubscriberPollIntervalMs, 15000);
  const reserve = async kind => (await call('youtube/quota/reserve', token, {kind})).allowed;
  assert.equal(await reserve('subscriber_poll'), false);
  const multi = await call('youtube/quota/reserve', token, {kind:'chat_send', count:2});
  assert.equal(multi.allowed, false);
  await call('youtube/quota/reserve', token, {kind:'chat_send', count:0}, 400);
  await call('admin/config', password, {youtubeSubscriberStatsEnabled:true});
  for (const op of ['subscriber_poll', 'viewer_poll', 'chat_poll', 'chat_lookup']) assert.ok(await reserve(op));
  assert.equal(await reserve('chat_send'), false);
  const {code} = await call('rooms', token, {isPublic:false});
  const state = await call('admin/state');
  assert.equal(state.quota.used, 8);
  assert.equal(state.rooms[0].code, code);
  assert.equal(state.rooms[0].members, 0);
  assert.ok(state.quota.resetsAt > Date.now());
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {headers: {Authorization:'Bearer ' + token}});
  await once(ws, 'open');
  const event = type => new Promise(resolve => ws.on('message', m => {
    if (JSON.parse(m).t === type) resolve();
  }));
  const joined = event('joined');
  ws.send(JSON.stringify({t:'join', room:code}));
  await joined;
  assert.equal((await call('admin/state')).rooms[0].members, 1);
  await call('admin/rooms/' + code + '/close', token, {}, 401);
  const closed = event('room_closed');
  await call('admin/rooms/' + code + '/close', password, {});
  await closed;
  assert.equal((await call('admin/state')).rooms.length, 0);
  await call('rooms/' + code, token, undefined, 404);
});
