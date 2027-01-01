package io.amarwave.reactnative;

import android.app.Activity;
import android.app.NotificationManager;
import android.content.ComponentName;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.ReadableMap;
import com.facebook.react.common.LifecycleState;
import com.facebook.react.modules.core.DeviceEventManagerModule;

import org.json.JSONObject;

/** What JavaScript uses of CallService and Ringing. */
public class CallModule extends ReactContextBaseJavaModule {
  private static ReactApplicationContext app;
  /** The ID of the call that the user answered, until JavaScript takes it. */
  private static volatile String answered;

  CallModule(ReactApplicationContext context) {
    super(context);
    app = context;
  }

  @Override
  public String getName() {
    return "AmarWaveCall";
  }

  @ReactMethod
  public void start(String task, ReadableMap notification, Promise promise) {
    ReactApplicationContext context = getReactApplicationContext();
    Intent intent = new Intent(context, CallService.class);
    intent.putExtra(CallService.TASK, task);
    intent.putExtra(CallService.NOTIFICATION, Arguments.toBundle(notification));
    try {
      // Not startForegroundService(): it crashes the app when the call ends too soon.
      ComponentName service = context.startService(intent);
      if (service == null) {
        promise.reject("no_service", "add CallService to AndroidManifest.xml, see the guide");
      } else {
        promise.resolve(null);
      }
    } catch (RuntimeException e) { // the app is in the background already
      promise.reject("not_started", e.getMessage(), e);
    }
  }

  @ReactMethod
  public void stop() {
    ReactApplicationContext context = getReactApplicationContext();
    context.stopService(new Intent(context, CallService.class));
  }

  // ─── Ringing while the app is closed ───────────────────────────────────────

  /** The address of AmarWave and the texts of the app, or null: do not ring. */
  @ReactMethod
  public void setRinging(String api, ReadableMap texts) {
    SharedPreferences.Editor store = Ringing.store(getReactApplicationContext()).edit();
    if (api == null) {
      store.remove("api").apply();
      return;
    }
    store.putString("api", api);
    for (String name : new String[] {"audio", "video", "answer", "decline", "channel", "icon"}) {
      if (texts != null && texts.hasKey(name)) store.putString("text." + name, texts.getString(name));
      else store.remove("text." + name);
    }
    store.apply();
  }

  @ReactMethod
  public void setNames(ReadableMap names) {
    Ringing.store(getReactApplicationContext()).edit().putString("names", new JSONObject(names.toHashMap()).toString()).apply();
  }

  /** The call that the user answered before JavaScript was there, once, or null. */
  @ReactMethod
  public void takeAnswered(Promise promise) {
    String id = answered;
    answered = null;
    JSONObject call = id == null ? null : Ringing.stop(getReactApplicationContext(), id);
    if (call != null) Ringing.taken = true;
    else if (id != null) Ringing.overLock(getReactApplicationContext(), false); // too late: nothing to show
    promise.resolve(call == null ? null : call.toString());
  }

  /** The app shows this call itself. */
  @ReactMethod
  public void stopRinging(String id) {
    if (id.equals(answered)) return; // takeAnswered() comes
    Ringing.stop(getReactApplicationContext(), id);
  }

  /** The call is over: the phone is locked again. */
  @ReactMethod
  public void over() {
    Ringing.overLock(getReactApplicationContext(), false);
  }

  @ReactMethod
  public void canFillLockScreen(Promise promise) {
    // Both names here are new in Android 14. By name, so that apps built with an older Android SDK compile.
    boolean can = true;
    try {
      can = (Boolean) NotificationManager.class.getMethod("canUseFullScreenIntent")
          .invoke(getReactApplicationContext().getSystemService(NotificationManager.class));
    } catch (ReflectiveOperationException e) { /* older Android: always allowed */ }
    promise.resolve(can);
  }

  @ReactMethod
  public void openLockScreenSettings() {
    if (Build.VERSION.SDK_INT < 34) return;
    ReactApplicationContext context = getReactApplicationContext();
    context.startActivity(new Intent("android.settings.MANAGE_APP_USE_FULL_SCREEN_INTENT",
        Uri.parse("package:" + context.getPackageName())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
  }

  // ─── Inside ────────────────────────────────────────────────────────────────

  static void answered(String id) {
    answered = id;
    tell("AmarWaveCallAnswer");
  }

  static Activity activity() {
    return app() == null ? null : app.getCurrentActivity();
  }

  /** Does the user see the app now? Then it is connected. */
  static boolean inFront() {
    return app() != null && app.getLifecycleState() == LifecycleState.RESUMED;
  }

  static ReactApplicationContext app() {
    return app != null && app.hasActiveReactInstance() ? app : null;
  }

  /** The user pressed the button of the notification, or closed the app. */
  static void hangUp() {
    tell("AmarWaveCallHangUp");
  }

  private static void tell(String event) {
    if (app() != null) {
      app.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class).emit(event, null);
    }
  }
}
