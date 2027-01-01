// Tests the client with a fake WebSocket, nothing reaches AmarWave.
// dist/ is made for the Metro bundler, so Node loads the TypeScript source instead.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

require.extensions['.ts'] = (module, file) => {
  const compilerOptions = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 };
  module._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions }).outputText, file);
};

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static sent = [];

  readyState = FakeWebSocket.CONNECTING;

  constructor() {
    setImmediate(() => {
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.({});
      this.reply({ event: 'amarwave:connection_established', data: { socket_id: '123.456' } });
    });
  }

  reply(msg) {
    if (this.readyState !== FakeWebSocket.CLOSED) this.onmessage?.({ data: JSON.stringify(msg) });
  }

  send(raw) {
    const msg = JSON.parse(raw);
    if (msg.event !== 'amarwave:subscribe') return;
    FakeWebSocket.sent.push(msg.data);
    const { channel } = msg.data;
    setImmediate(() => {
      this.reply({ event: 'amarwave_internal:subscription_succeeded', channel, data: {} });
      this.reply({ event: 'message', channel, data: { text: 'hi' } });
    });
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({});
  }
}

test('connects, signs a private channel and receives an event', { timeout: 10000 }, async (t) => {
  global.WebSocket = FakeWebSocket;
  const { AmarWave } = require('../src/AmarWave.ts');
  const aw = new AmarWave({ appKey: 'test-key', appSecret: 'test-secret', cluster: 'default', forceTLS: true });
  t.after(() => aw.disconnect());

  const event = new Promise((resolve) => aw.subscribe('private-chat').bind('message', resolve));
  aw.connect();

  assert.deepEqual(await event, { text: 'hi' });
  assert.equal(FakeWebSocket.sent[0].auth, 'test-key:3bc65d5cd0a0506fdf791b8ac17654fcca6e5d98675585bcd4744a165f51146b');
});

test('members, client events and missed events', { timeout: 10000 }, async (t) => {
  global.WebSocket = FakeWebSocket;
  const { AmarWave } = require('../src/AmarWave.ts');
  const aw = new AmarWave({ appKey: 'k', appSecret: 's', reconnectDelay: 10 });
  t.after(() => aw.disconnect());
  const room = aw.subscribe('presence-room');
  assert.equal(room.sendClientEvent('typing', {}), false);
  await new Promise((resolve) => room.bind('message', resolve));

  const server = (event, data, id) => aw._ws.reply({ event, channel: 'presence-room', data, id });
  const me = room.me.user_id;
  server('amarwave_internal:subscription_succeeded', { presence: { count: 1, ids: [me], hash: { [me]: {} } } }, '5-0');
  const log = [];
  room.bind('member_added', (m) => log.push(`+${m.user_id} ${room.memberCount}`));
  room.bind('member_removed', (m) => log.push(`-${m.user_id} ${room.memberCount}`));
  server('amarwave_internal:member_added', { user_id: 'ali', user_info: { name: 'Ali' } });
  assert.deepEqual(room.members.ali, { name: 'Ali' });
  server('amarwave_internal:member_removed', { user_id: 'ali' });
  assert.deepEqual(log, ['+ali 2', '-ali 1']);

  let sent;
  aw._ws.send = (raw) => { sent = JSON.parse(raw); };
  assert.equal(room.sendClientEvent('typing', { on: true }), true);
  assert.deepEqual(sent, { event: 'client-typing', channel: 'presence-room', data: { on: true } });

  server('message', {}, '7-0');
  aw._ws.close();
  await new Promise((resolve) => room.bind('subscribed', resolve));
  assert.equal(FakeWebSocket.sent.at(-1).last_event_id, '7-0');
});

