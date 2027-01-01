import type { BeamsConfig, BeamsPlatform, BeamsState } from './types';

/** Sends a request to /api/v1/beams/browser. @internal */
export type BeamsRequest = (path: string, body: Record<string, unknown>) => Promise<Response>;

interface Saved extends BeamsState {
  token:    string;
  fcmToken: string;
  /** The address of an iPhone for calls. */
  voipToken?: string;
  platform: BeamsPlatform;
  savedAt:  number;
}

interface ServerDevice {
  device_id: string;
  token?:    string;
  user_id:   string;
  interests: string[];
}

/** Known devices tell the server once a day that they still exist. */
const REFRESH_MS = 24 * 60 * 60 * 1000;
/** So long Apple may take to give the address for calls. */
const CALL_TOKEN_MS = 20_000;

/** An error from Beams. `status` is the HTTP status, or 0 when there was no answer. */
export class BeamsError extends Error {
  readonly status: number;

  constructor(message: string, status: number = 0) {
    super(message);
    this.name   = 'BeamsError';
    this.status = status;
  }
}

/**
 * Push notifications for this app. They arrive also when the app is closed.
 * Firebase gives the token and shows the notification; AmarWave knows who gets it.
 *
 * @example
 * const beams = aw.beams({ storage: AsyncStorage });
 * await beams.start(await getToken(getMessaging()), Platform.OS);
 * await beams.addInterest('news');
 */
export class Beams {
  private readonly _storageKey: string;
  private _queue: Promise<unknown> = Promise.resolve();
  private _voip: string | undefined;
  private _voipCame: (() => void) | undefined;

  /** @internal Use `aw.beams()`. */
  constructor(private readonly _request: BeamsRequest, appKey: string, private readonly _cfg: BeamsConfig) {
    this._storageKey = `amarwave-beams:${appKey}`;
  }

  /** The saved state of this device, or `null` before `start()`. */
  async getState(): Promise<BeamsState | null> {
    const s = await this._load();
    return s && { deviceId: s.deviceId, userId: s.userId, interests: s.interests };
  }

  /**
   * Save this device. Call it each time the app starts, and when Firebase gives
   * a new token. `platform` is `Platform.OS`.
   *
   * An iPhone that only rings for calls needs no Firebase: pass `null`, after
   * `new AmarWaveCalls()`. With both, this device gets notifications and calls.
   */
  start(fcmToken: string | null, platform: string): Promise<BeamsState> {
    return this._run(async () => {
      if (platform !== 'android' && platform !== 'ios') throw new BeamsError('platform must be "android" or "ios".');
      if (!fcmToken) {
        if (platform !== 'ios') throw new BeamsError('Pass the token of Firebase.');
        await this._callToken();
      }
      const saved = await this._load();
      if (!saved || saved.fcmToken !== (fcmToken ?? '') || this._newVoip(saved) || Date.now() - saved.savedAt >= REFRESH_MS) {
        await this._save(saved, fcmToken ?? '', platform);
      }
      return (await this.getState())!;
    });
  }

  /** Follow an interest (a topic such as "news"). */
  addInterest(name: string): Promise<void> {
    return this._run(async () => {
      if (!(await this._need()).interests.includes(name)) await this._change('interests', async () => ({ add: [name] }));
    });
  }

  /** Stop following an interest. */
  removeInterest(name: string): Promise<void> {
    return this._run(async () => {
      if ((await this._need()).interests.includes(name)) await this._change('interests', async () => ({ remove: [name] }));
    });
  }

  /**
   * Link this device to a user. Your server confirms it: `authEndpoint` gets
   * `{ user_id, device_id }` and returns `{ auth }`.
   */
  setUser(userId: string): Promise<void> {
    return this._run(async () => {
      if ((await this._need()).userId === userId) return;
      await this._change('user', async (deviceId) => ({ user_id: userId, auth: await this._sign(userId, deviceId) }));
    });
  }

  /** Unlink the user, for example when they log out. */
  clearUser(): Promise<void> {
    return this._run(async () => {
      if ((await this._need()).userId !== null) await this._change('user', async () => ({ user_id: '' }));
    });
  }

  /**
   * Tell AmarWave that somebody opened a notification, for the report in the
   * dashboard. Pass the `data` of the Firebase message. It never fails, and does
   * nothing with a message that is not from AmarWave.
   */
  opened(data: Record<string, unknown> | null | undefined): Promise<void> {
    return this._report(data, 'opened');
  }

  /**
   * Tell AmarWave that a notification arrived. Only for Android, where the app
   * can see this; AmarWave does not count it for iPhones.
   */
  delivered(data: Record<string, unknown> | null | undefined): Promise<void> {
    return this._report(data, 'delivered');
  }

  /** Stop notifications and forget this device. */
  stop(): Promise<void> {
    return this._run(async () => {
      const saved = await this._load();
      if (!saved) return;
      try {
        await this._post(`/devices/${saved.deviceId}/delete`, { token: saved.token });
      } catch (e) {
        if ((e as BeamsError).status !== 404) throw e;
      }
      await this._cfg.storage.removeItem(this._storageKey);
    });
  }

