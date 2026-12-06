// swift-tools-version: 5.9

import Foundation
import PackageDescription

// Flutter 3.44 and later provide FlutterFramework next to the plugin; earlier versions link
// Flutter themselves and have no such package.
let flutter = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
  .appendingPathComponent("../FlutterFramework/Package.swift").standardized.path
let hasFlutterFramework = FileManager.default.fileExists(atPath: flutter)

let package = Package(
  name: "datacub",
  platforms: [.iOS("12.0")],
  products: [.library(name: "datacub", targets: ["datacub"])],
  dependencies: hasFlutterFramework
    ? [.package(name: "FlutterFramework", path: "../FlutterFramework")] : [],
  targets: [
    .target(
      name: "datacub",
      dependencies: hasFlutterFramework
        ? [.product(name: "FlutterFramework", package: "FlutterFramework")] : [],
      resources: [.process("PrivacyInfo.xcprivacy")]
    )
  ]
)
