// swift-tools-version:5.7
import PackageDescription

// Tracker ohne UIKit/AVFoundation: läuft in der App und mit `swift test` auf dem Mac.
let package = Package(
    name: "TrakCore",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [
        .library(name: "TrakCore", targets: ["TrakCore"]),
    ],
    targets: [
        .target(name: "TrakCore"),
        .testTarget(
            name: "TrakCoreTests",
            dependencies: ["TrakCore"],
            resources: [.copy("Fixtures")]
        ),
    ]
)
