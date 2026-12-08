#if DEBUG && canImport(UIKit)
import UIKit
import Darwin

// Tree walk adapted from gstack's ios-qa Bridges (MIT License, Copyright (c) 2026 Garry Tan).

/// SwiftUI only builds its accessibility tree while accessibility automation is
/// on (measured: 0 elements without it, 91 with it on the same screen). The
/// switch is a private call, so it lives only in Debug builds and is turned on
/// only when comment mode or the Mac asks for elements.
@MainActor
enum Automation {
    private typealias Get = @convention(c) () -> UInt8
    private typealias Set = @convention(c) (UInt8) -> Void
    private static var initial: UInt8?
    private static var isOn = false

    private static func symbol<T>(_ name: String, as type: T.Type) -> T? {
        guard let handle = dlopen("/usr/lib/libAccessibility.dylib", RTLD_NOW),
              let sym = dlsym(handle, name) else { return nil }
        return unsafeBitCast(sym, to: type)
    }

    /// True when this call turned it on, which means the tree is not built yet.
    @discardableResult
    static func enable() -> Bool {
        guard !isOn, let set = symbol("_AXSSetAutomationEnabled", as: Set.self) else { return false }
        if initial == nil { initial = symbol("_AXSAutomationEnabled", as: Get.self)?() ?? 0 }
        isOn = true
        guard initial == 0 else { return false }
        set(1)
        return true
    }

    /// Put the device setting back the way it was found.
    static func restore() {
        guard isOn, initial == 0 else { return }
        symbol("_AXSSetAutomationEnabled", as: Set.self)?(0)
        isOn = false
    }
}

@MainActor
enum Elements {
    /// Elements with a label or identifier, front-most first.
    static func snapshot() -> [Element] {
        var out: [Element] = []
        var seen = Set<ObjectIdentifier>()
        var covers: [CGRect] = []
        for window in Capture.windows() {
            var controller = window.rootViewController
            while let presented = controller?.presentedViewController { controller = presented }
            if let view = controller?.view, view !== window {
                walk(view, window, "", covers, &seen, &out)
                // A presented screen hides what is under it: drop covered elements
                // so a tap cannot pick something the user cannot see.
                if controller !== window.rootViewController { covers.append(view.convert(view.bounds, to: nil)) }
            }
            walk(window, window, "", covers, &seen, &out)
        }
        return out
    }

    /// First snapshot after turning automation on needs a moment while SwiftUI builds the tree.
    static func settled() async -> [Element] {
        guard Automation.enable() else { return snapshot() }
        var last = -1
        for _ in 0..<7 {
            try? await Task.sleep(for: .milliseconds(300))
            let now = snapshot()
            if !now.isEmpty, now.count == last { return now }
            last = now.count
        }
        return snapshot()
    }

    /// Smallest element under the point. Front-most wins because covered ones are already dropped.
    static func hit(_ point: CGPoint, in elements: [Element]) -> Element? {
        elements.filter { $0.frame.rect.contains(point) }
            .min { $0.frame.w * $0.frame.h < $1.frame.w * $1.frame.h }
    }

    /// Labels of the closest other elements, so the agent has words to search for.
    static func nearby(_ element: Element, in elements: [Element]) -> [String] {
        let center = CGPoint(x: element.frame.rect.midX, y: element.frame.rect.midY)
        var seen: Swift.Set<String> = [element.label, ""]
        return elements
            .sorted { distance($0, center) < distance($1, center) }
            .compactMap { seen.insert($0.label).inserted ? $0.label : nil }
            .prefix(4).map { $0 }
    }

    private static func distance(_ e: Element, _ p: CGPoint) -> CGFloat {
        hypot(e.frame.rect.midX - p.x, e.frame.rect.midY - p.y)
    }

    /// Navigation title of the front screen, else its first header, else the selected tab.
    static func screenName(_ elements: [Element]) -> String {
        var controller = Capture.windows().last?.rootViewController
        while let presented = controller?.presentedViewController { controller = presented }
        if let title = title(of: controller), !title.isEmpty { return title }
        return (elements.first { $0.traits.contains("header") }
            ?? elements.first { $0.traits.contains("selected") })?.label ?? ""
    }

    private static func title(of controller: UIViewController?) -> String? {
        guard let controller else { return nil }
        if let nav = controller as? UINavigationController { return title(of: nav.topViewController) }
        if let tab = controller as? UITabBarController { return title(of: tab.selectedViewController) }
        for child in controller.children.reversed() {
            if let t = title(of: child), !t.isEmpty { return t }
        }
        return controller.navigationItem.title ?? controller.title
    }

    private static func children(_ e: NSObject) -> [NSObject] {
        if let a = e.automationElements, !a.isEmpty { return a.compactMap { $0 as? NSObject } }
        if let a = e.accessibilityElements, !a.isEmpty { return a.compactMap { $0 as? NSObject } }
        let n = e.accessibilityElementCount()
        guard n > 0, n < 512 else { return [] }
        return (0..<n).compactMap { e.accessibilityElement(at: $0) as? NSObject }
    }

    private static func walk(_ e: NSObject, _ window: UIWindow, _ parent: String, _ covers: [CGRect],
                             _ seen: inout Set<ObjectIdentifier>, _ out: inout [Element]) {
        guard out.count < 2_000, seen.insert(ObjectIdentifier(e)).inserted else { return }
        let view = e as? UIView
        if let view, view.isHidden || view.alpha < 0.01 { return }
        let frame = view.map { $0.convert($0.bounds, to: nil) }
            ?? window.convert(e.accessibilityFrame, from: nil)
        let label = e.accessibilityLabel ?? ""
        let identifier = (e as? UIAccessibilityIdentification)?.accessibilityIdentifier
            ?? (e.value(forKey: "accessibilityIdentifier") as? String) ?? ""
        let name = identifier.isEmpty ? label : identifier
        let path = name.isEmpty ? parent : (parent.isEmpty ? name : "\(parent) > \(name)")
        // Under 4 points is not something a finger or pointer can mean (hidden debug probes).
        if !name.isEmpty, frame.width >= 4, frame.height >= 4, window.bounds.intersects(frame),
           !covers.contains(where: { $0.contains(frame) }) {
            out.append(Element(identifier: identifier, label: label, value: e.accessibilityValue ?? "",
                               traits: names(e.accessibilityTraits), frame: Frame(frame), path: path))
        }
        for child in children(e) { walk(child, window, path, covers, &seen, &out) }
        for sub in view?.subviews ?? [] { walk(sub, window, path, covers, &seen, &out) }
    }

    private static func names(_ t: UIAccessibilityTraits) -> [String] {
        let known: [(UIAccessibilityTraits, String)] = [
            (.button, "button"), (.link, "link"), (.header, "header"), (.image, "image"),
            (.staticText, "text"), (.selected, "selected"), (.notEnabled, "disabled"),
            (.adjustable, "adjustable"), (.searchField, "searchField"), (.tabBar, "tabBar"),
            (.toggleButton, "toggle"),
        ]
        return known.filter { t.contains($0.0) }.map(\.1)
    }
}
#endif
