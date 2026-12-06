package to.datacub.flutter;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.os.Build;

import androidx.annotation.NonNull;

import java.util.HashMap;
import java.util.Map;

import io.flutter.embedding.engine.plugins.FlutterPlugin;
import io.flutter.plugin.common.MethodCall;
import io.flutter.plugin.common.MethodChannel;

/**
 * The one thing Dart cannot read on its own: the app's id, version and build, the OS version and a
 * private folder for the SDK's state. Nothing that identifies the device.
 */
public final class DatacubPlugin implements FlutterPlugin, MethodChannel.MethodCallHandler {
  private MethodChannel channel;
  private Context context;

  @Override
  public void onAttachedToEngine(@NonNull FlutterPluginBinding binding) {
    context = binding.getApplicationContext();
    channel = new MethodChannel(binding.getBinaryMessenger(), "to.datacub.flutter");
    channel.setMethodCallHandler(this);
  }

  @Override
  public void onDetachedFromEngine(@NonNull FlutterPluginBinding binding) {
    channel.setMethodCallHandler(null);
    channel = null;
  }

  @Override
  @SuppressWarnings("deprecation")
  public void onMethodCall(@NonNull MethodCall call, @NonNull MethodChannel.Result result) {
    if (!"info".equals(call.method)) {
      result.notImplemented();
      return;
    }
    Map<String, Object> info = new HashMap<>();
    info.put("id", context.getPackageName());
    info.put("os", Build.VERSION.RELEASE);
    try {
      // not backed up: a restore on another phone must not carry this install's ids across
      info.put(
          "dir",
          (Build.VERSION.SDK_INT >= 21 ? context.getNoBackupFilesDir() : context.getFilesDir())
              .getAbsolutePath());
    } catch (Exception ignored) {
    }
    try {
      PackageInfo p = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
      info.put("version", p.versionName);
      info.put(
          "build",
          String.valueOf(Build.VERSION.SDK_INT >= 28 ? p.getLongVersionCode() : p.versionCode));
    } catch (Exception ignored) {
    }
    result.success(info);
  }
}
