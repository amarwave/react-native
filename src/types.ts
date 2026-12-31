export type Transport = 'ws' | 'wss';

export type ConnectionState =
  | 'initialized'
  | 'connecting'
  | 'connected'
  | 'disconnected';

export type ClusterName =
  | 'default'
  | 'local'
  | 'ap1'
  | 'ap2'
  | 'eu'
  | 'us'
  | (string & {});

export interface AuthOptions {
  headers?: Record<string, string>;
}

export interface AmarWaveConfig {
  appKey: string;
  appSecret?: string;

  wsHost?: string;
  wsPort?: number;
  wssPort?: number;
  apiHost?: string;
  apiPort?: number;
  apiPath?: string;
  wsPath?: string;

  /** @default true, and false only for a local server (localhost or a private network IP address) */
  forceTLS?: boolean;
  cluster?: ClusterName;

  authEndpoint?: string;
  /** Full address on your server that confirms the user for `signin()`. Uses the headers of `auth`. */
  userAuthEndpoint?: string;
  auth?: AuthOptions;

  reconnectDelay?: number;
  maxReconnectDelay?: number;
  /** 0, the default, never gives up. */
  maxRetries?: number;

  activityTimeout?: number;
  pongTimeout?: number;
  /** How long (ms) connecting, or one request to your auth endpoints, may take. Default 20000. */
  connectTimeout?: number;

  /**
   * On a network that blocks WebSocket, connect with normal HTTPS requests instead.
   * @default true
   */
  fallback?: boolean;

  disableStats?: boolean;
  enabledTransports?: Transport[];

  /**
   * Automatically disconnect when the app goes to the background
   * and reconnect when it returns to the foreground.
   * Requires React Native's `AppState` API (available by default).
   * @default true
   */
  handleAppState?: boolean;
}

export interface ResolvedConfig extends Required<AmarWaveConfig> {
  apiHost: string;
  apiPath: string;
  wsPath:  string;
}

export interface AmarWaveEventMap {
  connecting:   undefined;
  connected:    undefined;
  disconnected: undefined;
  error:        Error;
  [event: string]: unknown;
}

export interface ChannelEventMap {
  subscribed: unknown;
  member_added: Member;
  member_removed: Member;
  /** A `cache-` channel has no last event for you. */
  cache_miss: undefined;
  /** How many connections are on the channel now. */
  subscription_count: number;
  error:      string | Error;
  amarwave_internal__subscription_succeeded: unknown;
  amarwave_internal__subscription_error:     string;
  [event: string]: unknown;
}

/** A person on a `presence-` channel, as in `member_added` and `member_removed`. */
export interface Member<T = unknown> {
  user_id:    string;
  /** What your server signed. Not there in `member_removed`. */
  user_info?: T;
}

export type EventListener<T = unknown>   = (data: T) => void;
export type GlobalEventListener         = (event: string, data: unknown) => void;

// ─── Beams ────────────────────────────────────────────────────────────────────

/** Keeps a small text on the device. AsyncStorage has these functions. */
export interface BeamsStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<unknown>;
  removeItem(key: string): Promise<unknown>;
}

export interface BeamsConfig {
  storage: BeamsStorage;
  /** Full address on your server that confirms the user. Needed for `setUser()`. */
  authEndpoint?: string;
  /** Extra headers for `authEndpoint`, such as the login token of the user. */
  auth?: { headers?: Record<string, string> };
}

export type BeamsPlatform = 'android' | 'ios';

export interface BeamsState {
  deviceId:  string;
  userId:    string | null;
  interests: string[];
}
