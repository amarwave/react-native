import { EventEmitter }    from './EventEmitter';
import { Beams }           from './Beams';
import { User }            from './User';
import { Channel }         from './Channel';
import { Connection }      from './Connection';
import { hmacSHA256, uid } from './crypto';
import { CLUSTERS }        from './clusters';
import { isLocalServer }   from './tls';
import type {
  AmarWaveConfig,
  BeamsConfig,
  ResolvedConfig,
  ConnectionState,
  EventListener,
  Member,
} from './types';

/** Close code of the server after `disconnectUser()`. */
const USER_DISCONNECTED = 4009;

interface WsMessage {
  event:    string;
  channel?: string;
  data?:    unknown;
  /** Place of the event in the channel, for getting missed events later. */
  id?:      string;
}

export class AmarWave extends EventEmitter {

  socketId: string | null = null;
  state: ConnectionState = 'initialized';
  readonly connection: Connection;

  private _cfg:         ResolvedConfig;
  private _ws:          WebSocket | null = null;
  private _channels:    Record<string, Channel> = {};
  private _retries:     number = 0;
  private _apiTLS:      boolean;
  private _intentional: boolean = false;
  private _actTimer:    ReturnType<typeof setTimeout> | null = null;
  private _pongTimer:   ReturnType<typeof setTimeout> | null = null;
  private _reTimer:     ReturnType<typeof setTimeout> | null = null;

  /** The signed-in user. See `signin()`. */
  readonly user: User = new User();
  private _signin: boolean = false;
  /** The server closed the connections of this user: only `connect()` brings it back. */
  private _refused: boolean = false;

  // AppState subscription handle
  private _appStateSub: { remove(): void } | null = null;
  // NetInfo subscription handle
  private _netInfoUnsub: (() => void) | null = null;
  private _wasConnected: boolean = true;

  constructor(config: AmarWaveConfig) {
    super();

    const cluster     = config.cluster ?? 'default';
    const forceTLS    = config.forceTLS ?? !isLocalServer(cluster, config.wsHost ?? '');
    const useTLS      = forceTLS ||
                        (config.enabledTransports ?? ['ws']).includes('wss');
    const clusterCfg  = CLUSTERS[cluster.toLowerCase()];

    // Resolve host/port from cluster when the caller hasn't set wsHost explicitly.
    // Falls back to the 'default' cluster (amarwave.com) if the name is unknown.
    const resolvedCluster = clusterCfg ?? CLUSTERS['default']!;
    const baseWsUrl   = config.wsHost
      ? null
      : (useTLS ? resolvedCluster.wss : resolvedCluster.ws);
    const baseApiUrl  = config.apiHost || config.wsHost
      ? null
      : resolvedCluster.api;

    let wsHost  = config.wsHost  ?? '';
    let wsPort  = config.wsPort  ?? (useTLS ? 443 : 80);
    let wssPort = config.wssPort ?? 443;
    let apiHost = config.apiHost ?? '';
    let apiPort = config.apiPort ?? (useTLS ? 443 : 80);

    if (baseWsUrl) {
      try {
        const p = new URL(baseWsUrl);
        wsHost  = p.hostname;
        wsPort  = parseInt(p.port) || (useTLS ? 443 : 80);
        wssPort = parseInt(new URL(resolvedCluster.wss).port) || 443;
      } catch { wsHost = 'amarwave.com'; }
    }

    if (baseApiUrl) {
      try {
        const p = new URL(baseApiUrl);
        apiHost = p.hostname;
        apiPort = parseInt(p.port) || (baseApiUrl.startsWith('https') ? 443 : 80);
      } catch { apiHost = wsHost; }
    }

    if (!apiHost) apiHost = wsHost;

    const raw: ResolvedConfig = {
      appKey:            config.appKey             ?? '',
      appSecret:         config.appSecret          ?? '',
      wsHost,
      wsPort,
      wssPort,
      apiHost,
      apiPort,
      apiPath:           config.apiPath            ?? '/api/v1/trigger',
      wsPath:            config.wsPath             ?? '/ws',
      forceTLS,
      cluster,
      authEndpoint:      config.authEndpoint       ?? '/broadcasting/auth',
      userAuthEndpoint:  config.userAuthEndpoint   ?? '/broadcasting/user-auth',
      auth:              config.auth               ?? { headers: {} },
      reconnectDelay:    config.reconnectDelay     ?? 1000,
      maxReconnectDelay: config.maxReconnectDelay  ?? 30000,
      maxRetries:        config.maxRetries         ?? 5,
      activityTimeout:   config.activityTimeout    ?? 120000,
      pongTimeout:       config.pongTimeout        ?? 30000,
      disableStats:      config.disableStats       ?? false,
      enabledTransports: config.enabledTransports  ?? ['ws'],
      handleAppState:    config.handleAppState     ?? true,
    };

    this._cfg       = raw;
    this._apiTLS    = config.forceTLS ?? !isLocalServer(cluster, apiHost);
    this.connection = new Connection(() => this.socketId);

    if (raw.handleAppState) this._registerAppState();
    this._registerNetInfo();
  }

