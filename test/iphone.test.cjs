// Calls on an iPhone, where CallKit rings in place of the app. The iPhone is an imitation;
// its own code is tested in test/ios.
globalThis.TEST_OS = 'ios';
const test = require('node:test');
const assert = require('node:assert/strict');
const { phone, FakeRoom, setup, later } = require('./fakes.cjs');

const RING = { by: 'sara', people: { ali: 'ringing', sara: 'in' } };
const ANSWERED = (video) => JSON.stringify({ id: 'c1', video, by: 'sara', user: 'ali', key: 'PUSHKEY', version: 1, seconds: 45 });
const accepted = (video) => (url, _b, view) => url.endsWith('/accept')
  && [200, { data: { call: view({ version: 2, video, people: { ali: 'in', sara: 'in' } }), pass: { url: 'u', token: 't' } } }];
const user = (event, body) => phone.events[event].forEach((fn) => fn(body));

test('the iPhone rings, also while the app is open, and the app gets the answered call', async (t) => {
  const x = setup(t, { answer: accepted(false) }), seen = [];
  x.calls.on('incoming', (c) => seen.push(c.state));
  x.news(RING); await later();
  assert.deepEqual(phone.rings, [{ id: 'c1', video: false, by: 'sara', user: 'ali', key: 'KEY', version: 1 }]);
  assert.deepEqual(seen, [], 'no second ringing in the app');
  phone.answered = ANSWERED(false); user('AmarWaveCallAnswer'); await later();
  const call = x.calls.current;
  assert.deepEqual([seen, call.state], [['connecting'], 'connected']);
  assert.ok(!phone.log.some(([what]) => /^sound|configure/.test(what)), 'CallKit has turned on the sound');
  assert.deepEqual(phone.log.find(([what]) => what === 'policy'), ['policy', false, 'voiceChat']);

  const mic = []; FakeRoom.all[0].localParticipant.setMicrophoneEnabled = async (on) => { mic.push(on); };
  user('AmarWaveCallMute', true); await later();
  assert.deepEqual([mic, phone.muted], [[false], []], 'muted on the lock screen');
  await call.unmute();
  assert.deepEqual([mic, phone.muted], [[false, true], [false]], 'the lock screen shows it');
  user('AmarWaveCallHangUp'); await later();
  assert.equal(call.endReason, 'hung up');
  assert.match(x.posts.at(-1)[0], /c1\/leave$/);
  assert.deepEqual(phone.ended, [['c1', 'hung up']]);
});

test('the app rings when the iPhone cannot', async (t) => {
  const x = setup(t), seen = [];
  phone.canRing = false;
  x.calls.on('incoming', (c) => seen.push(c.state));
  x.news(RING); await later();
  assert.deepEqual(seen, ['incoming']);
  const y = setup(t, { ringing: false }), old = [];
  y.calls.on('incoming', (c) => old.push(c.state));
  y.news(RING);
  assert.deepEqual([old, phone.rings, phone.ringing], [['incoming'], [], [null, null]]);
});

test('the iPhone stops ringing when the app hears that it is over', async (t) => {
  const x = setup(t), seen = [];
  x.calls.on('incoming', () => seen.push(1));
  x.news(RING); await later();
  x.news({ ...RING, version: 2, people: { ali: 'in', sara: 'in' } });
  assert.deepEqual([phone.ended, seen, x.calls.current], [[['c1', 'answered on another device']], [], null]);
});

test('answered behind the lock screen: sound at once, the camera when the user opens the app', async (t) => {
  phone.answered = ANSWERED(true);
  const x = setup(t, { answer: accepted(true) });
  phone.app.currentState = 'background';
  await later();
  const call = x.calls.current, kinds = () => FakeRoom.all[0].published.map((p) => p.kind);
  assert.deepEqual([call.state, call.video, kinds()], ['connected', true, ['audio']]);
  phone.app.currentState = 'active'; phone.app.tell('active'); await later();
  assert.deepEqual([kinds(), call.cameraIsOn], [['audio', 'video'], true]);
  await call.hangUp();
});

