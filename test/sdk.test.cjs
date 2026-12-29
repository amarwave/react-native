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
    this.onmessage?.({ data: JSON.stringify(msg) });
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
  const server = { devices: {}, next: 1, calls: [] };
  const { fetch } = globalThis;
  globalThis.fetch = async (url, { body, headers }) => {
    const req = JSON.parse(body);
    const answer = (status, json) => ({ ok: status < 300, status, json: async () => json });
    server.calls.push(url);
    if (url === 'https://shop.example.com/beams/auth') {
      return headers.Authorization === 'Bearer ali' ? answer(200, { auth: `KEY:${req.device_id}|${req.user_id}` }) : answer(404, {});
    }
    assert.equal(req.app_key, 'KEY');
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
  } finally {
    globalThis.fetch = fetch;
  }
});
