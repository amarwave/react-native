package io.amarwave.reactnative;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.ReactContext;
import com.facebook.react.jstasks.HeadlessJsTaskConfig;
import com.facebook.react.jstasks.HeadlessJsTaskContext;

/**
 * Keeps the app, its JavaScript and the microphone running while there is a call,
 * and shows the notification that Android wants for this.
 *
 * It does not extend HeadlessJsTaskService: in the new architecture of React Native
 * that service is never told that its task has ended, and would run for ever.
 */
public class CallService extends Service {
  static final String TASK = "task";
  static final String NOTIFICATION = "notification";
  private static final String HANG_UP = "io.amarwave.HANG_UP";
  private static final String CHANNEL = "amarwave-call";
  private static final int ID = 0x4157;

  private ReactContext react;
  private int task;
  private PowerManager.WakeLock awake;

  @Override
  public int onStartCommand(Intent intent, int flags, int startId) {
    if (intent != null && HANG_UP.equals(intent.getAction())) {
      CallModule.hangUp();
      return START_NOT_STICKY;
    }
    if (intent == null || !show(intent.getBundleExtra(NOTIFICATION))) {
      stopSelf(startId);
      return START_NOT_STICKY;
    }
    keepRunning(intent.getStringExtra(TASK));
    return START_NOT_STICKY; // a call does not come back when Android ended the app
  }

  /** While a task runs, React Native keeps the timers of JavaScript going in the background. */
  private void keepRunning(String name) {
    react = CallModule.app();
    if (react == null || awake != null) return;
    awake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "amarwave:call");
    awake.acquire(24 * 60 * 60 * 1000L);
    task = HeadlessJsTaskContext.getInstance(react)
        .startTask(new HeadlessJsTaskConfig(name, Arguments.createMap(), 0, true));
  }

  @Override
  public void onDestroy() {
    if (awake != null) {
      HeadlessJsTaskContext.getInstance(react).finishTask(task);
      if (awake.isHeld()) awake.release();
    }
    super.onDestroy();
  }

  private boolean show(Bundle texts) {
    try {
      Notification notification = build(texts == null ? new Bundle() : texts);
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        startForeground(ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
      } else {
        startForeground(ID, notification);
      }
      return true;
    } catch (RuntimeException e) { // a permission is missing in AndroidManifest.xml
      Log.w("AmarWave", "The call will be silent in the background: " + e.getMessage());
      return false;
    }
  }

  private Notification build(Bundle texts) {
    String title = texts.getString("title", "Call");
    Notification.Builder builder;
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      NotificationChannel channel = new NotificationChannel(CHANNEL, title, NotificationManager.IMPORTANCE_LOW);
      getSystemService(NotificationManager.class).createNotificationChannel(channel);
      builder = new Notification.Builder(this, CHANNEL);
    } else {
      builder = new Notification.Builder(this);
    }
    String icon = texts.getString("icon");
    int image = icon == null ? 0 : getResources().getIdentifier(icon, "drawable", getPackageName());
    PendingIntent hangUp = PendingIntent.getService(
        this, 0, new Intent(this, CallService.class).setAction(HANG_UP), PendingIntent.FLAG_IMMUTABLE);
    builder
        .setSmallIcon(image != 0 ? image : getApplicationInfo().icon)
        .setContentTitle(title)
        .setContentText(texts.getString("text", "Tap to go back to the call"))
        .setOngoing(true)
        .setUsesChronometer(true)
        .setCategory(Notification.CATEGORY_CALL)
        .addAction(new Notification.Action.Builder(null, texts.getString("hangUp", "Hang up"), hangUp).build());
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
    }
    Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
    if (open != null) {
      builder.setContentIntent(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE));
    }
    return builder.build();
  }

  @Override
  public IBinder onBind(Intent intent) {
    return null;
  }

  /** The user swiped the app away. */
  @Override
  public void onTaskRemoved(Intent intent) {
    CallModule.hangUp();
    super.onTaskRemoved(intent);
  }
}
