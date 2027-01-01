package io.amarwave.reactnative;

import com.facebook.react.ReactPackage;
import com.facebook.react.bridge.NativeModule;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.uimanager.ViewManager;

import java.lang.reflect.Field;
import java.util.Collections;
import java.util.List;

public class AmarWavePackage implements ReactPackage {
  /** React Native makes all packages first, then their modules. Later would be too late. */
  public AmarWavePackage() {
    smallFirstPacket();
  }

  /**
   * LiveKitReactNative.setup() puts the start of the encryption into the first packets, and they
   * get bigger than 512 bytes. The media server closes a TCP connection that starts so, and in a
   * network without UDP no call connects (github.com/livekit/livekit/issues/5423).
   * By name, because an app without calls has no LiveKit.
   */
  private static void smallFirstPacket() {
    try {
      Class<?> type = Class.forName("io.livekit.reactnative.webrtc.WebRTCModuleOptions");
      Object options = type.getMethod("getInstance").invoke(null);
      Field trials = type.getField("fieldTrials");
      String now = (String) trials.get(options);
      if (now != null) trials.set(options, now.replace("WebRTC-IceHandshakeDtls/Enabled/", ""));
    } catch (ReflectiveOperationException e) { /* no LiveKit, or another version: as it was */ }
  }

  @Override
  public List<NativeModule> createNativeModules(ReactApplicationContext context) {
    return Collections.singletonList(new CallModule(context));
  }

  @Override
  public List<ViewManager> createViewManagers(ReactApplicationContext context) {
    return Collections.emptyList();
  }
}
