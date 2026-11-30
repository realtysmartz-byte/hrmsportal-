package in.realtysmartz.hrms;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "DutyTracking")
public class DutyTrackingPlugin extends Plugin {

    private void showDeviceNotification(String title, String body) {
    if (body == null || body.trim().isEmpty()) return;
    try {
      if (Build.VERSION.SDK_INT >= 33 && getActivity() != null) {
        if (androidx.core.content.ContextCompat.checkSelfPermission(
                getActivity(), Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED) {
          androidx.core.app.ActivityCompat.requestPermissions(
              getActivity(),
              new String[] {Manifest.permission.POST_NOTIFICATIONS},
              1003);
        }
      }

      String channelId = "hrms_punch_alerts_v5";
      NotificationManager nm =
          (NotificationManager)
              getContext().getSystemService(android.content.Context.NOTIFICATION_SERVICE);
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm != null) {
        NotificationChannel channel =
            new NotificationChannel(
                channelId, "Attendance & Duty Alerts", NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("Clock In, Clock Out and System notifications");
        channel.enableVibration(true);
        channel.setVibrationPattern(new long[] {0, 300, 200, 300});
        channel.setShowBadge(true);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);

        android.media.AudioAttributes audioAttributes =
            new android.media.AudioAttributes.Builder()
                .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION)
                .build();
        channel.setSound(
            android.provider.Settings.System.DEFAULT_NOTIFICATION_URI, audioAttributes);
        nm.createNotificationChannel(channel);
      }

      Intent launch =
          getContext().getPackageManager().getLaunchIntentForPackage(getContext().getPackageName());
      PendingIntent pi =
          PendingIntent.getActivity(
              getContext(),
              (int) System.currentTimeMillis(),
              launch != null ? launch : new Intent(),
              PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

      NotificationCompat.Builder builder =
          new NotificationCompat.Builder(getContext(), channelId)
              .setContentTitle(title != null ? title : "RS HRMS")
              .setContentText(body)
              .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
              .setSmallIcon(R.drawable.ic_stat_notification)
              .setAutoCancel(true)
              .setContentIntent(pi)
              .setPriority(NotificationCompat.PRIORITY_MAX)
              .setCategory(NotificationCompat.CATEGORY_EVENT)
              .setDefaults(NotificationCompat.DEFAULT_ALL)
              .setSound(android.provider.Settings.System.DEFAULT_NOTIFICATION_URI)
              .setVisibility(NotificationCompat.VISIBILITY_PUBLIC);

      if (nm != null) {
        int notifId = (int) (System.currentTimeMillis() % 100000);
        nm.notify(notifId, builder.build());
        android.util.Log.i("DutyTracking", "Device notification displayed: " + title);
      }
    } catch (Exception e) {
      android.util.Log.e("DutyTracking", "Failed to show notification: " + e.getMessage());
    }
  }

  @PluginMethod
  public void start(PluginCall call) {
    long intervalMs = call.getLong("intervalMs", 60 * 60 * 1000L);
    String apiUrl = call.getString("apiUrl", "https://rshrms.in/api/native/location-ping");

    try {
      android.webkit.CookieManager cm = android.webkit.CookieManager.getInstance();
      cm.flush();
      String cookie = cm.getCookie("https://rshrms.in");
      if (cookie == null || cookie.isEmpty()) {
        cookie = cm.getCookie(apiUrl);
      }
      android.content.SharedPreferences prefs =
          getContext().getSharedPreferences("duty_tracking", android.content.Context.MODE_PRIVATE);
      android.content.SharedPreferences.Editor editor = prefs.edit();
      if (cookie != null && !cookie.isEmpty()) {
        editor.putString("auth_cookie", cookie);
      }
      String employeeId = call.getString("employeeId", "");
      String dutyToken = call.getString("dutyToken", "");
      String employeeEmail = call.getString("employeeEmail", "");
      if (employeeId != null && !employeeId.isEmpty()) {
        editor.putString("employee_id", employeeId);
      }
      if (dutyToken != null && !dutyToken.isEmpty()) {
        editor.putString("duty_token", dutyToken);
      }
      if (employeeEmail != null && !employeeEmail.isEmpty()) {
        editor.putString("employee_email", employeeEmail);
      }
      editor.putBoolean("is_running", true);
      editor.putLong("interval_ms", intervalMs);
      editor.putString("api_url", apiUrl);
      long lastPing = prefs.getLong("last_ping_at", 0L);
      if (lastPing <= 0L || System.currentTimeMillis() - lastPing > 2 * 60 * 60 * 1000L) {
        editor.putLong("last_ping_at", System.currentTimeMillis());
      }
      editor.apply();

      // Schedule exact RTC alarm that wakes device hourly even if app is swiped from recents
      DutyTrackingReceiver.scheduleNextAlarm(getContext(), intervalMs);

      // Cancel any ongoing/persistent duty notification (ID: 4401)
      NotificationManager nm =
          (NotificationManager) getContext().getSystemService(android.content.Context.NOTIFICATION_SERVICE);
      if (nm != null) {
        nm.cancel(4401);
      }
    } catch (Exception ignored) {}

    String title = call.getString("title", null);
    String body = call.getString("body", null);
    if (body != null && !body.trim().isEmpty()) {
      showDeviceNotification(title != null ? title : "✨ Clocked In Successfully!", body);
    }

    // Start DutyTrackingService as background sticky foreground service
    try {
      Intent intent = new Intent(getContext(), DutyTrackingService.class);
      intent.setAction(DutyTrackingService.ACTION_START);
      intent.putExtra(DutyTrackingService.EXTRA_INTERVAL_MS, intervalMs);
      intent.putExtra(DutyTrackingService.EXTRA_API_URL, apiUrl);
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        getContext().startForegroundService(intent);
      } else {
        getContext().startService(intent);
      }
    } catch (Exception ignored) {}

