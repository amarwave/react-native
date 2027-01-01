// The rules of a call, with a small imitation of AmarWave, the media server and the
// phone. Picture and sound need a real phone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const ts = require('typescript');

for (const kind of ['.ts', '.tsx']) {
  require.extensions[kind] = (module, file) => {
    const compilerOptions = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true };
    module._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions }).outputText, file);
  };
}

const names = new Proxy({}, { get: (_, k) => k });
const listeners = () => {
  const all = new Set();
  return { all, tell: (x) => [...all].forEach((fn) => fn(x)), addEventListener: (_e, fn) => { all.add(fn); return { remove: () => all.delete(fn) }; } };
};
const phone = { log: [], outputs: ['speaker', 'earpiece'], app: listeners(), button: listeners(), answer: listeners(), tasks: {}, answered: null };
const note = (name) => async (...args) => { phone.log.push([name, ...args]); };

class FakeRoom {
  static all = [];
  handlers = {}; published = []; remoteParticipants = new Map(); closed = false; cameras = [];
  localParticipant = {
    identity: 'ali',
    getTrackPublication: (source) => this.published.find((p) => p.source === source),
    publishTrack: async (track) => { this.published.push({ track, kind: track.kind, source: track.kind === 'video' ? 'Camera' : 'Microphone', isMuted: false }); },
    setCameraEnabled: async (on) => { this.cameras.push(on); this.published.find((p) => p.source === 'Camera').isMuted = !on; },
  };
  constructor(options) { this.options = options; FakeRoom.all.push(this); }
  on(e, fn) { this.handlers[e] = fn; return this; }
  async connect(url, token) { this.at = [url, token]; if (FakeRoom.broken) throw new Error('no way'); }
  async disconnect() { this.closed = true; }
}

const fakes = {
  'react-native': {
    Platform: { OS: 'android' }, AppState: phone.app, View: 'View', Text: 'Text',
    DeviceEventEmitter: { addListener: (e, fn) => (e === 'AmarWaveCallAnswer' ? phone.answer : phone.button).addEventListener(e, fn) },
    AppRegistry: { registerHeadlessTask: (name, get) => { phone.tasks[name] = get(); } },
    NativeModules: { AmarWaveCall: { start: note('service'), stop: () => { phone.log.push(['service off']); },
      setRinging: (...a) => { phone.ringing = a; }, setNames: (n) => { phone.names = n; }, over: () => { phone.over++; },
      stopRinging: (id) => { phone.quiet = id; }, takeAnswered: async () => { const a = phone.answered; phone.answered = null; return a; },
      canFillLockScreen: async () => false, openLockScreenSettings: () => { phone.settings = true; } } },
  },
  '@livekit/react-native': {
    registerGlobals: note('globals'), AndroidAudioTypePresets: { communication: 'communication' },
    AudioSession: { configureAudio: note('configure'), startAudioSession: note('sound on'), stopAudioSession: note('sound off'), selectAudioOutput: note('output'), getAudioOutputs: async () => phone.outputs },
  },
  '@livekit/react-native-webrtc': { RTCView: 'RTCView' },
  'livekit-client': { Room: FakeRoom, RoomEvent: names, Track: { Source: names }, VideoPresets: { h540: { resolution: {} } }, createLocalTracks: (o) => phone.tracks(o) },
};
const load = Module._load;
Module._load = function (name, ...rest) { return fakes[name] ?? load.call(this, name, ...rest); };

const { AmarWaveCalls, CallsError } = require('../src/calls/index.ts');

const tick = () => new Promise((r) => setImmediate(r));
const later = async (n = 8) => { for (let i = 0; i < n; i++) await tick(); };
const AUTH = 'https://shop.test/call/auth';

