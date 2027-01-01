import * as phone from './engine';
import { Call, getTracks } from './Call';
import { Emitter } from './Emitter';
import { CallsError, type AmarWaveClient, type CallsConfig, type CallView, type Pass, type StartOptions } from './types';

const TIMEOUT = 20_000;

interface Answer {
  call:  CallView;
  pass?: Pass | null;
}

export interface CallsEvents {
  /** Somebody calls. Answer with `call.accept()` or `call.reject()`. */
  incoming: [Call];
}

/**
 * Audio and video calls, for two people or a group.
 *
 * The user must be signed in on the AmarWave connection, because the calls come
 * in on the user's own channel.
 *
 * @example
 * const aw = new AmarWave({ appKey: 'YOUR_APP_KEY', userAuthEndpoint: 'https://example.com/user/auth' });
 * aw.signin();
 * const calls = new AmarWaveCalls(aw, { authEndpoint: 'https://example.com/call/auth' });
 *
 * calls.on('incoming', (call) => { ... });
 * const call = await calls.start(['karim'], { video: true });
 */
export class AmarWaveCalls extends Emitter<CallsEvents> {
  /** The call that rings or runs in this app. */
  current: Call | null = null;

  /** @internal */
  _phone = phone;

  private _starting = false;
  /** News of calls that `start()` does not know yet, as an answer can be faster. */
  private _early: CallView[] = [];
  /** An incoming call that no listener has heard of yet. */
  private _untold: Call | null = null;
  /** The phone rings for this call, not the app. */
  private _held = false;

  constructor(private _aw: AmarWaveClient, readonly _config: CallsConfig) {
    super();
    if (typeof _aw?.apiUrl !== 'string') throw new CallsError('AmarWaveCalls needs the client of amarwave-react-native');
    if (!/^https?:/.test(_config?.authEndpoint ?? '')) throw new CallsError('authEndpoint must be a full address, as https://example.com/call/auth');
    _aw.user.bind('aw-call', (view: CallView) => this._news(view));
    _aw.user.bind('signed_in', () => { void this.current?._refresh(); });
    this._phone.setRinging(_aw.apiUrl, _config.ringing, {
      answered: () => { void this._answered(); },
      hangUp: () => { void this.current?.hangUp().catch(() => { /* AmarWave notices it by itself */ }); },
      mute: (muted) => this.current?._muteByPhone(muted),
      token: (token) => _aw._callToken(token),
    });
    void this._answered(); // the answer may have started this app
  }

  /** `incoming` is also sent to a listener that comes after the call. */
  override on<K extends keyof CallsEvents>(event: K, fn: (...args: CallsEvents[K]) => void): this {
    super.on(event, fn);
    if (event === 'incoming' && this._untold) queueMicrotask(() => this._tell());
    return this;
  }

  /**
   * The names that a phone shows when it rings by itself, by user ID. They are kept
   * on the phone. Call it again when they change.
   */
  setNames(names: Record<string, string>): void {
    this._phone.setNames(names);
  }

  /** Android 14 and newer: may a call fill the lock screen? Without it, it rings as a notification. */
  canFillLockScreen(): Promise<boolean> {
    return this._phone.canFillLockScreen();
  }

  /** Opens the page of the phone's settings where the user can allow it. */
  openLockScreenSettings(): void {
    this._phone.openLockScreenSettings();
  }

  /**
   * Call one user or a group. Asks for the microphone, and the camera in a video
   * call, before anybody rings. When everybody is busy, the call is `ended` at once.
   */
  async start(to: string | number | (string | number)[], options: StartOptions = {}): Promise<Call> {
    const me = this._aw.user.id;
    if (!me) throw new CallsError('Sign in first: aw.signin()');
    if (this._starting || this.current) throw new CallsError('There is a call already');
    this._starting = true;
    this._early = [];
    this._aw._keepOpen(true); // the question for the microphone counts as background
    try {
      const video = options.video === true;
      const tracks = await getTracks(this._phone, video);
      try {
        const { call: view, pass } = await this._order([to].flat(), video);
        const call = new Call(this, view, me, 'connecting');
        if (view.ended || !pass) {
          tracks.forEach((t) => t.stop());
          call._end(view.ended ?? 'ended');
          return call;
        }
        this.current = call;
        this._early.filter((v) => v.id === call.id).forEach((v) => call._apply(v));
        if (call.state === 'ended') tracks.forEach((t) => t.stop());
        else void call._join(pass, tracks);
        return call;
      } catch (e) {
        tracks.forEach((t) => t.stop());
        throw e;
      }
    } finally {
      this._starting = false;
      this._early = [];
      if (!this.current) this._aw._keepOpen(false);
    }
  }