test('finds the server with the URL of React Native 0.80, which gives no hostname for wss://', () => {
  const { AmarWave } = require('../src/AmarWave.ts');
  const { URL } = globalThis;
  globalThis.URL = class {
    constructor(url) { this.url = url; }
    get hostname() { return this.url.match(/^https?:\/\/([^:/?#]+)/)?.[1] ?? ''; }
    get port() { return this.url.match(/:(\d+)(?=[/?#]|$)/)?.[1] ?? ''; }
  };
  try {
    const aw = new AmarWave({ appKey: 'k' });
    assert.match(aw._buildWsURL(), /^wss:\/\/amarwave\.com\/ws\?/);
    assert.equal(aw.apiUrl, 'https://amarwave.com');
  } finally {
    globalThis.URL = URL;
  }
});

test('TLS is on by default, and off only for a local server', () => {
  const { AmarWave } = require('../src/AmarWave.ts');
  const urls = (config) => {
    const aw = new AmarWave({ appKey: 'k', ...config });
    let api;
    const { fetch } = globalThis;
    globalThis.fetch = async (url) => { api = url; return { ok: true }; };
    aw.publish('c', 'e', {});
    globalThis.fetch = fetch;
    return [aw._buildWsURL().split('/ws?')[0], api.replace('/api/v1/trigger', '')];
  };
  const tls = (config) => urls(config).map((url) => /^(wss|https):/.test(url));
  const on = [true, true];
  const off = [false, false];

  assert.deepEqual(urls({}), ['wss://amarwave.com', 'https://amarwave.com']);
  assert.deepEqual(urls({ cluster: 'default' }), ['wss://amarwave.com', 'https://amarwave.com']);
  assert.deepEqual(urls({ cluster: 'local' }), ['ws://localhost:3001', 'http://localhost:8000']);
  for (const host of ['localhost', 'app.localhost', '127.0.0.1', '127.8.8.8', '::1', '10.0.2.2', '192.168.1.5', '172.16.0.9', '172.31.255.1']) {
    assert.deepEqual(tls({ wsHost: host, apiHost: host, apiPort: 8000 }), off, host);
    assert.deepEqual(tls({ wsHost: host, apiHost: host, apiPort: 8000, forceTLS: true }), on, host);
  }
  for (const host of ['realtime.example.com', '172.15.0.1', '172.32.0.1', '11.0.0.1', '192.169.1.1', '10.example.com', 'localhost.example.com', '10.0.0.1.example.com']) {
    assert.deepEqual(tls({ wsHost: host, apiHost: host, apiPort: 8000 }), on, host);
    assert.deepEqual(tls({ wsHost: host, apiHost: host, apiPort: 8000, forceTLS: false }), off, host);
  }
  // Only wsHost: the API uses the same host
  assert.deepEqual(urls({ wsHost: 'realtime.example.com' }), ['wss://realtime.example.com', 'https://realtime.example.com']);
  assert.deepEqual(urls({ wsHost: '10.0.2.2', wsPort: 3001, apiPort: 8000 }), ['ws://10.0.2.2:3001', 'http://10.0.2.2:8000']);
  assert.deepEqual(urls({ wsHost: 'realtime.example.com', apiHost: 'api.example.com' }), ['wss://realtime.example.com', 'https://api.example.com']);
  // Each address is checked by itself
  assert.deepEqual(tls({ apiHost: 'localhost', apiPort: 8000 }), [true, false]);
  assert.equal(urls({ forceTLS: false })[0], 'ws://amarwave.com');
});

test('Beams saves the phone, its interests and its user', async () => {
  const { AmarWave } = require('../src/AmarWave.ts');
  // A small copy of the server
  const server = { devices: {}, next: 1, calls: [], reports: [] };
  const { fetch } = globalThis;
  globalThis.fetch = async (url, { body, headers }) => {
    const req = JSON.parse(body);
    const answer = (status, json) => ({ ok: status < 300, status, json: async () => json });
    server.calls.push(url);
    if (url === 'https://shop.example.com/beams/auth') {
      return headers.Authorization === 'Bearer ali' ? answer(200, { auth: `KEY:${req.device_id}|${req.user_id}` }) : answer(404, {});
    }
    assert.equal(req.app_key, 'KEY');
    if (url === 'https://amarwave.com/api/v1/beams/browser/reports') {
      server.reports.push(`${req.report} ${req.event}`);
      if (req.report === 'offline') throw new TypeError('Network request failed');
      return answer(200, {});
    }
    const path = url.replace('https://amarwave.com/api/v1/beams/browser/devices', '');
    if (path === '') {
      let device = server.devices[req.device_id];
      const known = device && device.token === req.token;
      if (!known) device = server.devices[server.next] = { device_id: String(server.next++), token: 'secret', user_id: '', interests: [] };
      device.fcm = `${req.platform}:${req.fcm_token}`;
      const { token, fcm, ...view } = device;
      return answer(200, { data: known ? view : { ...view, token } });
    }
    const [, id, what] = path.split('/');
    const device = server.devices[id];
    if (!device || device.token !== req.token) return answer(404, { message: 'device not found' });
    if (what === 'delete') { delete server.devices[id]; return answer(200, {}); }
    if (what === 'user') {
      if (req.user_id && req.auth !== `KEY:${id}|${req.user_id}`) return answer(403, { message: 'the signature from your server is not valid' });
      device.user_id = req.user_id;
    }
    if (what === 'interests') {
      device.interests = [...device.interests.filter((n) => !req.remove?.includes(n)), ...(req.add ?? [])];
    }
    return answer(200, { data: { device_id: id, user_id: device.user_id, interests: device.interests } });
  };

  try {
    const saved = new Map();
    const storage = {
      getItem: async (k) => saved.get(k) ?? null,
      setItem: async (k, v) => { saved.set(k, v); },
      removeItem: async (k) => { saved.delete(k); },
    };
    const aw = new AmarWave({ appKey: 'KEY' });
    const options = { storage, authEndpoint: 'https://shop.example.com/beams/auth', auth: { headers: { Authorization: 'Bearer ali' } } };
    const beams = aw.beams(options);

    assert.equal(await beams.getState(), null);
    await assert.rejects(beams.addInterest('news'), /Call start\(\) first/);
    await assert.rejects(beams.start('t1', 'web'), /android/);
    assert.deepEqual(await beams.start('t1', 'android'), { deviceId: '1', userId: null, interests: [] });
    await Promise.all([beams.addInterest('news'), beams.addInterest('sport'), beams.addInterest('news'), beams.setUser('ali')]);
    await beams.removeInterest('sport');
    assert.deepEqual(await beams.getState(), { deviceId: '1', userId: 'ali', interests: ['news'] });

    // After a restart nothing is asked, and a new Firebase token keeps the device
    const calls = server.calls.length;
    const again = aw.beams(options);
    await again.start('t1', 'android');
    await again.addInterest('news');
    assert.equal(server.calls.length, calls);
    await again.start('t2', 'android');
    assert.equal(server.devices[1].fcm, 'android:t2');
    await again.addInterest('music');
    await again.removeInterest('music');
    assert.deepEqual(await again.getState(), { deviceId: '1', userId: 'ali', interests: ['news'] });

    // The server deleted the device
    server.devices = {};
    await again.addInterest('sport');
    assert.deepEqual(await again.getState(), { deviceId: '2', userId: null, interests: ['news', 'sport'] });

    // The customer's server says no. Its 404 must not look like a missing device
    const before = server.next;
    await assert.rejects(aw.beams({ ...options, auth: {} }).setUser('sara'), /did not confirm/);
    await assert.rejects(aw.beams({ storage }).setUser('sara'), /authEndpoint/);
    assert.equal(server.next, before);

    await again.stop();
    assert.equal(await again.getState(), null);
    assert.deepEqual(server.devices, {});

    await again.opened({ amarwave_report: 'c1', url: '/inbox' });
    await again.delivered({ amarwave_report: 'c1' });
    await again.opened({ amarwave_report: 'offline' });
    for (const other of [undefined, null, {}, { amarwave_report: '' }]) await again.opened(other);
    assert.deepEqual(server.reports, ['c1 opened', 'c1 delivered', 'offline opened']);
  } finally {
    globalThis.fetch = fetch;
  }
});

test('signs in, gets its events, and stays away when the server disconnects the user', { timeout: 10000 }, async (t) => {
  // Works like the real server for one user
  const seen = [];
  let sockets = 0;
  let refuse = false;
  class UserSocket extends FakeWebSocket {
    constructor() { super(); sockets++; UserSocket.last = this; }
    send(raw) {
      const msg = JSON.parse(raw);
      seen.push(msg);
      if (msg.event === 'amarwave:signin') {
        this.reply(refuse
          ? { event: 'amarwave:error', data: { message: 'user sign-in failed', code: 4009 } }
          : { event: 'amarwave:signin_success', data: { user_data: msg.data.user_data } });
      }
      if (msg.event !== 'amarwave:subscribe') return;
      const { channel } = msg.data;
      this.reply({ event: 'amarwave_internal:subscription_succeeded', channel, data: {}, id: '5-0' });
      if (channel === 'cache-empty') setImmediate(() => this.reply({ event: 'amarwave:cache_miss', channel, data: {} }));
      else this.reply({ event: 'order', channel, data: { n: 1 }, id: '6-0' });
    }
  }
  let appState;
  let network;
  const Module = require('node:module');
  const load = Module._load;
  Module._load = function (name, ...rest) {
    if (name === 'react-native') return { AppState: { addEventListener: (_, fn) => { appState = fn; return { remove() {} }; } } };
    if (name === '@react-native-community/netinfo') return { default: { addEventListener: (fn) => { network = fn; return () => {}; } } };
    return load.call(this, name, ...rest);
  };
  const { fetch } = globalThis;
  globalThis.fetch = async (url, { body, headers }) => {
    assert.equal(url, 'https://shop.example.com/user-auth');
    assert.equal(headers.Authorization, 'Bearer ali');
    assert.equal(JSON.parse(body).socket_id, '123.456');
    return { ok: true, json: async () => ({ auth: 'k:sig', user_data: '{"id":"7","name":"Ali"}' }) };
  };
  t.after(() => { Module._load = load; globalThis.fetch = fetch; });
  global.WebSocket = UserSocket;

  const { AmarWave } = require('../src/AmarWave.ts');
  const aw = new AmarWave({
    appKey: 'k', reconnectDelay: 10, userAuthEndpoint: 'https://shop.example.com/user-auth', auth: { headers: { Authorization: 'Bearer ali' } },
  });
  t.after(() => aw.destroy());
  const got = [];
  aw.user.bind_global((event, data) => got.push([event, data]));
  const next = () => new Promise((resolve) => { const fn = (d) => { aw.user.unbind('order', fn); resolve(d); }; aw.user.bind('order', fn); });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  let order = next();
  aw.signin();
  assert.deepEqual(await order, { n: 1 });
  assert.equal(aw.user.id, '7');
  assert.deepEqual(got[0], ['signed_in', { id: '7', name: 'Ali' }]);
  assert.equal(aw.channel('#server-to-user-7'), null);

  // No channel, only the sign-in: it must come back too
  assert.ok(appState && network, 'the app state and the network are watched');
  order = next();
  appState('background');
  assert.equal(aw.user.id, null);
  appState('active');
  await order;
  order = next();
  network({ isConnected: false });
  network({ isConnected: true });
  await order;
  assert.equal(seen.filter((m) => m.event === 'amarwave:subscribe').at(-1).data.last_event_id, '6-0');
  await new Promise((resolve) => aw.subscribe('cache-empty').bind('cache_miss', resolve));

  // The server disconnects the user: neither the app state nor the network brings it back
  const count = sockets;
  UserSocket.last.reply({ event: 'amarwave:disconnected', data: { reason: 'user_disconnected', code: 4009 } });
  UserSocket.last.close();
  appState('background');
  appState('active');
  network({ isConnected: false });
  network({ isConnected: true });
  await wait(60);
  assert.equal(sockets, count);
  assert.equal(aw.state, 'disconnected');

  // connect() does, and a refused sign-in is told
  refuse = true;
  aw.bind('error', () => {});
  const failed = new Promise((resolve) => aw.user.bind('error', resolve));
  aw.connect();
  assert.equal(await failed, 'user sign-in failed');
  assert.equal(aw.user.id, null);
});

test('live subscriber count and who is online', { timeout: 10000 }, async (t) => {
  class LiveSocket extends FakeWebSocket {
    send(raw) {
      const { event, data: { channel } } = JSON.parse(raw);
      if (event !== 'amarwave:subscribe') return;
      this.reply({ event: 'amarwave_internal:subscription_succeeded', channel, data: {} });
      setImmediate(() => {
        this.reply({ event: 'amarwave_internal:watchlist_events', data: { events: [{ name: 'online', user_ids: ['1', '2'] }, { name: 'offline', user_ids: ['1'] }] } });
        this.reply({ event: 'amarwave_internal:subscription_count', channel, data: { subscription_count: 125 } });
      });
    }
  }
  global.WebSocket = LiveSocket;
  const { AmarWave } = require('../src/AmarWave.ts');
  const aw = new AmarWave({ appKey: 'k' });
  t.after(() => aw.destroy());
  const seen = [];
  aw.user.watchlist.bind_global((event, ids) => seen.push([event, ids]));
  const news = aw.subscribe('news');
  assert.equal(await new Promise((resolve) => news.bind('subscription_count', resolve)), 125);
  assert.equal(news.subscriptionCount, 125);
  assert.deepEqual(seen, [['online', ['1', '2']], ['offline', ['1']]]);
  assert.deepEqual(aw.user.watchlist.online, ['2']);
});

test('app in the background, network changes and a bad network', { timeout: 10000 }, async (t) => {
  let appState;
  let network;
  const Module = require('node:module');
  const load = Module._load;
  Module._load = function (name, ...rest) {
    if (name === 'react-native') return { AppState: { addEventListener: (_, fn) => { appState = fn; return { remove() {} }; } } };
    if (name === '@react-native-community/netinfo') return { default: { addEventListener: (fn) => { network = fn; return () => {}; } } };
    return load.call(this, name, ...rest);
  };
  // Like a phone: closing takes a while, and a dead socket says nothing at all.
  const sockets = [];
  let dead = false;
  class PhoneSocket extends FakeWebSocket {
    constructor() { super(); sockets.push(this); this.dead = dead; }
    reply(msg) { if (!this.dead) super.reply(msg); }
    send(raw) {
      if (JSON.parse(raw).event === 'amarwave:ping') this.reply({ event: 'amarwave:pong', data: {} });
      else super.send(raw);
    }
    close() { this.readyState = FakeWebSocket.CLOSING; setTimeout(() => super.close(), 30); }
  }
  let answers = [503, 200];
  const { fetch } = globalThis;
  globalThis.fetch = async () => {
    const status = answers.shift();
    if (!status) throw new TypeError('Network request failed');
    return { ok: status === 200, status, json: async () => ({ auth: 'k:sig' }) };
  };
  t.after(() => { Module._load = load; globalThis.fetch = fetch; });
  global.WebSocket = PhoneSocket;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const until = async (what, check) => { for (let i = 0; !check(); i++) { assert.ok(i < 200, `timeout: ${what}`); await wait(5); } };

  const { AmarWave } = require('../src/AmarWave.ts');
  const aw = new AmarWave({ appKey: 'k', reconnectDelay: 5, maxReconnectDelay: 20, pongTimeout: 40, connectTimeout: 60, authEndpoint: 'https://shop.example.com/auth' });
  t.after(() => aw.destroy());
  aw.bind('error', () => {});
  network({ isConnected: null, type: 'unknown' });
  network({ isConnected: true, type: 'wifi' });
  assert.equal(sockets.length, 0);
  const room = aw.subscribe('private-room').bind('error', () => {});
  await until('subscribed after a failed login', () => room.subscribed);

  // Closed and opened again before the old socket is gone
  answers = [200];
  appState('background');
  assert.equal(aw.state, 'disconnected');
  appState('active');
  await until('subscribed again', () => room.subscribed);
  await wait(60);
  assert.equal(room.subscribed, true, 'the old socket must not close the new connection');
  assert.equal(sockets.length, 2);

  // From Wi-Fi to mobile data: the old connection is dead
  answers = [200];
  sockets[1].dead = true;
  network({ isConnected: true, type: 'cellular' });
  await until('a new connection', () => sockets.length === 3 && room.subscribed);

  // No network: it waits, and the background does not change that
  network({ isConnected: false, type: 'none' });
  appState('background');
  appState('active');
  await wait(60);
  assert.equal(sockets.length, 3);
  dead = true; // the first try hangs
  network({ isConnected: true, type: 'cellular' });
  await until('a try that hangs', () => sockets.length === 4);
  dead = false;
  answers = [200];
  await until('back', () => room.subscribed);

  // After disconnect() nothing brings it back
  aw.disconnect();
  const count = sockets.length;
  appState('background');
  appState('active');
  network({ isConnected: false, type: 'none' });
  network({ isConnected: true, type: 'wifi' });
  await wait(60);
  assert.equal(sockets.length, count);
});

test('a network that blocks WebSocket: connects without it', { timeout: 10000 }, async (t) => {
  let tries = 0;
  global.WebSocket = class {
    static CONNECTING = 0;
    static OPEN = 1;
    constructor() { this.readyState = 0; tries++; setImmediate(() => { this.readyState = 3; this.onerror?.({}); this.onclose?.({ code: 1006 }); }); }
    close() {}
  };
  const realFetch = global.fetch;
  t.after(() => { global.fetch = realFetch; });
  const posts = [];
  let waiting = [];
  let wake = () => {};
  let n = 1;
  const push = (...m) => { waiting.push(...m); wake(); };
  global.fetch = async (url, { body, signal }) => {
    const action = new URL(url).pathname.replace('/ws/poll/', '');
    const reply = (value, status = 200) => ({ ok: status < 300, status, text: async () => (value ? JSON.stringify(value) : '') });
    posts.push([action, body && JSON.parse(body)]);
    if (action === 'open') {
      n = 1;
      return reply({ session: 'secret', n, messages: [{ event: 'amarwave:connection_established', data: '{"socket_id":"1.5"}' }] });
    }
    if (action === 'send') {
      for (const m of JSON.parse(body).messages) {
        if (m.event === 'amarwave:subscribe') push({ event: 'amarwave_internal:subscription_succeeded', channel: m.data.channel, data: '{}' });
      }
      return reply(null, 204);
    }
    if (action === 'receive') {
      if (!waiting.length) await new Promise((resolve, reject) => { wake = resolve; signal.onabort = () => reject(new Error('aborted')); });
      return reply({ n: ++n, messages: waiting.splice(0) });
    }
    return reply(null, 204);
  };

  const { AmarWave } = require('../src/AmarWave.ts');
  const aw = new AmarWave({ appKey: 'k', wsHost: 'blocked.test' });
  t.after(() => aw.disconnect());
  const errors = [];
  aw.bind('error', (e) => errors.push(e.message));
  const news = aw.subscribe('news');
  await news.once('subscribed');
  assert.equal(aw.transport, 'http');
  const order = news.once('order');
  push({ event: 'order', channel: 'news', data: '{"n":1}', id: '1-0' });
  assert.deepEqual(await order, { n: 1 });
  assert.deepEqual(errors, []);
  assert.deepEqual(posts[0][0], 'open');

  aw.disconnect();
  assert.deepEqual(posts.at(-1), ['close', { session: 'secret' }]);
  waiting = [];
  aw.connect();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(aw.state, 'connected');
  assert.equal(tries, 1, 'the block is remembered');
});