function setup(t, { deny, only, answer, notification, ringing } = {}) {
  FakeRoom.all = []; FakeRoom.broken = false; phone.log = []; phone.app.all.clear(); phone.button.all.clear(); phone.answer.all.clear(); phone.over = 0; phone.quiet = null; phone.app.currentState = 'active';
  const binds = {}, posts = [], tracks = [], open = [];
  const aw = { apiUrl: 'https://api.test', user: { id: 'ali', bind: (e, fn) => { binds[e] = fn; } }, _keepOpen: (on) => { if (on !== open.at(-1)) open.push(on); } };
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  const view = (more) => ({ id: 'c1', video: false, by: 'ali', people: { ali: 'in', sara: 'ringing' }, version: 1, key: 'KEY', ...more });
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    posts.push([url, body, init.headers]);
    const [status, json] = await answer?.(url, body, view) || (url === AUTH
      ? [200, { auth: 'k:sig', call: 'ORDER' }]
      : [200, { data: { call: view({ video: tracks.length > 1 }), pass: { url: 'wss://media', token: 'PASS' } } }]);
    return { ok: status < 300, status, json: async () => json };
  };
  phone.tracks = async (o) => {
    if (deny) throw Object.assign(new Error('x'), { name: deny });
    const made = ['audio', 'video'].filter((k) => o[k] && (!only || k === only)).map((kind) => ({
      kind, stopped: false, asked: o[kind], stop() { this.stopped = true; }, async restartTrack(to) { this.asked = to; } }));
    tracks.push(...made);
    return made;
  };
  const calls = new AmarWaveCalls(aw, { authEndpoint: AUTH, auth: { headers: { 'X-Token': 'T' } }, notification, ringing });
  return { calls, posts, tracks, open, view, news: (more) => binds['aw-call'](view(more)), signedIn: () => binds.signed_in(), aw };
}

test('a call: asks the own server, rings, connects, hears the answer, hangs up', async (t) => {
  const x = setup(t);
  const call = await x.calls.start('sara', { video: true });
  assert.deepEqual(x.posts.map((p) => [p[0], p[1]]), [
    [AUTH, { to: ['sara'], video: true }],
    ['https://api.test/api/v1/calls', { auth: 'k:sig', call: 'ORDER' }],
  ]);
  assert.equal(x.posts[0][2]['X-Token'], 'T');
  assert.equal(x.posts[1][2]['X-Token'], undefined, 'headers of the app do not go to AmarWave');
  assert.equal(x.calls.current, call);
  await later();
  assert.equal(call.state, 'connected');
  assert.deepEqual(FakeRoom.all[0].at, ['wss://media', 'PASS']);
  assert.deepEqual(FakeRoom.all[0].published.map((p) => p.kind), ['audio', 'video']);

  const people = [];
  call.on('people', (p) => people.push(p.sara));
  x.news({ version: 3, people: { ali: 'in', sara: 'in' } });
  x.news({ version: 2, people: { ali: 'in', sara: 'ringing' } }); // came too late
  assert.deepEqual(people, ['in']);
  await assert.rejects(x.calls.start('nila'), /call already/);

  let reason;
  call.on('ended', (r) => { reason = r; });
  await call.hangUp();
  assert.equal(reason, 'hung up');
  assert.deepEqual(x.posts.at(-1).slice(0, 2), ['https://api.test/api/v1/calls/c1/leave', { user_id: 'ali', key: 'KEY' }]);
  assert.ok(FakeRoom.all[0].closed && x.tracks.every((k) => k.stopped));
  assert.equal(x.calls.current, null);
  x.news({ version: 4, ended: 'hung up' });
  assert.equal(x.calls.current, null);
});

test('nobody rings when the microphone is not allowed', async (t) => {
  for (const [name, text] of [['NotAllowedError', /not allowed/], ['NotFoundError', /No microphone/], ['NotReadableError', /in use/]]) {
    const x = setup(t, { deny: name });
    await assert.rejects(x.calls.start(['sara']), (e) => e instanceof CallsError && text.test(e.message));
    assert.equal(x.posts.length, 0);
    assert.equal(x.calls.current, null);
  }
});

