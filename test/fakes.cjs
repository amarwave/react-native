// A small imitation of AmarWave, the media server and the phone. TEST_OS chooses the phone.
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
const phone = { log: [], outputs: ['speaker', 'earpiece'], app: listeners(), button: listeners(), answer: listeners(), tasks: {}, answered: null, events: {} };
const note = (name) => async (...args) => { phone.log.push([name, ...args]); };

class FakeRoom {
  static all = [];
  handlers = {}; published = []; remoteParticipants = new Map(); closed = false; cameras = [];
  localParticipant = {
    identity: 'ali',
    getTrackPublication: (source) => this.published.find((p) => p.source === source),
    publishTrack: async (track) => { this.published.push({ track, kind: track.kind, source: track.kind === 'video' ? 'Camera' : 'Microphone', isMuted: false }); },
    setMicrophoneEnabled: async (on) => { const p = this.published.find((x) => x.source === 'Microphone'); if (p) p.isMuted = !on; },
    setCameraEnabled: async (on) => { this.cameras.push(on); this.published.find((p) => p.source === 'Camera').isMuted = !on; },
  };
  constructor(options) { this.options = options; FakeRoom.all.push(this); }
  on(e, fn) { this.handlers[e] = fn; return this; }
  async connect(url, token) { this.at = [url, token]; if (FakeRoom.broken) throw new Error('no way'); }
  async disconnect() { this.closed = true; }
}

const iphone = {
  setRinging: (...a) => { phone.ringing = a; }, setNames: (n) => { phone.names = n; }, token: async () => phone.token ?? null,
  ring: async (call) => { phone.rings.push(call); return phone.canRing; }, takeAnswered: async () => { const a = phone.answered; phone.answered = null; return a; },
  over: (...a) => { phone.ended.push(a); }, setMuted: (on) => { phone.muted.push(on); }, hasHeadset: async () => phone.headset,
};

const fakes = {
  'react-native': {
    Platform: { OS: globalThis.TEST_OS ?? 'android' }, AppState: phone.app, View: 'View', Text: 'Text',
    DeviceEventEmitter: { addListener: (e, fn) => (e === 'AmarWaveCallAnswer' ? phone.answer : phone.button).addEventListener(e, fn) },
    NativeEventEmitter: class { addListener(e, fn) { (phone.events[e] ??= new Set()).add(fn); } },
    AppRegistry: { registerHeadlessTask: (name, get) => { phone.tasks[name] = get(); } },
    NativeModules: { AmarWaveCall: globalThis.TEST_OS === 'ios' ? iphone : { start: note('service'), stop: () => { phone.log.push(['service off']); },
      setRinging: (...a) => { phone.ringing = a; }, setNames: (n) => { phone.names = n; }, over: () => { phone.over++; },
      stopRinging: (id) => { phone.quiet = id; }, takeAnswered: async () => { const a = phone.answered; phone.answered = null; return a; },
      canFillLockScreen: async () => false, openLockScreenSettings: () => { phone.settings = true; } } },
  },
  '@livekit/react-native': {
    registerGlobals: note('globals'), AndroidAudioTypePresets: { communication: 'communication' },
    AudioSession: { configureAudio: note('configure'), startAudioSession: note('sound on'), stopAudioSession: note('sound off'), selectAudioOutput: note('output'), getAudioOutputs: async () => phone.outputs, setAppleAudioConfiguration: note('apple sound') },
    setupIOSAudioManagement: (speaker, how) => { phone.log.push(['policy', speaker, how.recording.audioMode]); },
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
  Object.assign(phone, { events: {}, rings: [], ended: [], muted: [], canRing: true, headset: false });
  const binds = {}, posts = [], tracks = [], open = [];
  const aw = { apiUrl: 'https://api.test', user: { id: 'ali', bind: (e, fn) => { binds[e] = fn; } }, _callToken: (token) => { phone.given = token; }, _keepOpen: (on) => { if (on !== open.at(-1)) open.push(on); } };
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

module.exports = { phone, fakes, FakeRoom, CallsError, AmarWaveCalls, setup, tick, later, AUTH };
