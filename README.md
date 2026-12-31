# amarwave-react-native

React Native SDK for [AmarWave](https://amarwave.com) — real-time WebSocket client with built-in React hooks and AppState handling.

[![npm](https://img.shields.io/npm/v/amarwave-react-native)](https://www.npmjs.com/package/amarwave-react-native)
[![CI](https://github.com/amarwave/react-native/actions/workflows/ci.yml/badge.svg)](https://github.com/amarwave/react-native/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/amarwave-react-native)](LICENSE)

## Installation

```bash
npm install amarwave-react-native
# or
yarn add amarwave-react-native
```

`react` and `react-native` are peer dependencies — they must already be in your project.

---

## Quick Start

### 1. Wrap your app with the provider

```tsx
// App.tsx
import { AmarWaveProvider } from 'amarwave-react-native';

export default function App() {
  return (
    <AmarWaveProvider config={{ appKey: 'YOUR_APP_KEY', cluster: 'default', forceTLS: true }}>
      <RootNavigator />
    </AmarWaveProvider>
  );
}
```

### 2. Subscribe to events anywhere

```tsx
import { useEvent } from 'amarwave-react-native';

function ChatScreen() {
  const [messages, setMessages] = useState([]);

  useEvent('public-chat', 'message', (data) => {
    setMessages(prev => [...prev, data]);
  });

  return <MessageList messages={messages} />;
}
```

---

## Hooks

### `useEvent(channelName, event, handler)`

Bind to a channel event. Automatically subscribes and cleans up on unmount.

```tsx
useEvent<{ user: string; text: string }>('public-chat', 'message', (data) => {
  console.log(data.user, data.text);
});
```

### `useChannel(channelName)`

Get the channel instance and subscription state.

```tsx
const { channel, subscribed } = useChannel('private-orders');

useEffect(() => {
  if (!channel) return;
  channel.bind('status', (data) => console.log(data));
}, [channel]);
```

### `useAmarWave(config)`

Create a standalone client instance (not from a provider).

```tsx
const { client, state, socketId } = useAmarWave({
  appKey: 'YOUR_APP_KEY',
  cluster: 'default',
  forceTLS: true,
});
```

### `useAmarWaveClient()`

Access the client from the nearest `<AmarWaveProvider>`.

```tsx
const client = useAmarWaveClient();
await client.publish('public-chat', 'message', { text: 'Hello!' });
```

---

## Manual usage (no hooks)

```ts
import AmarWave from 'amarwave-react-native';

const aw = new AmarWave({ appKey: 'KEY', appSecret: 'SECRET', cluster: 'default', forceTLS: true });

const ch = aw.subscribe('public-chat');
ch.bind('message', (data) => console.log(data));

// Publish via HTTP API
ch.publish('message', { user: 'Ali', text: 'Hello!' });

// Clean up
aw.destroy();
```

---

## Configuration

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `appKey` | `string` | **required** | Your app key |
| `appSecret` | `string` | — | App secret for client-side HMAC auth |
| `cluster` | `string` | `"default"` | Named cluster (`default`, `ap1`, `ap2`, `eu`, `us`) |
| `wsHost` | `string` | `"amarwave.com"` | WebSocket host |
| `wsPort` | `number` | `80` | WS port |
| `wssPort` | `number` | `443` | WSS port |
| `apiHost` | `string` | same as wsHost | HTTP API host |
| `apiPort` | `number` | `443` with TLS, else `80` | HTTP API port |
| `forceTLS` | `boolean` | `true` | Use `wss://` and `https://`. Off by default only for a [local server](#local-development) |
| `authEndpoint` | `string` | `"/broadcasting/auth"` | Server auth URL for private/presence channels |
| `reconnectDelay` | `number` | `1000` | Base reconnect delay (ms) |
| `maxReconnectDelay` | `number` | `30000` | Max reconnect delay (ms) |
| `maxRetries` | `number` | `0` | Max reconnect attempts. `0` never gives up |
| `activityTimeout` | `number` | `25000` | Ping after this time without messages (ms) |
| `pongTimeout` | `number` | `15000` | Pong wait before reconnecting (ms) |
| `connectTimeout` | `number` | `20000` | How long connecting, or one request to your auth endpoint, may take (ms) |
| `fallback` | `boolean` | `true` | Connect with HTTPS requests when the network blocks WebSocket |
| `handleAppState` | `boolean` | `true` | Disconnect on background, reconnect on foreground |

---

## Local development

TLS (`wss://` and `https://`) is on by default. So this code works the same on `localhost` and in production:

```js
const aw = new AmarWave({ appKey: 'YOUR_APP_KEY', cluster: 'default' });
```

What counts is the server that you connect to, not where your app runs. TLS is off by default only for a server on your own PC or network:

- `localhost`, and names that end with `.localhost`
- `127.x.x.x` and `::1`
- `10.x.x.x`, `172.16.x.x` to `172.31.x.x` and `192.168.x.x`

```js
const aw = new AmarWave({
  appKey: 'YOUR_APP_KEY',
  wsHost: '10.0.2.2', wsPort: 3001,
  apiHost: '10.0.2.2', apiPort: 8000,
});
```

For any other server without TLS, also a name like `mypc.local`, set `forceTLS: false`. Your own `true` or `false` always wins.

The phone's system has its own rules for a local server without TLS:

**iOS** has its own rule. Its App Transport Security blocks plain connections, and since iOS 17 also those to IP addresses. Add this to `Info.plist`:

```xml
<key>NSAppTransportSecurity</key>
<dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
</dict>
```

**Android** blocks plain connections by default from Android 9 (API level 28). Allow only your PC. Make `res/xml/network_security_config.xml`:

```xml
<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <domain-config cleartextTrafficPermitted="true">
        <domain includeSubdomains="false">10.0.2.2</domain>
    </domain-config>
</network-security-config>
```

Then add `android:networkSecurityConfig="@xml/network_security_config"` to `<application>` in `AndroidManifest.xml`. In the Android emulator, `10.0.2.2` is your PC. For a real phone, write the network address of your PC.

An app that connects to amarwave.com needs none of this.

## Channel types

| Prefix | Description | Auth |
|--------|-------------|------|
| `public-` | Open to all | None |
| `private-` | Restricted | HMAC or `authEndpoint` |
| `presence-` | Like private + member list | HMAC or `authEndpoint` |

---

## Who is online, client events and missed events

```js
const room = aw.subscribe('presence-room');

room.bind('subscribed', () => console.log(room.memberCount, room.members, room.me));
room.bind('member_added', ({ user_id, user_info }) => console.log('Joined', user_id, user_info));
room.bind('member_removed', ({ user_id }) => console.log('Left', user_id));

room.sendClientEvent('typing', { on: true });
room.bind('client-typing', (data) => console.log(data.on));
```

`sendClientEvent` sends to the other members without your server. It works on `private-` and `presence-` channels and gives `false` when you are not subscribed yet.

After a lost connection the package joins your channels again and gets the events it missed. AmarWave keeps about the last 500 events of a channel, for up to 24 hours.

## Send to one user

```tsx
const aw = useAmarWaveClient();

useEffect(() => {
  const show = (order) => console.log(order);
  aw.user.bind('new-order', show);
  aw.signin();
  return () => { aw.user.unbind('new-order', show); };
}, [aw]);
```

The sign-in uses `userAuthEndpoint` in the config, a full address on your server, with the headers of `auth`. Your server answers with `{"auth": "...", "user_data": "..."}`; the AmarWave server packages make this for you with `authenticateUser`. See [Users](https://amarwave.com/docs/users).

After a reconnect the package signs in again and gets the events it missed. Use `aw.connect()` to come back after your server disconnected the user.

## Online status

Your server gives the IDs of up to 100 users in `watchlist` when it confirms the sign-in. The app first learns who of them is online, then every change.

```js
aw.user.watchlist.bind('online', (ids) => console.log('Online:', ids));
aw.user.watchlist.bind('offline', (ids) => console.log('Offline:', ids));
aw.signin();
```

`aw.user.watchlist.online` has the IDs that are online now. See [Online Status](https://amarwave.com/docs/online-status).

## Live subscriber count

Turn on "Live subscriber count" in the settings of your app.

```js
const live = aw.subscribe('live-match');
live.bind('subscription_count', (count) => console.log(count + ' watching now'));
```

It counts connections and works on all channels except presence channels. See [Live Subscriber Count](https://amarwave.com/docs/live-count).

## Cache channels

Put `cache-` in front of a channel name, or `private-cache-` and `presence-cache-`. AmarWave keeps the last event for 30 minutes, and a new subscriber gets it at once. If there is none, you get `cache_miss`.

```tsx
const price = aw.subscribe('cache-price');
price.bind('update', (data) => console.log(data));
price.bind('cache_miss', () => console.log('No price yet'));
```

## Beams: push notifications

Notifications arrive also when the app is closed. They go through your own Firebase project. First upload its key file in the AmarWave dashboard under **Beams**; the [guide](https://amarwave.com/docs/beams-phones) shows each step.

```js
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getMessaging, getToken } from '@react-native-firebase/messaging';
import { AmarWave } from 'amarwave-react-native';

const aw    = new AmarWave({ appKey: 'YOUR_APP_KEY' });
const beams = aw.beams({ storage: AsyncStorage });

// After the user allowed notifications
await beams.start(await getToken(getMessaging()), Platform.OS);
await beams.addInterest('news');

// Link the phone to a user. Your server confirms it.
// aw.beams({ storage: AsyncStorage, authEndpoint: 'https://your-site.com/beams/auth', auth: { headers: { Authorization: `Bearer ${login}` } } })
// await beams.setUser('user-123');
```

Call `start` each time the app starts, and when Firebase gives a new token. Send from your server, never from the app.

### See who opened a notification

The dashboard shows how many people opened each notification when your app tells it:

```ts
import { getInitialNotification, getMessaging, onMessage, onNotificationOpenedApp } from '@react-native-firebase/messaging';

onNotificationOpenedApp(getMessaging(), (message) => beams.opened(message.data)); // the app was in the background
getInitialNotification(getMessaging()).then((message) => beams.opened(message?.data)); // the tap started the app

// Optional, Android: a notification that arrived while the app is open
onMessage(getMessaging(), async (message) => beams.delivered(message.data));
```

## AppState handling

By default (`handleAppState: true`) the SDK will:
- **Background** — close the WebSocket to save battery and bandwidth
- **Foreground** — reconnect at once and get the missed events

Set `handleAppState: false` to manage this yourself.

## Bad network

After a lost connection the package connects again by itself and never gives up. The wait grows from 1 to 30 seconds and is partly random. Then it subscribes again, signs the user in again and gets the events it missed. A dead connection is noticed after about 40 seconds.

Install `@react-native-community/netinfo` to come back at once when the network returns or changes, for example from Wi-Fi to mobile data. `aw.checkConnection()` does the same by hand.

A phone may stop the connection of an app in the background. No package can prevent that. The app gets what it missed when it is opened again; use [Beams](#beams-push-notifications) for messages that must arrive while it is closed.

A channel or `aw.user` gets `error` when your auth endpoint cannot be reached; the package asks again. Only a refusal, such as 403, is final.

### Networks that block WebSocket

Some office, school and hotel networks block WebSocket. When it does not open within 5 seconds, the package connects with normal HTTPS requests instead, by itself. Everything works the same. On a busy channel the events then arrive in groups, up to one second late.

It goes back to WebSocket when that works again.

```ts
aw.transport; // 'websocket', 'http' or null when not connected

new AmarWave({ appKey: 'YOUR_APP_KEY', fallback: false }); // only WebSocket
```

---

## Notes

- **No native modules required** — pure JavaScript, works with Expo and bare React Native.
- **Pure-JS HMAC-SHA256** — no `crypto.subtle` dependency, safe on Hermes and JSC.
- **WebSocket** — uses React Native's built-in global `WebSocket`.
- **fetch** — uses React Native's built-in `fetch`.

---

## CI / CD

Releases are published automatically to npm when a `v*` tag is pushed to `main`.

```bash
# bump version, tag, push → CI builds and publishes
npm version patch   # or minor / major
git push origin main --tags
```

The publish job uses npm's **OIDC Trusted Publisher** — no token is stored in GitHub secrets.

---

## License

MIT
