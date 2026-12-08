#if DEBUG && canImport(UIKit)
import UIKit

struct Frame: Codable, Equatable {
    var x: Double, y: Double, w: Double, h: Double

    init(_ r: CGRect) {
        x = Double(r.minX.rounded()); y = Double(r.minY.rounded())
        w = Double(r.width.rounded()); h = Double(r.height.rounded())
    }

    var rect: CGRect { CGRect(x: x, y: y, width: w, height: h) }
}

struct Element: Codable {
    var identifier: String
    var label: String
    var value: String
    var traits: [String]
    var frame: Frame
    var path: String
    var nearbyText: [String]?
    var sourceHint: String?
}

struct Message: Codable {
    var role: String
    var content: String
    var ts: String
}

struct Context: Codable {
    var screen: String
    var bundleId: String
    var appVersion: String
    var build: String
    var device: String
    var os: String
    var appearance: String
    var dynamicType: String
    var scale: Double
}

struct Note: Codable {
    var id: String
    var createdAt: String
    var updatedAt: String
    var origin: String
    var status: String
    var intent: String
    var severity: String
    var comment: String
    var thread: [Message]
    var element: Element
    var context: Context
    /// False until the Mac relay confirms it has the note.
    var synced: Bool
}

func isoNow() -> String { ISO8601DateFormatter().string(from: Date()) }
#endif