test('refused by the own server or by AmarWave: the microphone is off again', async (t) => {
  const own = setup(t, { answer: (url) => url === AUTH && [403, { message: 'sara blocked you' }] });
  await assert.rejects(own.calls.start('sara'), (e) => e.status === 403 && e.message === 'sara blocked you');
  assert.ok(own.tracks[0].stopped);
  const strange = setup(t, { answer: () => [200, null] });
  await assert.rejects(strange.calls.start('sara'), /authorizeCall/);
  const aw = setup(t, { answer: (url) => url !== AUTH && [409, { message: 'you are in another call' }] });
  await assert.rejects(aw.calls.start('sara'), (e) => e.status === 409);
  assert.ok(aw.tracks[0].stopped && !aw.calls.current);
});

test('everybody busy: ended at once, also for a listener that comes later', async (t) => {
  const x = setup(t, { answer: (url, _b, view) => url !== AUTH && [200, { data: { call: view({ ended: 'busy' }), pass: null } }] });
  const call = await x.calls.start('sara');
  assert.deepEqual([call.state, call.endReason], ['ended', 'busy']);
  assert.ok(x.tracks[0].stopped);
  assert.equal(await new Promise((r) => call.on('ended', r)), 'busy');
});

test('an answer that is faster than the start is not lost', async (t) => {
  let x;
  x = setup(t, { answer: (url) => { if (url !== AUTH) x.news({ version: 2, people: { ali: 'in', sara: 'in' } }); } });
  const call = await x.calls.start('sara');
  assert.equal(call.people.sara, 'in');
  x = setup(t, { answer: (url) => { if (url !== AUTH) x.news({ version: 2, ended: 'rejected' }); } });
  const over = await x.calls.start('sara');
  assert.equal(over.endReason, 'rejected');
  assert.ok(x.tracks[0].stopped && FakeRoom.all.length === 0);
});

const ring = { by: 'sara', people: { ali: 'ringing', sara: 'in' } };

test('an incoming call: accept, and removed by the caller', async (t) => {
  const x = setup(t, { answer: (url, _b, view) => url.endsWith('/accept') && [200, { data: { call: view({ version: 2, people: { ali: 'in', sara: 'in' } }), pass: { url: 'u', token: 't' } } }] });
  let call;
  x.calls.on('incoming', (c) => { call = c; });
  x.news(ring);
  assert.deepEqual([call.from, call.state, call.video], ['sara', 'incoming', false]);
  const accepting = call.accept();
  await assert.rejects(call.accept(), /not ringing/); // a second click
  await accepting;
  await later();
  assert.equal(call.state, 'connected');
  x.news({ version: 3, people: { ali: 'removed', sara: 'in' } });
  assert.equal(call.endReason, 'removed');
  assert.ok(FakeRoom.all[0].closed);
});

test('an incoming call that nobody answers here', async (t) => {
  for (const [more, reason] of [
    [{ version: 2, people: { ali: 'missed', sara: 'left' }, ended: 'cancelled' }, 'missed'],
    [{ version: 2, people: { ali: 'missed', sara: 'in', nila: 'in' } }, 'missed'],
    [{ version: 2, people: { ali: 'in', sara: 'in' } }, 'answered on another device'],
  ]) {
    const x = setup(t);
    x.news(ring);
    const { current } = x.calls;
    x.news({ ...ring, ...more });
    assert.equal(current.endReason, reason);
    assert.equal(x.calls.current, null);
  }
  const x = setup(t);
  x.news(ring);
  await x.calls.current.reject();
  assert.match(x.posts[0][0], /c1\/reject$/);
  x.news({ ...ring, version: 1, ended: 'ended' }); // old news rings nobody
  assert.equal(x.calls.current, null);
});

