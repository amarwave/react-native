# Changelog

## 1.9.0

- New, beta: a call rings on an iPhone while the app is closed or the phone is locked, like a normal phone call, with Answer and Decline. You need an Apple key in the dashboard under Beams, and two settings in Xcode. See the README. Without them nothing changes.
- New: `beams.start(null, 'ios')` links an iPhone for calls, without Firebase.
- README: the two lines that `ios/Podfile` needs, so that `pod install` finds LiveKit.

## 1.8.0

- New: audio and video calls for two people or a group, also with websites. Import `amarwave-react-native/calls`. See the README.
- A call goes on in the background and with a locked phone.
- Android: a call rings while the app is closed or the phone is locked, with Answer and Decline. It uses Beams.
- New: `aw.apiUrl`, the address of the HTTP API.
- Fix: with React Native 0.80 or newer the client did not connect when `wsHost` was not set.

## 1.7.0

- New: works on networks that block WebSocket. When it does not open within 5 seconds, the client connects with normal HTTPS requests, and goes back to WebSocket when that works again. Turn it off with `fallback: false`.
- New: `aw.transport` tells how it is connected: `'websocket'`, `'http'` or `null`.
- When the server refuses the connection, `error` now says why, for example `invalid app_key`.

## 1.6.0

- The client never gives up. Before, it stopped after 5 failed tries and stayed offline. `maxRetries` still sets a limit; its default is now 0, no limit.
- It comes back at once when the app opens, and with `@react-native-community/netinfo` also when the network returns or changes. `aw.checkConnection()` does the same by hand.
- A dead connection is noticed after about 40 seconds. Before, it took up to 150 seconds. The defaults are now `activityTimeout: 25000` and `pongTimeout: 15000`.
- New: `connectTimeout`, 20 seconds. Connecting, or asking your auth endpoint, no longer waits forever on a bad network.
- The login of a private channel and the user sign-in are tried again when your server cannot be reached or answers 5xx, 408 or 429. A refusal, such as 403, is final.
- The wait between tries is partly random, so that not everybody comes back at the same moment.
- Fix: the app going to the background and back quickly could leave the client offline.

## 1.5.0

- New: `subscriptionCount` and the event `subscription_count` on a channel, the live number of subscribers. Turn it on in the settings of your app.
- New: `aw.user.watchlist` tells which users are online, with the events `online` and `offline`. Your server says whom a user may watch.

## 1.4.0

- New: `beams.opened()` tells AmarWave that somebody opened a notification. You see the numbers in the dashboard.
- New for Android: `beams.delivered()` tells that a notification arrived while the app is open.

## 1.3.0

- New: `aw.signin()` says which user is on the connection, and `aw.user` gets the events your server sends to this user.
- New: when your server disconnects the user, the client stays away until `connect()`.
- New: cache channels tell `cache_miss` when there is no last event.

## 1.2.1

- Fix: with only `wsHost` set, the HTTP API now uses that host too. Before, it still used amarwave.com. Set `apiHost` if your API has another host.

## 1.2.0

- New: Beams, push notifications for your app through your own Firebase project. See `aw.beams()`.

## 1.1.1

- Fix: TLS (`wss://` and `https://`) is now on by default. Before, a client without `forceTLS: true` tried plain `ws://` and could not connect to amarwave.com.
- TLS is off by default only for a local server: `localhost`, `*.localhost`, `127.x.x.x`, `::1`, `10.x.x.x`, `172.16.x.x` to `172.31.x.x` and `192.168.x.x`.
- Do you connect to a public host without TLS? Set `forceTLS: false`. Your own `true` or `false` always wins.
