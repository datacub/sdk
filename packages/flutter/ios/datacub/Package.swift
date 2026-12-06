// swift-tools-version: 5.9

import PackageDescription

let package = Package(
  name: "datacub",
  platforms: [.iOS("12.0")],
  products: [.library(name: "datacub", targets: ["datacub"])],
  dependencies: [.package(name: "FlutterFramework", path: "../FlutterFramework")],
  targets: [
    .target(
      name: "datacub",
      dependencies: [.product(name: "FlutterFramework", package: "FlutterFramework")],
      resources: [.process("PrivacyInfo.xcprivacy")]
    )
  ]
)