test('the microphone is refused on accept: it still rings', async (t) => {
  const x = setup(t, { deny: 'NotAllowedError' });
  x.news(ring);
  await assert.rejects(x.calls.current.accept(), /not allowed/);
  assert.equal(x.calls.current.state, 'incoming');
  await x.calls.current.reject();
});

test('bad network: comes back, or gives up after 30 seconds', async (t) => {
  const x = setup(t);
  const call = await x.calls.start('sara');
  await later();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const room = FakeRoom.all[0].handlers;
  room.Reconnecting();
  assert.equal(call.state, 'reconnecting');
  t.mock.timers.tick(29_000);
  room.Reconnected();
  t.mock.timers.tick(60_000);
  assert.equal(call.state, 'connected');
  room.SignalReconnecting();
  t.mock.timers.tick(30_000);
  assert.equal(call.endReason, 'connection lost');
  assert.match(x.posts.at(-1)[0], /leave$/);
});

test('the media server closes: waits a moment for the real reason', async (t) => {
  for (const news of [true, false]) {
    const x = setup(t);
    const call = await x.calls.start('sara');
    await later();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    FakeRoom.all[0].handlers.Disconnected();
    if (news) x.news({ version: 2, ended: 'ended' });
    t.mock.timers.tick(3000);
    assert.equal(call.endReason, news ? 'ended' : 'connection lost');
    t.mock.timers.reset();
  }
  FakeRoom.broken = false;
  const x = setup(t);
  FakeRoom.broken = true;
  const warn = console.warn; console.warn = () => {};
  const call = await x.calls.start('sara');
  await later();
  console.warn = warn;
  assert.equal(call.endReason, 'could not connect');
});

test('after a reconnect to AmarWave it asks what happened', async (t) => {
  const x = setup(t, { answer: (url, _b, view) => url.endsWith('/state') && (x.over ? [410, { message: 'this call is over' }] : [200, { data: { call: view({ version: 5, people: { ali: 'in', sara: 'in' } }) } }]) });
  const call = await x.calls.start('sara');
  x.signedIn(); await later();
  assert.equal(call.people.sara, 'in');
  x.over = true;
  x.signedIn(); await later();
  assert.equal(call.endReason, 'ended');
});

test('says what is missing', async (t) => {
  assert.throws(() => new AmarWaveCalls({ user: {} }, { authEndpoint: AUTH }), /amarwave-react-native/);
  assert.throws(() => new AmarWaveCalls(setup(t).aw, { authEndpoint: '/call/auth' }), /full address/);
  const x = setup(t);
  x.aw.user.id = null;
  await assert.rejects(x.calls.start('sara'), /signin/);
  assert.deepEqual(x.open, []);
});

test('an error in the app does not stop the call', async (t) => {
  const x = setup(t);
  const error = console.error; console.error = () => {};
  const call = await x.calls.start('sara');
  call.on('people', () => { throw new Error('app'); });
  x.news({ version: 2, people: { ali: 'in', sara: 'in' } });
  console.error = error;
  assert.equal(call.people.sara, 'in');
});


// ─── The phone ───────────────────────────────────────────────────────────────

const names2 = () => phone.log.map((l) => l[0]);

test('sound, service and connection run as long as the call', async (t) => {
  const x = setup(t, { notification: { title: 'Anruf' } });
  const call = await x.calls.start('sara');
  let over = false;
  const task = phone.tasks.AmarWaveCall().then(() => { over = true; });
  await later();
  assert.deepEqual(x.open, [true]);
  assert.deepEqual(phone.log.find((l) => l[0] === 'service'), ['service', 'AmarWaveCall', { title: 'Anruf' }]);
  assert.deepEqual(phone.log.find((l) => l[0] === 'configure')[1].android.preferredOutputList, ['bluetooth', 'headset', 'earpiece', 'speaker']);
  assert.ok(names2().includes('sound on') && !names2().includes('service off') && !over);
  assert.equal(FakeRoom.all[0].options.singlePeerConnection, false); // or the picture freezes on phones
  await call.hangUp();
  await task; await later();
  assert.deepEqual(names2().slice(-2), ['service off', 'sound off']);
  assert.deepEqual(x.open, [true, false]);
  assert.equal(phone.app.all.size + phone.button.all.size, 0);
  await phone.tasks.AmarWaveCall(); // without a call the task ends at once
});

