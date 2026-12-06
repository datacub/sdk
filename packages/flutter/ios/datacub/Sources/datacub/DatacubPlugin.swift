import Flutter
import UIKit

/// The one thing Dart cannot read on its own: the app's id, version and build, the OS version and a
/// private folder for the SDK's state. Nothing that identifies the device.
public final class DatacubPlugin: NSObject, FlutterPlugin {
  public static func register(with registrar: FlutterPluginRegistrar) {
    let channel = FlutterMethodChannel(name: "to.datacub.flutter", binaryMessenger: registrar.messenger())
    registrar.addMethodCallDelegate(DatacubPlugin(), channel: channel)
  }

  public func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    guard call.method == "info" else { return result(FlutterMethodNotImplemented) }
    var info: [String: Any] = ["os": UIDevice.current.systemVersion]
    let bundle = Bundle.main
    if let id = bundle.bundleIdentifier { info["id"] = id }
    if let v = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String { info["version"] = v }
    if let b = bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String { info["build"] = b }
    if var dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
      .appendingPathComponent("datacub", isDirectory: true),
      (try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)) != nil
    {
      // not backed up: a restore on another phone must not carry this install's ids across
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try? dir.setResourceValues(values)
      info["dir"] = dir.path
    }
    result(info)
  }
}