    JSObject result = new JSObject();
    result.put("started", true);
    call.resolve(result);
  }

  @PluginMethod
  public void syncSession(PluginCall call) {
    try {
      String employeeId = call.getString("employeeId", "");
      String employeeEmail = call.getString("employeeEmail", "");
      String dutyToken = call.getString("dutyToken", "");
      android.content.SharedPreferences prefs =
          getContext().getSharedPreferences("duty_tracking", android.content.Context.MODE_PRIVATE);
      android.content.SharedPreferences.Editor editor = prefs.edit();
      if (employeeId != null && !employeeId.isEmpty()) {
        editor.putString("employee_id", employeeId);
      }
      if (employeeEmail != null && !employeeEmail.isEmpty()) {
        editor.putString("employee_email", employeeEmail);
      }
      if (dutyToken != null && !dutyToken.isEmpty()) {
        editor.putString("duty_token", dutyToken);
      }
      editor.apply();

      if (prefs.getBoolean("is_running", false)) {
        try {
          Intent intent = new Intent(getContext(), DutyTrackingService.class);
          intent.setAction(DutyTrackingService.ACTION_START);
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getContext().startForegroundService(intent);
          } else {
            getContext().startService(intent);
          }
        } catch (Exception ignored) {}
      }

      JSObject res = new JSObject();
      res.put("synced", true);
      call.resolve(res);
    } catch (Exception e) {
      call.reject(e.getMessage());
    }
  }

  @PluginMethod
  public void isMockActive(PluginCall call) {
    boolean active = DutyTrackingService.isMockLocationAppActive(getContext());
    JSObject res = new JSObject();
    res.put("isMockActive", active);
    call.resolve(res);
  }

  @PluginMethod
  public void lastKnownFix(PluginCall call) {
    try {
      android.location.LocationManager lm =
          (android.location.LocationManager)
              getContext().getSystemService(android.content.Context.LOCATION_SERVICE);
      if (lm == null) {
        call.resolve(new JSObject());
        return;
      }
      android.location.Location gps = null;
      try {
        gps = lm.getLastKnownLocation(android.location.LocationManager.GPS_PROVIDER);
      } catch (Exception ignored) {}

      android.location.Location net = null;
      try {
        net = lm.getLastKnownLocation(android.location.LocationManager.NETWORK_PROVIDER);
      } catch (Exception ignored) {}

      android.location.Location passive = null;
      try {
        passive = lm.getLastKnownLocation(android.location.LocationManager.PASSIVE_PROVIDER);
      } catch (Exception ignored) {}

      android.location.Location fused = null;
      if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S) {
        try {
          fused = lm.getLastKnownLocation(android.location.LocationManager.FUSED_PROVIDER);
        } catch (Exception ignored) {}
      }

      // Pick the best location: prefer fresher fix, then highest accuracy
      android.location.Location[] candidates = new android.location.Location[] { fused, gps, net, passive };
      android.location.Location best = null;

      for (android.location.Location loc : candidates) {
        if (loc == null) continue;
        if (best == null) {
          best = loc;
          continue;
        }
        long timeDiff = loc.getTime() - best.getTime();
        if (timeDiff > 30_000) {
          best = loc;
        } else if (timeDiff > -30_000) {
          if (loc.hasAccuracy() && best.hasAccuracy() && loc.getAccuracy() < best.getAccuracy()) {
            best = loc;
          }
        }
      }

      JSObject result = new JSObject();
      if (best != null) {
        result.put("lat", best.getLatitude());
        result.put("lng", best.getLongitude());
        if (best.hasAccuracy()) result.put("accuracy", best.getAccuracy());
        result.put("timestamp", best.getTime());
        result.put("isMockLocation", DutyTrackingService.isMockFix(best, getContext()));
      }
      call.resolve(result);
    } catch (SecurityException e) {
      call.resolve(new JSObject());
    }
  }

  @PluginMethod
  public void stop(PluginCall call) {
    try {
      android.content.SharedPreferences prefs =
          getContext().getSharedPreferences("duty_tracking", android.content.Context.MODE_PRIVATE);
      prefs.edit().putBoolean("is_running", false).apply();
      DutyTrackingReceiver.cancelAlarm(getContext());

      // Cancel any duty notification (ID: 4401)
      NotificationManager nm =
          (NotificationManager) getContext().getSystemService(android.content.Context.NOTIFICATION_SERVICE);
      if (nm != null) {
        nm.cancel(4401);
      }
    } catch (Exception ignored) {}

    String title = call.getString("title", null);
    String body = call.getString("body", null);
    if (body != null && !body.trim().isEmpty()) {
      showDeviceNotification(title != null ? title : "👋 Clocked Out Successfully!", body);
    }

    Intent intent = new Intent(getContext(), DutyTrackingService.class);
    intent.setAction(DutyTrackingService.ACTION_STOP);
    try {
      getContext().stopService(intent);
    } catch (Exception ignored) {}

    JSObject result = new JSObject();
    result.put("stopped", true);
    call.resolve(result);
  }

  @PluginMethod
  public void showNotification(PluginCall call) {
    String title = call.getString("title", "RS HRMS");
    String body = call.getString("body", "");
    if (body == null || body.trim().isEmpty()) {
      call.resolve();
      return;
    }

    showDeviceNotification(title, body);
    JSObject res = new JSObject();
    res.put("shown", true);
    call.resolve(res);
  }
}
