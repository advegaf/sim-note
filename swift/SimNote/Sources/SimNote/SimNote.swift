#if DEBUG && canImport(UIKit)
import UIKit

/// Debug-only comment tool. Call `SimNote.start()` once at launch, inside `#if DEBUG`.
/// Nothing is visible and nothing about the app changes until comment mode is turned on
/// (two-finger long press, `sim-note toggle` on the Mac, or `SIMNOTE_MODE=1` at launch).
@MainActor
public enum SimNote {
    private static var started = false

    public static func start() {
        guard !started else { return }
        started = true
        Server.shared.start { await handle($0) }
        Overlay.shared.installToggle()
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            Task { @MainActor in Automation.restore() }
        }
        if ProcessInfo.processInfo.environment["SIMNOTE_MODE"] == "1" {
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(1))
                Overlay.shared.set(true)
            }
        }
    }

    /// Takes the screenshots and fills in everything about the moment the comment was made.
    @discardableResult
    static func addNote(comment: String, intent: String, severity: String, origin: String,
                        element: Element, elements: [Element], screen: UIImage?) -> Note {
        var element = element
        element.nearbyText = Elements.nearby(element, in: elements)
        let now = isoNow()
        let note = Note(id: UUID().uuidString.lowercased(), createdAt: now, updatedAt: now, origin: origin,
                        status: "pending", intent: intent, severity: severity, comment: comment, thread: [],
                        element: element, context: Capture.context(elements), synced: false)
        NoteStore.add(note, full: screen?.pngData(),
                      crop: screen.flatMap { Capture.crop($0, to: element.frame.rect) }?.pngData())
        Overlay.shared.refresh()
        return note
    }

    private struct NewNote: Decodable {
        var comment: String
        var intent: String?
        var severity: String?
        var element: Element
    }

    private struct NewState: Decodable {
        var status: String?
        var thread: [Message]?
    }

    private struct Notes: Encodable { var notes: [Note] }
    private struct ElementList: Encodable { var width: Double, height: Double, elements: [Element] }

    private static func handle(_ r: Request) async -> Response {
        let parts = r.path.split(separator: "/").map(String.init)
        switch (r.method, parts.first ?? "", parts.count) {
        case ("GET", "healthz", 1):
            return .json(["ok": true])

        case ("GET", "info", 1):
            let elements = await Elements.settled()
            let bounds = Capture.windows().last?.bounds ?? .zero
            guard var info = (try? JSONSerialization.jsonObject(with: JSONEncoder().encode(Capture.context(elements)))) as? [String: Any] else {
                return .json(["error": "no_context"], status: 500)
            }
            info["width"] = Double(bounds.width)
            info["height"] = Double(bounds.height)
            info["mode"] = Overlay.shared.isOn
            return .json(info)

        case ("GET", "elements", 1):
            let elements = await Elements.settled()
            let bounds = Capture.windows().last?.bounds ?? .zero
            return .encoded(ElementList(width: Double(bounds.width), height: Double(bounds.height), elements: elements))

        case ("GET", "screenshot", 1):
            return .png(Capture.screen()?.pngData())

        case ("GET", "notes", 1):
            let unsynced = r.query["unsynced"] == "1"
            return .encoded(Notes(notes: NoteStore.notes.filter { !unsynced || !$0.synced }))

        case ("GET", "notes", 3) where parts[2] == "full.png" || parts[2] == "crop.png":
            return .png(try? Data(contentsOf: NoteStore.png(parts[1], String(parts[2].dropLast(4)))))

        case ("POST", "notes", 1):
            guard let new = try? JSONDecoder().decode(NewNote.self, from: r.body), !new.comment.isEmpty else {
                return .json(["error": "comment and element are required"], status: 400)
            }
            let elements = await Elements.settled()
            return .encoded(addNote(comment: new.comment, intent: new.intent ?? "change",
                                    severity: new.severity ?? "suggestion", origin: "mac",
                                    element: new.element, elements: elements, screen: Capture.screen()))

        case ("POST", "notes", 3) where parts[2] == "state":
            guard let state = try? JSONDecoder().decode(NewState.self, from: r.body) else {
                return .json(["error": "bad_body"], status: 400)
            }
            guard NoteStore.setState(parts[1], status: state.status, thread: state.thread) else {
                return .json(["error": "not_found"], status: 404)
            }
            Overlay.shared.refresh()
            return .json(["ok": true])

        case ("POST", "mode", 1):
            let body = (try? JSONSerialization.jsonObject(with: r.body)) as? [String: Any]
            Overlay.shared.set(body?["on"] as? Bool ?? !Overlay.shared.isOn)
            return .json(["mode": Overlay.shared.isOn])

        default:
            return .json(["error": "not_found"], status: 404)
        }
    }
}
#endif
