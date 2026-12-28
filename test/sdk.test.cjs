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
