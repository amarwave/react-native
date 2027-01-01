import type * as LiveKit from 'livekit-client';
import type * as Phone from './engine';
import type { AmarWaveCalls } from './AmarWaveCalls';
import { Emitter } from './Emitter';
import { CallsError, type CallState, type CallView, type Pass, type PersonState } from './types';

/** Without network for so long, the call is over. */
const GIVE_UP = 30_000;
/** AmarWave ends a ring after 45 seconds. This is for when that news never arrives. */
const RING = 55_000;
// When the phone is locked, Android takes the camera away. Turning it off in that moment crashes the app.
const CAMERA_REST = 1000;
/** After the media server closed the connection, so long for the news why. */
const WHY = 3_000;

export interface CallEvents {
  /** `state` changed. */
  state: [CallState];
  /** Somebody rings, joined, left, or the call changed to video. See `people` and `video`. */
  people: [Record<string, PersonState>];
  /** The picture, microphone or loudspeaker of a user changed. See `isMuted()` and `<CallVideo>`. */
  media: [userId: string];
  /** The users who speak now. */
  speaking: [userIds: string[]];
  /** The call is over. Also sent to listeners that come too late. */
  ended: [reason: string];
}

/**
 * One call. You get it from `calls.start()` or from the event `incoming`.
 *
 * @example
 * <CallView call={call} style={{ flex: 1 }} />
 * <Button title="Hang up" onPress={() => call.hangUp()} />
 */
export class Call extends Emitter<CallEvents> {
  readonly id: string;
  /** The user who started the call. */
  readonly from: string;
  /** Is this a video call? A call with sound only can change to video. */
  video: boolean;
  state: CallState;
  /** Everybody who was called, with where they are. */
  people: Record<string, PersonState>;
  /** Why the call ended: `hung up`, `rejected`, `busy`, `no answer`, `cancelled`, `ended`, `removed`, `connection lost`, ... */
  endReason: string | null = null;
  /** The users who speak now. */
  speaking: string[] = [];
  /** Is the own picture from the front camera? Then `<CallVideo>` mirrors it. */
  frontCamera = true;
  /** The app is in the background: the sound goes on, the camera waits. */
  background = false;

  private _version: number;
  private _key: string;
  private _room: LiveKit.Room | null = null;
  private _own: LiveKit.LocalTrack[] = [];
  private _speaker = false;
  private _cameraWaits = false;
  private _rest: ReturnType<typeof setTimeout> | undefined;
  private _stopPhone: (() => void) | null = null;
  private _timer: ReturnType<typeof setTimeout> | undefined;
  private _accepting = false;
  /** Muted on the lock screen of the iPhone, maybe before the call is connected. */
  private _phoneMuted = false;
  private _phone: typeof Phone;

  /** @internal */
  constructor(private _calls: AmarWaveCalls, view: CallView, readonly me: string, state: CallState) {
    super();
    this._phone = _calls._phone;
    this.id = view.id;
    this.from = view.by;
    this.video = view.video;
    this.people = view.people;
    this.state = state;
    this._version = view.version;
    this._key = view.key ?? '';
    if (state === 'incoming') this._timer = setTimeout(() => this._end('missed'), RING);
  }

  override on<K extends keyof CallEvents>(event: K, fn: (...args: CallEvents[K]) => void): this {
    super.on(event, fn);
    if (event === 'ended' && this.state === 'ended') {
      queueMicrotask(() => (fn as (reason: string) => void)(this.endReason!));
    }
    return this;
  }

  // ─── Answer and leave ──────────────────────────────────────────────────────

  /** Answer. Asks for the microphone, and the camera in a video call, first. */
  async accept(): Promise<void> {
    if (this.state !== 'incoming' || this._accepting) throw new CallsError('This call is not ringing');
    this._accepting = true;
    try {
      const tracks = await getTracks(this._phone, this.video);
      try {
        // It may have ended while the phone asked for the camera.
        if ((this.state as CallState) !== 'incoming') throw new CallsError('This call is over');
        const { call, pass } = await this._do('accept');
        if ((this.state as CallState) !== 'ended') this._set('connecting');
        this._apply(call);
        if ((this.state as CallState) === 'ended') throw new CallsError('This call is over');
        void this._join(pass!, tracks);
      } catch (e) {
        tracks.forEach((t) => t.stop());
        throw e;
      }
    } finally {
      this._accepting = false;
    }
  }

