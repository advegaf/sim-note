#if DEBUG && canImport(UIKit)
import UIKit

/// Notes live in Application Support so comments made with the phone unplugged
/// survive until the Mac relay next reaches the app.
@MainActor
enum NoteStore {
    static let dir: URL = {
        let d = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("sim-note")
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }()

    private static let file = dir.appendingPathComponent("notes.json")

    static var notes: [Note] = {
        guard let data = try? Data(contentsOf: file) else { return [] }
        return (try? JSONDecoder().decode([Note].self, from: data)) ?? []
    }()

    private static func save() {
        guard let data = try? JSONEncoder().encode(notes) else { return }
        try? data.write(to: file, options: .atomic)
    }

    static func png(_ id: String, _ kind: String) -> URL { dir.appendingPathComponent("\(id)-\(kind).png") }

    static func add(_ note: Note, full: Data?, crop: Data?) {
        try? full?.write(to: png(note.id, "full"))
        try? crop?.write(to: png(note.id, "crop"))
        notes.append(note)
        save()
    }

    /// The relay's confirmation. Status and thread come from the Mac, which owns them.
    static func setState(_ id: String, status: String?, thread: [Message]?) -> Bool {
        guard let i = notes.firstIndex(where: { $0.id == id }) else { return false }
        if let status { notes[i].status = status }
        if let thread { notes[i].thread = thread }
        notes[i].synced = true
        notes[i].updatedAt = isoNow()
        save()
        return true
    }
}
#endif