  /** @internal The address of this iPhone for calls came, or is a new one. */
  _setCallToken(token: string): void {
    this._voip = token;
    this._voipCame?.();
    this._run(async () => { // `start()` may have been before
      const saved = await this._load();
      if (saved?.platform === 'ios' && this._newVoip(saved)) await this._save(saved, saved.fcmToken, 'ios');
    }).catch((e) => console.warn('[AmarWave] This iPhone does not ring while the app is closed:', (e as Error).message));
  }

  // ─── Utilities ────────────────────────────────────────────────────────────

  private _newVoip(saved: Saved): boolean {
    return this._voip !== undefined && this._voip !== saved.voipToken;
  }

  private async _callToken(): Promise<void> {
    if (this._voip) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await new Promise<void>((resolve, reject) => {
      this._voipCame = resolve;
      timer = setTimeout(() => reject(new BeamsError('This iPhone got no address for calls. Create AmarWaveCalls first, and see the guide.')), CALL_TOKEN_MS);
    }).finally(() => { clearTimeout(timer); this._voipCame = undefined; });
  }

  private async _report(data: Record<string, unknown> | null | undefined, event: 'opened' | 'delivered'): Promise<void> {
    const report = data?.['amarwave_report'];
    if (typeof report !== 'string' || !report) return;
    try {
      await this._request('/reports', { report, event });
    } catch { /* offline: a report is not worth an error */ }
  }

  private async _save(saved: Saved | null, fcmToken: string, platform: BeamsPlatform): Promise<Saved> {
    const voipToken = platform === 'ios' ? this._voip ?? saved?.voipToken : undefined;
    const device = await this._post<ServerDevice>('/devices', {
      ...(fcmToken && { fcm_token: fcmToken }),
      ...(voipToken && { voip_token: voipToken }),
      platform,
      ...(saved && { device_id: saved.deviceId, token: saved.token }),
    });
    return this._store(device, { token: saved?.token ?? '', fcmToken, voipToken, platform });
  }

  /** Change the device. A device that the server deleted is saved again first. */
  private async _change(what: string, body: (deviceId: string) => Promise<Record<string, unknown>>): Promise<void> {
    const send = async (saved: Saved) => {
      const change = await body(saved.deviceId);
      await this._store(await this._post<ServerDevice>(`/devices/${saved.deviceId}/${what}`, { token: saved.token, ...change }), saved);
    };
    const saved = await this._need();
    try {
      await send(saved);
    } catch (e) {
      if (!(e instanceof BeamsError) || e.status !== 404) throw e;
      let again = await this._save(saved, saved.fcmToken, saved.platform);
      if (saved.interests.length) {
        again = await this._store(
          await this._post<ServerDevice>(`/devices/${again.deviceId}/interests`, { token: again.token, add: saved.interests }), again);
      }
      await send(again);
    }
  }

  private async _sign(userId: string, deviceId: string): Promise<string> {
    const { authEndpoint, auth } = this._cfg;
    if (!authEndpoint) throw new BeamsError('Set authEndpoint in aw.beams() to link a user.');
    let res: Response;
    try {
      res = await fetch(authEndpoint, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json', ...auth?.headers },
        body:    JSON.stringify({ user_id: userId, device_id: deviceId }),
      });
    } catch (e) {
      throw new BeamsError(`Your server did not answer at ${authEndpoint}: ${(e as Error).message}`);
    }
    const json = await res.json().catch(() => ({})) as { auth?: string };
    // Never 404: that status means that AmarWave does not know the device.
    if (!res.ok || !json.auth) throw new BeamsError(`Your server did not confirm the user at ${authEndpoint} (status ${res.status}).`);
    return json.auth;
  }

  /** One change at a time. */
  private _run<T>(task: () => Promise<T>): Promise<T> {
    const result = this._queue.then(task, task);
    this._queue  = result.catch(() => undefined);
    return result;
  }

  private async _post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    let res: Response;
    try {
      res = await this._request(path, body);
    } catch (e) {
      throw new BeamsError(`Could not reach AmarWave: ${(e as Error).message}`);
    }
    const json = await res.json().catch(() => ({})) as { message?: string; data?: T };
    if (!res.ok) throw new BeamsError(json.message ?? `Request failed (${res.status})`, res.status);
    return json.data as T;
  }

  private async _need(): Promise<Saved> {
    const saved = await this._load();
    if (!saved) throw new BeamsError('Call start() first.');
    return saved;
  }

  private async _load(): Promise<Saved | null> {
    const text = await this._cfg.storage.getItem(this._storageKey);
    try {
      return JSON.parse(text ?? 'null') as Saved | null;
    } catch {
      return null;
    }
  }

  private async _store(device: ServerDevice, known: Pick<Saved, 'token' | 'fcmToken' | 'voipToken' | 'platform'>): Promise<Saved> {
    const saved: Saved = {
      deviceId:  device.device_id,
      token:     device.token ?? known.token,
      fcmToken:  known.fcmToken,
      voipToken: known.voipToken,
      platform:  known.platform,
      userId:    device.user_id || null,
      interests: device.interests,
      savedAt:   Date.now(),
    };
    await this._cfg.storage.setItem(this._storageKey, JSON.stringify(saved));
    return saved;
  }
}