  // ─── Public API ───────────────────────────────────────────────────────────

  connect(): this {
    if (
      this._ws &&
      (this._ws.readyState === WebSocket.OPEN ||
       this._ws.readyState === WebSocket.CONNECTING)
    ) return this;
    this._intentional = false;
    this._refused = false;
    this._openSocket();
    return this;
  }

  disconnect(): this {
    this._intentional = true;
    this._clearTimers();
    this._ws?.close(1000, 'user');
    this._setState('disconnected');
    return this;
  }

  /** Disconnect and remove all listeners. Call when unmounting a root component. */
  destroy(): void {
    this._appStateSub?.remove();
    this._appStateSub = null;
    this._netInfoUnsub?.();
    this._netInfoUnsub = null;
    this.disconnect();
    this.unbind_global();
  }

  subscribe(channelName: string): Channel {
    if (this._channels[channelName]) return this._channels[channelName];
    const ch = new Channel(channelName, this);
    this._channels[channelName] = ch;
    if (this.state === 'connected') {
      void this._doSubscribe(ch);
    } else {
      this.connect();
    }
    return ch;
  }

  unsubscribe(channelName: string): this {
    if (!this._channels[channelName]) return this;
    this._rawSend({ event: 'amarwave:unsubscribe', data: { channel: channelName } });
    delete this._channels[channelName];
    return this;
  }

  channel(channelName: string): Channel | null {
    return this._channels[channelName] ?? null;
  }

  publish<T = unknown>(channelName: string, event: string, data: T): Promise<boolean> {
    return this._httpPublish(channelName, event, data);
  }

  /**
   * Say which user is on this connection. Your server at `userAuthEndpoint`
   * confirms it. After a reconnect it is done again. Auto-connects if needed.
   *
   * @example
   * aw.user.bind('new-order', order => console.log(order));
   * aw.signin();
   */
  signin(): this {
    this._signin = true;
    if (this.state !== 'connected') this.connect();
    else if (this.user.id === null) void this._doSignin();
    return this;
  }