test('no service when it is turned off; the call goes on when it cannot start', async (t) => {
  const off = setup(t, { notification: false });
  await (await off.calls.start('sara')).hangUp(); await later();
  assert.ok(!names2().includes('service'));
  const module = fakes['react-native'].NativeModules, real = module.AmarWaveCall, warn = console.warn, said = [];
  t.after(() => { module.AmarWaveCall = real; console.warn = warn; });
  console.warn = (m) => said.push(m);
  for (const service of [undefined, { ...real, start: async () => { throw new Error('add CallService'); } }]) {
    module.AmarWaveCall = service;
    const x = setup(t), call = await x.calls.start('sara');
    await later();
    assert.equal(call.state, 'connected');
    await call.hangUp();
  }
  assert.match(said[0], /silent in the background: build the app again/);
  assert.match(said[1], /add CallService/);
});

test('the button of the notification hangs up', async (t) => {
  const x = setup(t), call = await x.calls.start('sara');
  await later();
  phone.button.tell(); await later();
  assert.equal(call.endReason, 'hung up');
  assert.match(x.posts.at(-1)[0], /leave$/);
});

test('in the background the camera waits, and only if it was on', async (t) => {
  const x = setup(t), call = await x.calls.start('sara', { video: true });
  await later();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const [room] = FakeRoom.all;
  assert.equal(call._picture('ali'), x.tracks[1]);
  phone.app.tell('inactive');
  phone.app.tell('background'); await later();
  assert.deepEqual([room.cameras, call.background, call._picture('ali')], [[], true, null]); // not at once: that crashes Android
  t.mock.timers.tick(1000); await later();
  assert.deepEqual(room.cameras, [false]);
  phone.app.tell('active'); await later();
  assert.deepEqual([room.cameras, call.cameraIsOn], [[false, true], true]);
  phone.app.tell('background'); phone.app.tell('active'); await later(); // back before it was off: start it again
  assert.deepEqual([room.cameras, call.cameraIsOn], [[false, true, false, true], true]);
  t.mock.timers.tick(5000); await later();
  assert.equal(room.cameras.length, 4);
  await call.cameraOff();
  phone.app.tell('background'); t.mock.timers.tick(5000); phone.app.tell('active'); await later();
  assert.equal(room.cameras.length, 5);
  await call.cameraOn();
  phone.app.tell('background'); await call.hangUp(); t.mock.timers.tick(5000); await later();
  assert.equal(room.cameras.length, 6); // the call is over: nothing more to turn off
});

test('front and back camera, and the loudspeaker', async (t) => {
  const x = setup(t), call = await x.calls.start('sara', { video: true });
  await later();
  assert.equal(x.tracks[1].asked.facingMode, 'user');
  assert.ok(call.speaker && call.frontCamera);
  await call.switchCamera();
  assert.deepEqual([x.tracks[1].asked.facingMode, call.frontCamera], ['environment', false]);
  await call.setSpeaker(false);
  assert.deepEqual([phone.log.at(-1), call.speaker], [['output', 'earpiece'], false]);
  phone.outputs = ['speaker', 'bluetooth', 'earpiece'];
  await call.setSpeaker(false);
  phone.outputs = ['speaker', 'earpiece'];
  assert.deepEqual(phone.log.at(-1), ['output', 'bluetooth']);
  phone.outputs = ['speaker']; // a tablet
  await call.setSpeaker(false);
  assert.equal(call.speaker, true);
  phone.outputs = ['speaker', 'earpiece'];
  await call.cameraOff();
  await assert.rejects(call.switchCamera(), /camera is off/);
});