  /** @internal The user has answered already, on the lock screen or in the notification. */
  async _answer(): Promise<void> {
    if (this._accepting || (this.state !== 'incoming' && this._room)) return;
    this._accepting = true;
    this._set('connecting');
    let tracks: LiveKit.LocalTrack[] = [];
    // Behind the lock screen of an iPhone: the camera comes when the user opens the app.
    this.background = this._phone.isHidden();
    this._cameraWaits = this.background && this.video;
    try {
      tracks = await getTracks(this._phone, this.video && !this.background);
      if ((this.state as CallState) === 'ended') throw new CallsError('This call is over');
      const { call, pass } = await this._do('accept');
      this._apply(call);
      if ((this.state as CallState) === 'ended') throw new CallsError('This call is over');
      void this._join(pass!, tracks);
    } catch (e) {
      tracks.forEach((t) => t.stop());
      console.warn('[AmarWave] call:', e);
      const { status } = e as CallsError;
      this._end(status === 409 ? 'answered on another device' : status === 410 ? 'missed' : 'could not connect');
      if (!status) void this._do('reject').catch(() => { /* it is missed then */ });
    } finally {
      this._accepting = false;
    }
  }

  /** Do not answer. */
  async reject(): Promise<void> {
    if (this.state !== 'incoming') return;
    this._end('rejected');
    await this._do('reject').catch(ignoreOver);
  }

  /** Leave the call. It goes on when two others are still in it. */
  async hangUp(): Promise<void> {
    if (this.state === 'incoming') return this.reject();
    if (this.state === 'ended') return;
    this._end('hung up');
    await this._do('leave').catch(ignoreOver);
  }

  // ─── Microphone and camera ─────────────────────────────────────────────────

  mute(): Promise<void> { return this._setMicrophone(false); }
  unmute(): Promise<void> { return this._setMicrophone(true); }
  get muted(): boolean { return this.isMuted(this.me); }

  cameraOff(): Promise<void> { return this._setCamera(false); }

  /** Only in a video call. See `changeToVideo()`. */
  async cameraOn(): Promise<void> {
    if (!this.video) throw new CallsError('This is an audio call. Use changeToVideo().');
    await this._setCamera(true);
  }

  get cameraIsOn(): boolean {
    const pub = this._camera();
    return !!pub && !pub.isMuted;
  }

  private _camera(): LiveKit.TrackPublication | undefined {
    return this._person(this.me)?.getTrackPublication(this._phone.Track.Source.Camera);
  }

  /** Make this a video call for everybody and turn on the own camera. The others turn on theirs with `cameraOn()`. */
  async changeToVideo(): Promise<void> {
    this._need();
    if (!this.video) this._apply((await this._do('video')).call);
    await this.cameraOn();
  }

  private async _setMicrophone(on: boolean): Promise<void> {
    await this._need().localParticipant.setMicrophoneEnabled(on);
    this._phoneMuted = !on;
    this._phone.showMuted(!on);
  }

  /** @internal */
  _muteByPhone(muted: boolean): void {
    this._phoneMuted = muted;
    if (this.state === 'connected' || this.state === 'reconnecting') {
      void this._room?.localParticipant.setMicrophoneEnabled(!muted).catch((e) => console.warn('[AmarWave] microphone:', e));
    }
  }

  private async _setCamera(on: boolean): Promise<void> {
    const room = this._need();
    const me = room.localParticipant;
    if (!on || this._camera()) {
      await me.setCameraEnabled(on);
      return;
    }
    // The permission comes from the media server, a moment after the change to video.
    const allowed = () => { const s = me.permissions?.canPublishSources ?? []; return s.length === 0 || s.includes(1); };
    for (let i = 0; !allowed() && i < 50; i++) await new Promise((r) => setTimeout(r, 100));
    const [track] = await getTracks(this._phone, true, false, this.frontCamera);
    if (this._room !== room) return track!.stop();
    this._own.push(track!);
    await me.publishTrack(track!);
  }

  // ─── Others ────────────────────────────────────────────────────────────────

  /** Ring more users. Your server is asked first, as for a new call. */
  async add(to: string | number | (string | number)[]): Promise<void> {
    this._need();
    const { call } = await this._calls._order([to].flat(), this.video, this.id);
    this._apply(call);
  }

  /** Mute somebody, who can unmute again. Only for the user who started the call. */
  async muteUser(userId: string | number): Promise<void> {
    await this._do('mute', { who: String(userId) });
  }

  /** Take somebody out of the call, or stop ringing. Only for the user who started the call. */
  async removeUser(userId: string | number): Promise<void> {
    this._apply((await this._do('remove', { who: String(userId) })).call);
  }

  /** End the call for everybody. Only for the user who started it. */
  async endForAll(): Promise<void> {
    this._apply((await this._do('end')).call);
  }

  // ─── Picture and sound ─────────────────────────────────────────────────────

  /** Is this user connected without sound? */
  isMuted(userId: string): boolean {
    const pub = this._person(userId)?.getTrackPublication(this._phone.Track.Source.Microphone);
    return !pub || pub.isMuted;
  }

