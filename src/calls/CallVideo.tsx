import React, { useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { RTCView, type RTCVideoViewProps } from '@livekit/react-native-webrtc';
import type { ElementInfo, RemoteVideoTrack } from 'livekit-client';
import type { Call } from './Call';
import { useCall } from './useCall';

const Picture = RTCView as unknown as ComponentType<RTCVideoViewProps>;
const FILL = { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 } as const;

export interface CallVideoProps {
  call: Call;
  userId: string;
  style?: StyleProp<ViewStyle>;
  /**
   * `cover` fills the box and cuts the rest off, `contain` shows the whole picture.
   * Without it, the picture fills the box unless more than 30% would be cut off.
   */
  fit?: 'cover' | 'contain';
  /** Lies over other pictures, as your own small one. */
  onTop?: boolean;
  /** Shown while there is no picture, as an avatar. */
  children?: ReactNode;
}

/** Tells the media server how big a picture is shown, so that it sends no bigger one. */
class Shown implements ElementInfo {
  element = {};
  size = [0, 0] as [number, number];
  visible = true;
  visibilityChangedAt: number | undefined;
  pictureInPicture = false;
  handleResize?: () => void;
  handleVisibilityChanged?: () => void;
  width = () => this.size[0];
  height = () => this.size[1];
  observe() { /* onLayout tells it */ }
  stopObserving() { /* nothing to stop */ }
}

/** The picture of one user in a call, for a design of your own. */
export function CallVideo({ call, userId, style, fit, onTop, children }: CallVideoProps) {
  useCall(call);
  const track = call._picture(userId);
  const shown = useMemo(() => new Shown(), []);
  const [box, setBox] = useState(0);
  const [picture, setPicture] = useState(0);

  useEffect(() => {
    const remote = track as RemoteVideoTrack | null;
    if (!remote?.isAdaptiveStream) return;
    remote.observeElementInfo(shown);
    return () => remote.stopObservingElementInfo(shown);
  }, [track, shown]);

  const cut = box && picture ? Math.min(box / picture, picture / box) : 1;
  return (
    <View
      style={[{ overflow: 'hidden' }, style]}
      onLayout={({ nativeEvent: { layout } }) => {
        shown.size = [layout.width, layout.height];
        shown.handleResize?.();
        setBox(layout.height ? layout.width / layout.height : 0);
      }}
    >
      {track ? (
        <Picture
          style={FILL}
          streamURL={(track.mediaStream as { toURL?(): string } | undefined)?.toURL?.() ?? ''}
          objectFit={fit ?? (cut < 0.7 ? 'contain' : 'cover')}
          mirror={userId === call.me && call.frontCamera}
          zOrder={onTop ? 1 : 0}
          onDimensionsChange={({ nativeEvent: { width, height } }) => setPicture(height ? width / height : 0)}
        />
      ) : children}
    </View>
  );
}
