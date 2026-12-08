// swift-tools-version: 5.9
import PackageDescription

// Every source file is wrapped in `#if DEBUG`. Xcode cannot drop a package per
// configuration, so the guard is what keeps Release builds empty.
let package = Package(
    name: "SimNote",
    platforms: [.iOS(.v17)],
    products: [.library(name: "SimNote", type: .static, targets: ["SimNote"])],
    targets: [
        .target(
            name: "SimNote",
            swiftSettings: [.define("DEBUG", .when(configuration: .debug))]
        )
    ]
)
