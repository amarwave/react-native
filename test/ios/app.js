// The app of the test in the simulator. It tells test/ios/server.mjs what happens.
import { AppRegistry, NativeModules, View } from 'react-native';
import { AmarWaveCalls } from 'amarwave-react-native/calls';

const API = 'http://localhost:4500';
const note = (text) => fetch(`${API}/note`, { method: 'POST', body: JSON.stringify({ note: text }) }).catch(() => {});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// What LiveKit says, for a call that is slow.
const said = [];
const started = Date.now();
const since = () => ((Date.now() - started) / 1000).toFixed(1);
for (const kind of ['debug', 'log', 'info', 'warn', 'error']) {
  console[kind] = (...all) => { said.push(`${since()} ${kind} ${all.map((x) => (typeof x === 'string' ? x : x?.message ?? JSON.stringify(x, (k, v) => (k === 'sdp' ? '…' : v))?.slice(0, 200))).join(' ')}`); };
}

async function run() {
  const binds = {};
  const aw = { apiUrl: API, user: { id: 'ali', bind: (e, fn) => { binds[e] = fn; } }, _keepOpen() {}, _callToken: (t) => note(`token ${t}`) };
  const calls = new AmarWaveCalls(aw, { authEndpoint: `${API}/auth`, ringing: { icon: 'none' } });
  calls.setNames({ sara: 'Sara Khan' });
  const { LogLevel, setLogLevel } = require('livekit-client'); // not before @livekit/react-native
  setLogLevel(LogLevel.debug);
  const { AmarWaveCall } = NativeModules;
  await note(`headset ${await AmarWaveCall.hasHeadset()}, answered ${await AmarWaveCall.takeAnswered()}`);
  const ring = (id) => binds['aw-call']({ id, video: false, by: 'sara', version: 1, key: 'KEY', people: { sara: 'in', ali: 'ringing' } });
  let call;
  calls.on('incoming', (c) => {
    call = c;
    note(`incoming ${c.id}: ${c.state}`);
    c.on('state', (s) => note(`state ${s}`)).on('ended', (why) => note(`ended: ${why}`));
  });
  const until = async (ok) => { for (let i = 0; i < 400 && !ok(); i++) await wait(100); };
  const connected = async () => {
    const from = Date.now();
    said.length = 0;
    await until(() => call && !['incoming', 'connecting'].includes(call.state));
    const seconds = (Date.now() - from) / 1000;
    await note(`connected after ${seconds.toFixed(1)} s: ${call?.state}`);
    if (seconds > 5) for (const line of said.slice(0, 120)) await note(`   ${line}`);
  };

  await note('1. the app rings, as the simulator has no CallKit');
  ring('x1');
  await until(() => call);
  await call.accept().catch((e) => note(`accept: ${e.message}`));
  await connected();
  await wait(1000);
  await call.mute(); await note(`muted ${call.muted}`);
  await call.unmute(); await note(`muted ${call.muted}`);
  await call.setSpeaker(true).then(() => note('loudspeaker on'), (e) => note(`loudspeaker: ${e.message}`));
  await call.setSpeaker(false).then(() => note('loudspeaker off'), (e) => note(`loudspeaker: ${e.message}`));
  await call.hangUp();

  await note('2. answered on the lock screen');
  call = null;
  calls.setNames({ finger: 'answer' });
  await connected();
  await wait(1000);
  calls.setNames({ finger: 'hang up' });
  await until(() => call?.state === 'ended');
  await wait(1500);
  calls.setNames({});
  await note('done');
}

AppRegistry.registerComponent('CallTest', () => () => <View />);
run().catch((e) => note(`FAILED ${e.stack}`));