  /** Push notifications for this app. Create it once and keep it. */
  beams(config: BeamsConfig): Beams {
    const url = `${this._apiOrigin()}/api/v1/beams/browser`;
    return new Beams((path, body) => fetch(url + path, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ app_key: this._cfg.appKey, ...body }),
    }), this._cfg.appKey, config);
  }

  bind(event: 'connected' | 'disconnected' | 'connecting', fn: () => void): this;
  bind(event: 'error', fn: EventListener<Error>): this;
  bind<T = unknown>(event: string, fn: EventListener<T>): this {
    return super.bind(event, fn as EventListener);
  }

  // ─── HTTP publish ─────────────────────────────────────────────────────────

  private _apiOrigin(): string {
    const c           = this._cfg;
    const useTLS      = this._apiTLS || c.apiPort === 443;
    const proto       = useTLS ? 'https' : 'http';
    const defaultPort = useTLS ? 443 : 80;
    const portStr     = c.apiPort === defaultPort ? '' : `:${c.apiPort}`;
    return `${proto}://${c.apiHost}${portStr}`;
  }

  async _httpPublish(channelName: string, event: string, data: unknown): Promise<boolean> {
    const c   = this._cfg;
    const url = this._apiOrigin() + c.apiPath;
    try {
      const res = await fetch(url, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          app_key:    c.appKey,
          app_secret: c.appSecret,
          channel:    channelName,
          name:       event,
          data,
        }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({})) as Record<string, unknown>;
        console.warn('[AmarWave] publish failed', res.status, j);
        return false;
      }
      return true;
    } catch (e) {
      console.warn('[AmarWave] publish error:', (e as Error).message);
      return false;
    }
  }

  /** @internal Called by Channel.sendClientEvent(). */
  _sendClientEvent(channel: string, event: string, data: unknown): boolean {
    if (this._ws?.readyState !== WebSocket.OPEN) return false;
    this._ws.send(JSON.stringify({ event, channel, data }));
    return true;
  }

  // ─── WebSocket lifecycle ──────────────────────────────────────────────────

  private _buildWsURL(): string {
    const c      = this._cfg;
    const useTLS = c.forceTLS ||
      (Array.isArray(c.enabledTransports) &&
       c.enabledTransports.includes('wss') &&
       !c.enabledTransports.includes('ws'));
    const proto       = useTLS ? 'wss' : 'ws';
    const port        = useTLS ? c.wssPort : c.wsPort;
    const defaultPort = useTLS ? 443 : 80;
    const portStr     = port === defaultPort ? '' : `:${port}`;
    return `${proto}://${c.wsHost}${portStr}${c.wsPath}?app_key=${encodeURIComponent(c.appKey)}&members=1`;
  }

  private _openSocket(): void {
    this._setState('connecting');
    try {
      this._ws = new WebSocket(this._buildWsURL());
    } catch (e) {
      this._onError(e as Error);
      return;
    }
    this._ws.onopen    = ()  => this._onOpen();
    this._ws.onmessage = (e) => this._onRawMessage(e);
    this._ws.onerror   = ()  => this._onError(new Error('WebSocket error'));
    this._ws.onclose   = (e) => this._onClose((e as { code?: number } | undefined)?.code);
  }

  private _onOpen(): void {
    this._resetActivity();
  }

  private _onRawMessage(raw: MessageEvent): void {
    this._resetActivity();
    let msg: WsMessage;
    try {
      msg = JSON.parse(raw.data as string) as WsMessage;
    } catch {
      return;
    }
    if (typeof msg.data === 'string') {
      try { msg.data = JSON.parse(msg.data); } catch { /* leave as string */ }
    }
    this._handleMessage(msg);
  }

  /** The channel of a message, also the one with the events for the user. */
  private _channelOf(msg: WsMessage): Channel | undefined {
    const name = msg.channel ?? '';
    return this._channels[name] ?? (this.user._channel?.name === name ? this.user._channel : undefined);
  }

  private _stayAway(): void {
    this._intentional = true;
    this._refused = true;
  }

  private _handleMessage(msg: WsMessage): void {
    switch (msg.event) {

      case 'amarwave:connection_established': {
        const d = msg.data as { socket_id: string };
        this.socketId = d.socket_id;
        this._retries = 0;
        this._setState('connected');
        Object.values(this._channels).forEach(ch => {
          ch.subscribed = false;
          void this._doSubscribe(ch);
        });
        if (this._signin) void this._doSignin();
        break;
      }

      case 'amarwave:error': {
        const errData = msg.data as { message?: string } | string;
        const errMsg  = typeof errData === 'object' ? errData.message : errData;
        if (errMsg?.startsWith('user sign-in')) this.user._failed(errMsg);
        this._onError(new Error(errMsg ?? 'Server error'));
        break;
      }

      case 'amarwave:signin_success': {
        const user = JSON.parse((msg.data as { user_data: string }).user_data) as Record<string, unknown>;
        void this._doSubscribe(this.user._signedIn(user, this));
        break;
      }

      case 'amarwave_internal:watchlist_events':
        this.user.watchlist._changed((msg.data as { events: { name: string; user_ids: string[] }[] }).events);
        break;

      case 'amarwave_internal:subscription_count': {
        const ch = this._channelOf(msg);
        if (ch) {
          ch.subscriptionCount = (msg.data as { subscription_count: number }).subscription_count;
          ch._fireEvent('subscription_count', ch.subscriptionCount);
        }
        break;
      }

      case 'amarwave:cache_miss':
        this._channelOf(msg)?._fireEvent('cache_miss');
        break;

      case 'amarwave:disconnected':
        if ((msg.data as { code?: number } | null)?.code === USER_DISCONNECTED) this._stayAway();
        this._emit(msg.event, { channel: msg.channel, data: msg.data });
        break;

      case 'amarwave:pong':
        this._clearPongTimer();
        break;

      case 'amarwave_internal:subscription_succeeded': {
        const ch = this._channelOf(msg);
        if (ch) {
          ch.subscribed = true;
          ch._lastEventId ??= msg.id;
          ch._setMembers(msg.data);
          ch._fireEvent('subscribed', msg.data);
          ch._fireEvent('amarwave_internal:subscription_succeeded', msg.data);
          ch._flushQueue();
        }
        break;
      }

      case 'amarwave_internal:subscription_error': {
        const ch = this._channels[msg.channel ?? ''];
        if (ch) ch._fireEvent('error', msg.data);
        break;
      }

      case 'amarwave_internal:member_added':
      case 'amarwave_internal:member_removed': {
        const ch = this._channels[msg.channel ?? ''];
        if (ch) ch._memberEvent(msg.event.endsWith('added'), msg.data as Member);
        break;
      }

      default:
        {
          const ch = this._channelOf(msg);
          if (ch) {
            if (msg.id) ch._lastEventId = msg.id;
            ch._fireEvent(msg.event, msg.data);
          }
        }
        this._emit(msg.event, { channel: msg.channel, data: msg.data });
    }
  }

  private _onError(err: Error): void {
    this._emit('error', err);
    this.connection._fireError(err);
    this.connection._fireState(this.state);
  }

  private _onClose(code?: number): void {
    this._clearTimers();
    this.socketId = null;
    this.user._left();
    if (code === USER_DISCONNECTED) this._stayAway();
    Object.values(this._channels).forEach(ch => { ch.subscribed = false; ch.subscriptionCount = null; });

    if (this._intentional) {
      this._setState('disconnected');
      return;
    }

    this._setState('disconnected');

    const max = this._cfg.maxRetries;
    if (max > 0 && this._retries >= max) {
      console.warn('[AmarWave] Max reconnect attempts reached.');
      return;
    }

    const delay = Math.min(
      this._cfg.reconnectDelay * Math.pow(2, this._retries),
      this._cfg.maxReconnectDelay,
    );
    this._retries++;
    this._reTimer = setTimeout(() => this._openSocket(), delay);
  }

  // ─── User sign-in ─────────────────────────────────────────────────────────

  private async _doSignin(): Promise<void> {
    const socketId = this.socketId;
    try {
      const signed = await this._askServer(this._cfg.userAuthEndpoint, { socket_id: socketId });
      if (socketId !== this.socketId) return; // connected again meanwhile
      this._rawSend({ event: 'amarwave:signin', data: { auth: signed['auth'], user_data: signed['user_data'] } });
    } catch (e) {
      if (socketId === this.socketId) this.user._failed((e as Error).message);
    }
  }

  /** Whether there is something to connect for. */
  private get _needed(): boolean {
    return !this._refused && (this._signin || Object.keys(this._channels).length > 0);
  }

  // ─── Channel subscribe ────────────────────────────────────────────────────

  private async _doSubscribe(ch: Channel): Promise<void> {
    const name    = ch.name;
    const payload: { event: string; data: Record<string, string> } = {
      event: 'amarwave:subscribe',
      data:  { channel: name },
    };

    try {
      if (name.startsWith('presence-')) {
        if (this._cfg.appSecret) {
          const cd  = JSON.stringify({ user_id: uid(), user_info: {} });
          const sig = await hmacSHA256(
            this._cfg.appSecret,
            `${this.socketId}:${name}:${cd}`,
          );
          payload.data['auth']         = `${this._cfg.appKey}:${sig}`;
          payload.data['channel_data'] = cd;
        } else {
          await this._serverAuth(ch, payload);
        }
      } else if (name.startsWith('private-')) {
        if (this._cfg.appSecret) {
          const sig = await hmacSHA256(
            this._cfg.appSecret,
            `${this.socketId}:${name}`,
          );
          payload.data['auth'] = `${this._cfg.appKey}:${sig}`;
        } else {
          await this._serverAuth(ch, payload);
        }
      }
    } catch (e) {
      ch._fireEvent('error', (e as Error).message);
      return;
    }

    // After a reconnect the server first sends what this channel missed.
    if (ch._lastEventId) payload.data['last_event_id'] = ch._lastEventId;
    ch._setMe(payload.data['channel_data']);
    this._rawSend(payload);
  }

  private async _serverAuth(
    ch: Channel,
    payload: { data: Record<string, string> },
  ): Promise<void> {
    Object.assign(payload.data, await this._askServer(this._cfg.authEndpoint, {
      socket_id:    this.socketId,
      channel_name: ch.name,
    }));
  }

  /** Asks the app's own server for a signature. */
  private async _askServer(url: string, body: unknown): Promise<Record<string, string>> {
    const res = await fetch(url, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json', ...(this._cfg.auth?.headers ?? {}) },
      body:    JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Auth failed: ${res.status}`);
    return await res.json() as Record<string, string>;
  }

  // ─── AppState (React Native) ──────────────────────────────────────────────

  private _registerAppState(): void {
    try {
      // Dynamic import so the SDK doesn't hard-require react-native at compile time
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { AppState } = require('react-native') as typeof import('react-native');
      this._appStateSub = AppState.addEventListener('change', (nextState) => {
        if (nextState === 'active') {
          // App came to foreground — reconnect if we have channels waiting
          if (this.state === 'disconnected' && this._needed) {
            this._retries = 0;
            this.connect();
          }
        } else if (nextState === 'background') {
          // App went to background — disconnect to save battery/bandwidth
          this._intentional = true;
          this._clearTimers();
          this._ws?.close(1000, 'background');
        }
      });
    } catch {
      // Not running inside React Native — silently ignore
    }
  }

  // ─── NetInfo (network reconnect) ─────────────────────────────────────────

  private _registerNetInfo(): void {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const NetInfo = require('@react-native-community/netinfo').default as {
        addEventListener(
          listener: (state: { isConnected: boolean | null }) => void,
        ): () => void;
      };

      this._netInfoUnsub = NetInfo.addEventListener((state) => {
        const isConnected = state.isConnected ?? false;

        if (!isConnected) {
          // Network lost — close socket so OS doesn't keep a zombie connection
          this._wasConnected = false;
          this._intentional = true;
          this._clearTimers();
          this._ws?.close();
        } else if (!this._wasConnected) {
          // Network restored — reconnect
          this._wasConnected = true;
          this._retries      = 0;
          if (this._needed) {
            this._intentional = false;
            this._openSocket();
          }
        }
      });
    } catch {
      // @react-native-community/netinfo not installed — skip silently
    }
  }

  // ─── Utilities ────────────────────────────────────────────────────────────

  private _rawSend(payload: unknown): void {
    if (this._ws?.readyState === WebSocket.OPEN) {
      this._ws.send(JSON.stringify(payload));
    }
  }

  private _setState(s: ConnectionState): void {
    this.state = s;
    this._emit(s);
    this.connection._fireState(s);
  }

  private _resetActivity(): void {
    this._clearActivityTimer();
    this._actTimer = setTimeout(() => {
      const ping = this._cfg.disableStats
        ? { event: 'amarwave:ping', data: { stats: false } }
        : { event: 'amarwave:ping', data: {} };
      this._rawSend(ping);
      this._pongTimer = setTimeout(() => {
        console.warn('[AmarWave] Pong timeout — reconnecting');
        this._ws?.close();
      }, this._cfg.pongTimeout);
    }, this._cfg.activityTimeout);
  }

  private _clearActivityTimer(): void {
    if (this._actTimer !== null) { clearTimeout(this._actTimer); this._actTimer = null; }
  }

  private _clearPongTimer(): void {
    if (this._pongTimer !== null) { clearTimeout(this._pongTimer); this._pongTimer = null; }
  }

  private _clearTimers(): void {
    this._clearActivityTimer();
    this._clearPongTimer();
    if (this._reTimer !== null) { clearTimeout(this._reTimer); this._reTimer = null; }
  }
}