test('an audio call that becomes a video call changes to the loudspeaker', async (t) => {
  const x = setup(t), call = await x.calls.start('sara');
  await later();
  assert.equal(call.speaker, false);
  x.news({ version: 2, video: true }); await later();
  assert.deepEqual([phone.log.at(-1), call.speaker], [['output', 'speaker'], true]);
  phone.outputs = ['headset', 'speaker'];
  const y = setup(t), other = await y.calls.start('sara');
  await later();
  y.news({ version: 2, video: true }); await later();
  phone.outputs = ['speaker', 'earpiece'];
  assert.equal(other.speaker, false); // the headset stays
});

test('the user leaves the app while a video call connects', async (t) => {
  const x = setup(t), call = await x.calls.start('sara', { video: true });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  phone.app.tell('background'); await later();
  t.mock.timers.tick(1000); await later();
  assert.deepEqual([call.state, FakeRoom.all[0].cameras], ['connected', [false]]);
  phone.app.tell('active'); await later();
  assert.deepEqual(FakeRoom.all[0].cameras, [false, true]);
});

test('the user allows only the microphone in a video call: nobody rings', async (t) => {
  const x = setup(t, { only: 'audio' });
  await assert.rejects(x.calls.start('sara', { video: true }), /camera or microphone is not allowed/);
  assert.ok(x.tracks[0].stopped && x.posts.length === 0);
  assert.deepEqual(x.open, [true, false]);
});

test('the client stays connected in the background only during a call', async (t) => {
  phone.app.all.clear();
  globalThis.WebSocket = class { static OPEN = 1; static CONNECTING = 0; readyState = 0; close() { this.readyState = 3; this.onclose?.({}); } send() {} };
  const { AmarWave } = require('../src/AmarWave.ts');
  const aw = new AmarWave({ appKey: 'k' });
  t.after(() => aw.destroy());
  assert.equal(aw.apiUrl, 'https://amarwave.com');
  aw.connect();
  aw._keepOpen(true);
  phone.app.tell('background');
  assert.ok(aw._ws);
  aw._keepOpen(false); // the call ended there
  assert.equal(aw._ws, null);
  phone.app.tell('active');
  assert.ok(aw._ws);
  phone.app.tell('background');
  assert.equal(aw._ws, null);
});

const ANSWERED = JSON.stringify({ id: 'c1', video: true, by: 'sara', user: 'ali', key: 'PUSHKEY', version: 1, seconds: 45 });
const accepted = (url, _b, view) => url.endsWith('/accept') && [200, { data: { call: view({ version: 2, video: true, people: { ali: 'in', sara: 'in' } }), pass: { url: 'u', token: 't' } } }];

test('answered while the app was closed: it starts and connects, before the user is signed in', async (t) => {
  phone.answered = ANSWERED;
  const x = setup(t, { answer: accepted });
  x.aw.user.id = null;
  await later();
  const seen = [];
  x.calls.on('incoming', (c) => { seen.push(c.state); c.on('state', (s) => seen.push(s)); }); // the screen of the app comes later
  await later();
  const call = x.calls.current;
  assert.equal(call.state, 'connected');
  assert.ok(!seen.includes('incoming') && seen.length > 0, String(seen)); // no second question to the user
  assert.deepEqual([call.from, call.me, call.video], ['sara', 'ali', true]);
  assert.deepEqual(x.posts.map((p) => [p[0], p[1]]), [['https://api.test/api/v1/calls/c1/accept', { user_id: 'ali', key: 'PUSHKEY' }]]);
  x.aw.user.id = 'ali'; x.signedIn(); await later();
  assert.equal(call.state, 'connected');
  await call.hangUp();
  assert.deepEqual([x.open, phone.over], [[true, false], 1]);
});

