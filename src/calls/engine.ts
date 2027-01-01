/** What calls use of the phone and of LiveKit. */
import { AppRegistry, AppState, DeviceEventEmitter, NativeModules, Platform } from 'react-native';
import { AndroidAudioTypePresets, AudioSession, registerGlobals } from '@livekit/react-native';
import type { CallNotification, CallRinging } from './types';

export { createLocalTracks, Room, RoomEvent, Track, VideoPresets } from 'livekit-client';

registerGlobals();

const TASK = 'AmarWaveCall';
const android = Platform.OS === 'android';

/** Our Java code. Missing until the app is built again. */
interface Native {
  start(task: string, n: CallNotification): Promise<void>;
  stop(): void;
  setRinging(api: string | null, texts: CallRinging | null): void;
  setNames(names: Record<string, string>): void;
  takeAnswered(): Promise<string | null>;
  stopRinging(id: string): void;
  over(): void;
  canFillLockScreen(): Promise<boolean>;
  openLockScreenSettings(): void;
}
const native = (): Native | undefined => (android ? NativeModules.AmarWaveCall as Native | undefined : undefined);

/** @internal A call that the user answered on the lock screen or in the notification. */
export interface Answered {
  id: string; video: boolean; by: string; user: string; key: string; version: number;
}

/** Ring while the app is closed, or not. `answered` hears that the user answered there. */
export function setRinging(api: string, texts: CallRinging | false | undefined, answered: () => void): void {
  native()?.setRinging(texts === false ? null : api, texts || null);
  if (android) DeviceEventEmitter.addListener('AmarWaveCallAnswer', answered);
}
export const setNames = (names: Record<string, string>): void => native()?.setNames(names);
export const takeAnswered = async (): Promise<Answered | null> => JSON.parse(await native()?.takeAnswered() ?? 'null');
export const stopRinging = (id: string): void => native()?.stopRinging(id);
/**
 * Runs `fn` when the user sees the app. On Android the push message rings before that,
 * also when the app is still connected in the background.
 */
export function whenShown(fn: (waited: boolean) => void): void {
  if (!android || AppState.currentState === 'active') return fn(false);
  const sub = AppState.addEventListener('change', (state) => {
    if (state !== 'active') return;
    sub.remove();
    fn(true);
  });
}
export const callOver = (): void => native()?.over();
export const canFillLockScreen = async (): Promise<boolean> => await native()?.canFillLockScreen() ?? true;
export const openLockScreenSettings = (): void => native()?.openLockScreenSettings();

/**
 * Android stops the timers of an app in the background, unless a task runs. This
 * one, started by CallService.java, runs as long as the call.
 */
let running: Promise<void> | null = null;
if (android) AppRegistry.registerHeadlessTask(TASK, () => async () => { await running; });

/** Turns on the sound of the phone and keeps the app alive. Returns what stops both. */
export function startPhone(
  video: boolean, notification: CallNotification | false | undefined, appState: (state: string) => void, hangUp: () => void,
): () => void {
  let done!: () => void;
  running = new Promise((resolve) => { done = resolve; });
  const service = native();
  const subs = [AppState.addEventListener('change', appState)];
  if (android && notification !== false) {
    subs.push(DeviceEventEmitter.addListener('AmarWaveCallHangUp', hangUp));
    Promise.resolve(service?.start(TASK, { ...notification }) ?? Promise.reject(new Error('build the app again')))
      .catch((e: Error) => console.warn(`[AmarWave] The call will be silent in the background: ${e.message}`));
  }
  const sound = startSound(video).catch((e) => console.warn('[AmarWave] sound:', e));
  return () => {
    done();
    if (android && notification !== false) service?.stop();
    subs.forEach((s) => s.remove());
    void sound.then(() => AudioSession.stopAudioSession()).catch(() => { /* off already */ });
  };
}

async function startSound(video: boolean): Promise<void> {
  await AudioSession.configureAudio({
    android: {
      audioTypeOptions: AndroidAudioTypePresets.communication,
      preferredOutputList: ['bluetooth', 'headset', ...(video ? ['speaker', 'earpiece'] as const : ['earpiece', 'speaker'] as const)],
    },
    ios: { defaultOutput: video ? 'speaker' : 'earpiece' },
  });
  await AudioSession.startAudioSession();
}

/** Is a headset there? Its user does not want the loudspeaker without asking. */
export const hasHeadset = async (): Promise<boolean> =>
  android && (await AudioSession.getAudioOutputs()).some((o) => o === 'bluetooth' || o === 'headset');

/** Returns whether the loudspeaker is on now: a tablet has no small speaker at the ear. */
export async function setSpeaker(on: boolean): Promise<boolean> {
  if (!android) {
    await AudioSession.selectAudioOutput(on ? 'force_speaker' : 'default');
    return on;
  }
  const there = await AudioSession.getAudioOutputs();
  const to = (on ? ['speaker'] : ['bluetooth', 'headset', 'earpiece']).find((o) => there.includes(o));
  if (to) await AudioSession.selectAudioOutput(to);
  return on || !to;
}
