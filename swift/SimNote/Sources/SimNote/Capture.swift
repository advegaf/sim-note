#if DEBUG && canImport(UIKit)
import UIKit

// Window ordering and PNG capture adapted from gstack's ios-qa Bridges
// (MIT License, Copyright (c) 2026 Garry Tan).

@MainActor
enum Capture {
    static func scene() -> UIWindowScene? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
    }

    /// The app's visible windows, front-most first, without the sim-note overlay.
    /// Alerts and menus get their own window, so the key window alone misses them.
    static func windows() -> [UIWindow] {
        (scene()?.windows ?? [])
            .filter { !$0.isHidden && $0.alpha > 0.01 && !$0.bounds.isEmpty && !($0 is OverlayWindow) }
            .enumerated()
            .sorted { ($0.element.windowLevel.rawValue, $0.offset) > ($1.element.windowLevel.rawValue, $1.offset) }
            .map(\.element)
    }

    /// Whole screen at device scale, as the user sees it minus the overlay.
    static func screen() -> UIImage? {
        let all = windows()
        guard let bounds = all.last?.bounds else { return nil }
        let format = UIGraphicsImageRendererFormat.preferred()
        format.preferredRange = .standard // 8-bit: a third of the file size of the wide-colour default
        return UIGraphicsImageRenderer(bounds: bounds, format: format).image { _ in
            for window in all.reversed() { window.drawHierarchy(in: window.bounds, afterScreenUpdates: false) }
        }
    }

    /// The element with a little surrounding context.
    static func crop(_ image: UIImage, to frame: CGRect) -> UIImage? {
        let s = image.scale
        let padded = frame.insetBy(dx: -32, dy: -32)
        let pixels = CGRect(x: padded.minX * s, y: padded.minY * s, width: padded.width * s, height: padded.height * s)
        return image.cgImage?.cropping(to: pixels).map { UIImage(cgImage: $0, scale: s, orientation: .up) }
    }

    static func context(_ elements: [Element]) -> Context {
        let info = Bundle.main.infoDictionary ?? [:]
        let traits = windows().last?.traitCollection
        var system = utsname()
        uname(&system)
        let machine = withUnsafeBytes(of: &system.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
        return Context(
            screen: Elements.screenName(elements),
            bundleId: Bundle.main.bundleIdentifier ?? "",
            appVersion: info["CFBundleShortVersionString"] as? String ?? "",
            build: info["CFBundleVersion"] as? String ?? "",
            device: ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? machine,
            os: UIDevice.current.systemVersion,
            appearance: traits?.userInterfaceStyle == .light ? "light" : "dark",
            dynamicType: UIApplication.shared.preferredContentSizeCategory.rawValue
                .replacingOccurrences(of: "UICTContentSizeCategory", with: ""),
            scale: Double(scene()?.screen.scale ?? 1)
        )
    }
}
#endif