test('answered while the app was in the background, before or after the connection rings too', async (t) => {
  for (const first of [true, false]) {
    const x = setup(t, { answer: accepted });
    const calls = [];
    x.calls.on('incoming', (c) => calls.push(c));
    await later();
    if (first) x.news({ ...ring, video: true });
    phone.answered = ANSWERED;
    phone.answer.tell();
    if (!first) { await tick(); x.news({ ...ring, video: true }); }
    await later();
    assert.deepEqual([calls.length, calls[0].state, x.posts.length], [1, 'connected', 1]);
    if (first) assert.equal(phone.quiet, 'c1'); // the app rings now, not the phone
    await calls[0].hangUp();
  }
});

test('an answer that comes too late, or that cannot work', async (t) => {
  for (const [status, reason, posts] of [[409, 'answered on another device', 1], [410, 'missed', 1]]) {
    phone.answered = ANSWERED;
    const x = setup(t, { answer: () => [status, { message: 'no' }] });
    let call; x.calls.on('incoming', (c) => { call = c; });
    await later();
    assert.deepEqual([call.endReason, x.posts.length, x.calls.current], [reason, posts, null]);
    assert.ok(x.tracks.every((k) => k.stopped));
  }
  phone.answered = ANSWERED;
  const x = setup(t, { deny: 'NotAllowedError' });
  let call; x.calls.on('incoming', (c) => { call = c; });
  await later();
  assert.equal(call.endReason, 'could not connect');
  assert.match(x.posts[0][0], /c1\/reject$/); // the caller does not wait
  phone.answered = ANSWERED; // the call was for somebody else who used this phone
  const y = setup(t); y.aw.user.id = 'nila';
  phone.answered = ANSWERED; phone.answer.tell(); await later();
  assert.equal(y.posts.length, 0);
});

test('what the closed app shows when it rings', async (t) => {
  const x = setup(t, { ringing: { answer: 'Rispondi' } });
  assert.deepEqual(phone.ringing, ['https://api.test', { answer: 'Rispondi' }]);
  setup(t);
  assert.deepEqual(phone.ringing, ['https://api.test', null]);
  setup(t, { ringing: false });
  assert.deepEqual(phone.ringing, [null, null]);
  x.calls.setNames({ sara: 'Sara Khan' });
  assert.deepEqual(phone.names, { sara: 'Sara Khan' });
  assert.equal(await x.calls.canFillLockScreen(), false);
  x.calls.openLockScreenSettings();
  assert.ok(phone.settings);
});

test('connected in the background: the phone rings, the app only when the user opens it', async (t) => {
  const x = setup(t), calls = [];
  x.calls.on('incoming', (c) => calls.push(c.state));
  phone.app.currentState = 'background';
  x.news(ring); await later();
  assert.deepEqual([calls.length, phone.quiet], [0, null]);
  phone.app.tell('inactive'); phone.app.tell('active'); await later();
  assert.deepEqual([calls, phone.quiet, phone.app.all.size], [['incoming'], 'c1', 0]);
  x.news({ ...ring, version: 2, ended: 'cancelled' });
  phone.quiet = null;
  x.news({ ...ring, id: 'c2' }); // over before the user looks
  x.news({ ...ring, id: 'c2', version: 2, ended: 'cancelled' });
  phone.app.tell('active'); await later();
  assert.deepEqual([calls.length, phone.quiet], [1, null]);

  const y = setup(t, { answer: accepted }), states = [];
  phone.app.currentState = 'background';
  y.calls.on('incoming', (c) => states.push(c.state));
  y.news(ring); await later();
  phone.answered = ANSWERED; phone.answer.tell(); phone.app.tell('active'); await later();
  assert.deepEqual([states, y.calls.current.state], [['connecting'], 'connected']);
  await y.calls.current.hangUp();

  const z = setup(t, { ringing: false }), old = [];
  phone.app.currentState = 'background';
  z.calls.on('incoming', () => old.push(1)); z.news(ring);
  assert.equal(old.length, 1); // without the ringing of the phone, as before
});