test('muted on the lock screen before it is connected: nobody hears anything', async (t) => {
  let go; const wait = new Promise((r) => { go = r; });
  phone.answered = ANSWERED(false);
  const x = setup(t, { answer: async (...a) => { await wait; return accepted(false)(...a); } });
  let muted = 0;
  const make = phone.tracks;
  phone.tracks = async (o) => (await make(o)).map((k) => Object.assign(k, { mute: async () => { muted++; k.isMuted = true; } }));
  await later();
  user('AmarWaveCallMute', true);
  const publish = FakeRoom.prototype;
  go(); await later();
  assert.ok(publish && muted === 1, 'muted before the others get it');
  await x.calls.current?.hangUp();
});

test('another user signed in, or another call runs: the iPhone does not go on showing the call', async (t) => {
  const x = setup(t); x.aw.user.id = 'nila';
  await later();
  phone.answered = ANSWERED(false); user('AmarWaveCallAnswer'); await later();
  assert.deepEqual([phone.ended, x.posts.length], [[['c1', 'ended']], 0]);
  const y = setup(t, { answer: (url, _b, view) => url.endsWith('/calls') && [200, { data: { call: view({ id: 'c9' }), pass: { url: 'u', token: 't' } } }] });
  const call = await y.calls.start('sara'); await later();
  phone.answered = ANSWERED(false); user('AmarWaveCallAnswer'); await later();
  assert.deepEqual([phone.ended, call.state], [[['c1', 'could not connect']], 'connected']);
  await call.hangUp();
});

test('loudspeaker and headset', async (t) => {
  const x = setup(t);
  const call = await x.calls.start('sara'); await later();
  phone.log = [];
  await call.setSpeaker(true); await call.setSpeaker(false);
  assert.deepEqual(phone.log.map((l) => (l[0] === 'apple sound' ? [l[0], l[1].audioMode] : l)), [
    ['policy', true, 'videoChat'], ['apple sound', 'videoChat'], ['output', 'force_speaker'],
    ['policy', false, 'voiceChat'], ['apple sound', 'voiceChat'], ['output', 'default']]);
  phone.headset = true; phone.log = [];
  x.news({ version: 5, video: true }); await later();
  assert.deepEqual([call.video, phone.log], [true, []], 'the sound stays in the headset');
  await call.hangUp();
});

test('the address for calls reaches AmarWave through Beams', async (t) => {
  phone.token = 'aa11';
  setup(t); await later();
  assert.equal(phone.given, 'aa11');
  user('AmarWaveCallToken', 'bb22');
  assert.equal(phone.given, 'bb22');

  const { Beams } = require('../src/Beams.ts');
  const sent = [], saved = new Map();
  const storage = { getItem: async (k) => saved.get(k) ?? null, setItem: async (k, v) => { saved.set(k, v); }, removeItem: async () => {} };
  const make = () => new Beams(async (path, body) => {
    sent.push([path, body]);
    return { ok: true, status: 200, json: async () => ({ data: { device_id: '7', token: body.token ?? 'T', user_id: '', interests: [] } }) };
  }, 'KEY', { storage });
  const beams = make();
  await assert.rejects(beams.start(null, 'android'), /Firebase/);
  const started = beams.start(null, 'ios');
  await later();
  assert.equal(sent.length, 0, 'waits for Apple');
  beams._setCallToken('aa11');
  assert.equal((await started).deviceId, '7');
  await later();
  assert.deepEqual(sent, [['/devices', { platform: 'ios', voip_token: 'aa11' }]]);
  const again = make(); again._setCallToken('aa11'); await again.start(null, 'ios'); await later();
  assert.equal(sent.length, 1, 'nothing new');
  again._setCallToken('bb22'); await later();
  await again.start('fcm', 'ios');
  assert.deepEqual(sent.slice(1).map((s) => s[1]), [
    { platform: 'ios', voip_token: 'bb22', device_id: '7', token: 'T' },
    { platform: 'ios', voip_token: 'bb22', fcm_token: 'fcm', device_id: '7', token: 'T' }]);
});