  /** Does the sound come from the loudspeaker? Without it, from the small speaker at the ear or a headset. */
  get speaker(): boolean { return this._speaker; }

  async setSpeaker(on: boolean): Promise<void> {
    this._need();
    this._speaker = await this._phone.setSpeaker(on);
    this._emit('media', this.me);
  }

  /** Change between the front and the back camera. */
  async switchCamera(): Promise<void> {
    const track = this._camera()?.track as LiveKit.LocalVideoTrack | undefined;
    if (!track || !this.cameraIsOn) throw new CallsError('The camera is off');
    const front = !this.frontCamera;
    await track.restartTrack(camera(this._phone, front));
    this.frontCamera = front;
    this._emit('media', this.me);
  }

  // ─── Inside ────────────────────────────────────────────────────────────────

  private _person(userId: string): LiveKit.Participant | undefined {
    return userId === this.me ? this._room?.localParticipant : this._room?.remoteParticipants.get(userId);
  }

  private _need(): LiveKit.Room {
    if (!this._room) throw new CallsError('You are not in this call');
    return this._room;
  }

  private _do(action: string, more?: Record<string, unknown>) {
    return this._calls._post(`/${this.id}/${action}`, { ...more, user_id: this.me, key: this._key });
  }

  /** @internal Takes over news of AmarWave. Older news than known is ignored. */
  _apply(view: CallView): void {
    if (this.state === 'ended' || (view.version <= this._version && !view.ended)) return;
    this._version = view.version;
    this._key = view.key || this._key;
    this.people = view.people;
    const wasVideo = this.video;
    this.video = view.video;
    const mine = view.people[this.me];
    if (view.ended) return this._end(this.state === 'incoming' && mine === 'missed' ? 'missed' : view.ended);
    if (this.state === 'incoming') {
      if (mine === 'missed') return this._end('missed');
      if (mine !== 'ringing' && !this._accepting) return this._end('answered on another device');
    } else if (mine !== 'in' && !this._accepting) {
      return this._end(mine === 'removed' ? 'removed' : 'connection lost');
    }
    this._emit('people', this.people);
    // Who looks at the phone does not hold it to the ear.
    if (this.video && !wasVideo && this._room) {
      void this._phone.hasHeadset().then((headset) => (headset ? undefined : this.setSpeaker(true))).catch(() => { /* the sound stays where it is */ });
    }
  }

  /** @internal The connection to AmarWave is back: ask what happened in between. */
  async _refresh(): Promise<void> {
    if (this.state === 'ended' || this._accepting) return;
    try {
      this._apply((await this._do('state')).call);
    } catch (e) {
      if ((e as CallsError).status === 410) this._end(this.state === 'incoming' ? 'missed' : 'ended');
    }
  }

  private _set(state: CallState): void {
    if (this.state === state || this.state === 'ended') return;
    this.state = state;
    this._emit('state', state);
  }

  /** @internal */
  async _join(pass: Pass, tracks: LiveKit.LocalTrack[]): Promise<void> {
    clearTimeout(this._timer);
    this._own = tracks;
    const lk = this._phone;
    const room = this._room = new lk.Room({
      adaptiveStream: { pixelDensity: 'screen' },
      dynacast: true,
      // With one connection for both directions the picture of the others freezes on a
      // phone as soon as its own camera is added (@livekit/react-native-webrtc 150.2).
      singlePeerConnection: false,
    });
    const E = lk.RoomEvent;
    const news = (p: LiveKit.Participant) => this._emit('media', p.identity);
    room
      .on(E.TrackSubscribed, (_track, _pub, p) => news(p))
      .on(E.TrackUnsubscribed, (_track, _pub, p) => news(p))
      .on(E.LocalTrackPublished, (_pub, p) => news(p))
      .on(E.TrackMuted, (_pub, p) => news(p))
      .on(E.TrackUnmuted, (_pub, p) => news(p))
      .on(E.ParticipantConnected, news)
      .on(E.ParticipantDisconnected, news)
      .on(E.ActiveSpeakersChanged, (list) => {
        this.speaking = list.map((p) => p.identity);
        this._emit('speaking', this.speaking);
      })
      .on(E.SignalReconnecting, () => this._lost())
      .on(E.Reconnecting, () => this._lost())
      .on(E.Reconnected, () => { clearTimeout(this._timer); this._set('connected'); })
      .on(E.Disconnected, () => {
        if (this._room !== room || this.state === 'ended') return;
        // Mostly the call ended or this user was removed, and AmarWave says so in a moment.
        clearTimeout(this._timer);
        this._timer = setTimeout(() => this._giveUp('connection lost'), this.state === 'connecting' ? 0 : WHY);
      });
    this._speaker = this.video;
    this._stopPhone = lk.startPhone(this.video, this._calls._config.notification,
      (next) => this._appState(next), () => { void this.hangUp().catch(() => { /* AmarWave notices it by itself */ }); });
    if (this.background && !lk.isHidden()) this.background = false; // opened before somebody listened
    try {
      await room.connect(pass.url, pass.token);
      for (const track of tracks) {
        if (this._room !== room) return;
        if (this._phoneMuted && track.kind === 'audio') await (track as LiveKit.LocalAudioTrack).mute(); // nobody hears the first moment
        await room.localParticipant.publishTrack(track);
      }
      if (this._room !== room) return;
      clearTimeout(this._timer);
      this._set('connected');
      if (this._phoneMuted !== this.muted) this._muteByPhone(this._phoneMuted); // pressed in the last moment
      this._restCamera(); // the user left the app while it connected, or opened it
    } catch (e) {
      if (this._room !== room) return;
      console.warn('[AmarWave] call:', e);
      this._giveUp('could not connect');
    }
  }

