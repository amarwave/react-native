/** Where a user is in a call. */
export type PersonState = 'ringing' | 'in' | 'rejected' | 'busy' | 'missed' | 'left' | 'removed';

/**
 * - `incoming`: somebody calls, and you did not answer yet
 * - `connecting`: you called or accepted, picture and sound are being connected
 * - `connected`: you are in the call. The others may still ring, see `people`
 * - `reconnecting`: the network is gone, it comes back by itself
 * - `ended`: over, see `endReason`
 */
export type CallState = 'incoming' | 'connecting' | 'connected' | 'reconnecting' | 'ended';

export interface StartOptions {
  /** A video call. Without it, a call with sound only. */
  video?: boolean;
}

export interface CallsConfig {
  /**
   * The full address on your server that allows a call, as `https://example.com/call/auth`.
   * It gets `{ to, video, call_id }` and answers with `authorizeCall()`.
   */
  authEndpoint: string;
  /** Extra headers for `authEndpoint`, as for the login of your user. */
  auth?: { headers?: Record<string, string> };
  /**
   * Android: the notification while there is a call. It keeps the sound on when the
   * user opens another app. `false` turns it off: then the call is silent there.
   */
  notification?: CallNotification | false;
  /**
   * The words of a call that rings while the app is closed or the phone is locked.
   * It needs Beams, see the guide. `false`: ring only while the app is open.
   * An iPhone has its own words and uses only `icon`.
   */
  ringing?: CallRinging | false;
}

export interface CallRinging {
  /** @default "Audio call" */
  audio?: string;
  /** @default "Video call" */
  video?: string;
  /** @default "Answer" */
  answer?: string;
  /** @default "Decline" */
  decline?: string;
  /** The name of these notifications in the settings of the phone. @default "Incoming calls" */
  channel?: string;
  /**
   * Name of an image, white on transparent: in `res/drawable`, and for the iPhone in the
   * asset catalog, 120 x 120 pixels. Without it, the icon of the app.
   */
  icon?: string;
}

export interface CallNotification {
  /** @default "Call" */
  title?: string;
  /** @default "Tap to go back to the call" */
  text?: string;
  /** The text of the button. @default "Hang up" */
  hangUp?: string;
  /** Name of an image in `res/drawable`, white on transparent. Without it, the icon of the app. */
  icon?: string;
}

/** @internal A call as AmarWave sends it. */
export interface CallView {
  id:      string;
  video:   boolean;
  by:      string;
  people:  Record<string, PersonState>;
  version: number;
  ended?:  string;
  key?:    string;
}

/** @internal */
export interface Pass {
  url:   string;
  token: string;
}

/** What calls use of the client. */
export interface AmarWaveClient {
  readonly apiUrl: string;
  /** Stay connected in the background, or stop doing so. */
  _keepOpen(on: boolean): void;
  /** The address of this iPhone for calls, for Beams. */
  _callToken(token: string): void;
  readonly user: {
    readonly id: string | null;
    bind(event: string, fn: (data: any) => void): unknown;
  };
}

export class CallsError extends Error {
  /** `status` is the HTTP status when a server refused. */
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'CallsError';
  }
}