  private _news(view: CallView): void {
    const me = this._aw.user.id;
    if (!me) return;
    if (this.current?.id === view.id) return this.current._apply(view);
    if (this._starting) this._early.push(view);
    // In another call AmarWave does not ring. An old call of this app may still be open here.
    if (view.ended || view.people[me] !== 'ringing' || this.current) return;
    const call = new Call(this, view, me, 'incoming');
    this._held = this._config.ringing !== false;
    this.current = this._untold = call;
    this._aw._keepOpen(true);
    if (!this._held) return this._tell();
    this._phone.whenShown({ id: view.id, video: view.video, by: view.by, user: me, key: view.key ?? '', version: view.version }, async (waited) => {
      if (waited) await this._answered(); // the answer may have opened the app
      if (this._untold !== call) return;
      this._phone.stopRinging(call.id); // it rings here now
      this._held = false;
      this._tell();
    });
  }

  private _tell(): void {
    const call = this._untold;
    if (!call || this._held || !this._has('incoming')) return;
    this._untold = null;
    this._emit('incoming', call);
  }

  /** The user answered on the lock screen or in the notification. */
  private async _answered(): Promise<void> {
    const it = await this._phone.takeAnswered().catch(() => null);
    const me = this._aw.user.id;
    if (!it) return;
    if (me && me !== it.user) return this._phone.callOver(it.id, 'ended'); // somebody else uses this phone now
    this._held = false;
    let call = this.current;
    if (!call && !this._starting) {
      call = new Call(this, { ...it, people: { [it.by]: 'in', [it.user]: 'ringing' } }, it.user, 'connecting');
      this.current = this._untold = call;
      this._aw._keepOpen(true);
    }
    if (call?.id !== it.id) return this._phone.notAnswered(it.id);
    const done = call._answer();
    this._tell(); // after the state has changed: the user is not asked again
    await done;
  }

  /** @internal */
  _over(call: Call): void {
    if (this.current !== call) return;
    this.current = null;
    if (this._untold === call) this._untold = null;
    this._aw._keepOpen(this._starting);
    this._phone.callOver(call.id, call.endReason ?? '');
  }

  /** @internal Asks the customer's server, then AmarWave rings. */
  async _order(to: (string | number)[], video: boolean, callId?: string): Promise<Answer> {
    const signed = await send(this._config.authEndpoint,
      { to: to.map(String), video, ...(callId ? { call_id: callId } : {}) }, this._config.auth?.headers);
    if (!signed?.auth || !signed?.call) throw new CallsError('Your server did not answer with authorizeCall()');
    return this._post('', { auth: signed.auth, call: signed.call });
  }

  /** @internal */
  async _post(path: string, body: Record<string, unknown>): Promise<Answer> {
    return (await send(`${this._aw.apiUrl}/api/v1/calls${path}`, body)).data;
  }
}

async function send(url: string, body: unknown, headers?: Record<string, string>): Promise<any> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT);
  try {
    const res = await fetch(url, {
      method: 'POST', signal: abort.signal, body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
    });
    const answer = await res.json().catch(() => null);
    if (!res.ok) throw new CallsError(String(answer?.message || answer?.error || `The server answered ${res.status}`), res.status);
    return answer;
  } catch (e) {
    if (e instanceof CallsError) throw e;
    throw new CallsError(abort.signal.aborted ? 'The server does not answer' : 'The server cannot be reached');
  } finally {
    clearTimeout(timer);
  }
}
