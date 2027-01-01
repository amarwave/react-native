/** What calls use of the phone and of LiveKit. */
import './first'; // before LiveKit
import { AppRegistry, AppState, DeviceEventEmitter, NativeEventEmitter, NativeModules, Platform } from 'react-native';
import { AndroidAudioTypePresets, AudioSession, registerGlobals, setupIOSAudioManagement, type AppleAudioConfiguration } from '@livekit/react-native';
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

/** Our iPhone code, which rings with CallKit. Missing until the app is built again. */
interface Apple {
  setRinging(api: string | null, texts: CallRinging | null): void;
  setNames(names: Record<string, string>): void;
  token(): Promise<string | null>;
  ring(call: Answered): Promise<boolean>;
  takeAnswered(): Promise<string | null>;
  over(id: string, reason: string): void;
  setMuted(muted: boolean): void;
  hasHeadset(): Promise<boolean>;
}
const apple = (): Apple | undefined => (Platform.OS === 'ios' ? NativeModules.AmarWaveCall as Apple | undefined : undefined);

/** @internal A call that the phone rings for, or that the user answered there. */
export interface Answered {
  id: string; video: boolean; by: string; user: string; key: string; version: number;
}

/** What the user does on the lock screen, in the notification, or in the calls of the iPhone. */
export interface RingingEvents {
  answered(): void;
  /** iPhone only, as the next two: Android has its own notification during a call. */
  hangUp(): void;
  mute(muted: boolean): void;
  /** The address of this iPhone for calls. Beams gives it to AmarWave. */
  token(token: string): void;
}

/** Ring while the app is closed, or not. */
export function setRinging(api: string, texts: CallRinging | false | undefined, on: RingingEvents): void {
  (native() ?? apple())?.setRinging(texts === false ? null : api, texts || null);
  if (android) DeviceEventEmitter.addListener('AmarWaveCallAnswer', on.answered);
  const iphone = apple();
  if (!iphone) return;
  const events = new NativeEventEmitter(NativeModules.AmarWaveCall);
  events.addListener('AmarWaveCallAnswer', on.answered);
  events.addListener('AmarWaveCallHangUp', on.hangUp);
  events.addListener('AmarWaveCallMute', on.mute);
  if (texts === false) return;
  events.addListener('AmarWaveCallToken', on.token);
  void iphone.token().then((token) => { if (token) on.token(token); });
}
export const setNames = (names: Record<string, string>): void => (native() ?? apple())?.setNames(names);
export const takeAnswered = async (): Promise<Answered | null> => JSON.parse(await (native() ?? apple())?.takeAnswered() ?? 'null');
export const stopRinging = (id: string): void => native()?.stopRinging(id);
/**
 * Runs `fn` when the app itself must ring. On Android that is when the user sees the app:
 * the push message rings before that, also when the app is still connected in the
 * background. An iPhone rings for the app at any time. Without the push, it does so now.
 */
export function whenShown(call: Answered, fn: (waited: boolean) => void): void {
  const iphone = apple();
  if (iphone) return void iphone.ring(call).catch(() => false).then((rings) => { if (!rings) fn(false); });
  if (!android || AppState.currentState === 'active') return fn(false);
  const sub = AppState.addEventListener('change', (state) => {
    if (state !== 'active') return;
    sub.remove();
    fn(true);
  });
}
export function callOver(id: string, reason: string): void {
  native()?.over();
  apple()?.over(id, reason);
}
/** The app is in another call. The iPhone must not go on showing this one. */
export const notAnswered = (id: string): void => apple()?.over(id, 'could not connect');
/** The iPhone shows that the microphone is off, also on the lock screen. */
export const showMuted = (muted: boolean): void => apple()?.setMuted(muted);
/** iOS gives no camera to an app that the user does not see. Android shows the app over the lock screen. */
export const isHidden = (): boolean => Platform.OS === 'ios' && AppState.currentState === 'background';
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
    if (android) void sound.then(() => AudioSession.stopAudioSession()).catch(() => { /* off already */ });
  };
}

/**
 * LiveKit turns the sound of an iPhone on and off by itself, or finds it on when the user
 * answered with CallKit. Here only how: as a call, and not together with music.
 */
function appleSound(speaker: boolean): AppleAudioConfiguration {
  const how: AppleAudioConfiguration = {
    audioCategory: 'playAndRecord',
    audioCategoryOptions: speaker ? ['allowBluetooth', 'defaultToSpeaker'] : ['allowBluetooth'],
    audioMode: speaker ? 'videoChat' : 'voiceChat',
  };
  setupIOSAudioManagement(speaker, { recording: how, playout: how });
  return how;
}

async function startSound(video: boolean): Promise<void> {
  if (!android) return void appleSound(video);
  await AudioSession.configureAudio({
    android: {
      audioTypeOptions: AndroidAudioTypePresets.communication,
      preferredOutputList: ['bluetooth', 'headset', ...(video ? ['speaker', 'earpiece'] as const : ['earpiece', 'speaker'] as const)],
    },
  });
  await AudioSession.startAudioSession();
}

/** Is a headset there? Its user does not want the loudspeaker without asking. */
export const hasHeadset = async (): Promise<boolean> => (android
  ? (await AudioSession.getAudioOutputs()).some((o) => o === 'bluetooth' || o === 'headset')
  : await apple()?.hasHeadset() ?? false);

/** Returns whether the loudspeaker is on now: a tablet has no small speaker at the ear. */
export async function setSpeaker(on: boolean): Promise<boolean> {
  if (!android) {
    await AudioSession.setAppleAudioConfiguration(appleSound(on));
    await AudioSession.selectAudioOutput(on ? 'force_speaker' : 'default');
    return on;
  }
  const there = await AudioSession.getAudioOutputs();
  const to = (on ? ['speaker'] : ['bluetooth', 'headset', 'earpiece']).find((o) => there.includes(o));
  if (to) await AudioSession.selectAudioOutput(to);
  return on || !to;
}