  private _lost(): void {
    if (this.state !== 'connected') return;
    this._set('reconnecting');
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this._giveUp('connection lost'), GIVE_UP);
  }

  private _giveUp(reason: string): void {
    if (this.state === 'ended') return;
    this._end(reason);
    void this._do('leave').catch(() => { /* AmarWave notices it by itself */ });
  }

  /** @internal The picture of a user for `<CallVideo>`, or `null`. Nobody sees it in the background. */
  _picture(userId: string): LiveKit.Track | null {
    const pub = this._person(userId)?.getTrackPublication(this._phone.Track.Source.Camera);
    return this.background || !pub || pub.isMuted ? null : pub.track ?? null;
  }

  /** The phone allows no camera in the background, and others should not see a frozen picture. */
  private _appState(next: string): void {
    const background = next === 'background';
    if (next === 'inactive' || background === this.background) return;
    this.background = background;
    this._emit('media', this.me);
    this._restCamera();
  }

  private _restCamera(): void {
    const { background } = this;
    if (this.state === 'connecting') return; // it comes again when connected
    if (background ? !this.cameraIsOn : !this._cameraWaits) return;
    const early = this._rest !== undefined; // Android has taken the camera, but it was not turned off here
    clearTimeout(this._rest);
    this._rest = undefined;
    this._cameraWaits = background;
    if (background) {
      this._rest = setTimeout(() => { this._rest = undefined; void this._cameraTo(false); }, CAMERA_REST);
    } else {
      void (early ? this._cameraTo(false) : Promise.resolve()).then(() => this._cameraTo(true));
    }
  }

  private async _cameraTo(on: boolean): Promise<void> {
    try {
      if (on && !this._camera()) await this._setCamera(true);
      else await this._room?.localParticipant.setCameraEnabled(on);
    } catch (e) {
      console.warn('[AmarWave] camera:', e);
    }
    this._emit('media', this.me);
  }

  /** @internal */
  _end(reason: string): void {
    if (this.state === 'ended') return;
    clearTimeout(this._timer);
    clearTimeout(this._rest);
    const room = this._room;
    this._room = null;
    this._own.forEach((t) => t.stop());
    this._own = [];
    void room?.disconnect().catch(() => { /* gone anyway */ });
    this._stopPhone?.();
    this._stopPhone = null;
    this.speaking = [];
    this.endReason = reason;
    this._calls._over(this);
    this._set('ended');
    this._emit('ended', reason);
  }
}

function ignoreOver(e: CallsError): void {
  if (e.status !== 410) throw e;
}

const camera = (phone: typeof Phone, front: boolean): LiveKit.VideoCaptureOptions =>
  ({ facingMode: front ? 'user' : 'environment', resolution: phone.VideoPresets.h540.resolution });

/** The microphone, and with `video` the camera. The phone asks the user. */
export async function getTracks(phone: typeof Phone, video: boolean, audio = true, front = true): Promise<LiveKit.LocalTrack[]> {
  const what = !audio ? 'camera' : video ? 'camera or microphone' : 'microphone';
  let tracks: LiveKit.LocalTrack[];
  try {
    tracks = await phone.createLocalTracks({ audio, video: video ? camera(phone, front) : false });
  } catch (e) {
    const { name } = e as Error;
    if (name === 'NotAllowedError' || name === 'SecurityError') throw new CallsError(`The ${what} is not allowed for this app.`);
    if (name === 'NotFoundError') throw new CallsError(`No ${what} found.`);
    if (name === 'NotReadableError') throw new CallsError(`The ${what} is in use by another app.`);
    throw e;
  }
  // When the user allows only one of two, there is no error, just one track less.
  if (tracks.length < Number(audio) + Number(video)) {
    tracks.forEach((t) => t.stop());
    throw new CallsError(`The ${what} is not allowed for this app.`);
  }
  return tracks;
}
