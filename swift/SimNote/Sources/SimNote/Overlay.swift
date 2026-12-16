#if DEBUG && canImport(UIKit)
import SwiftUI
import UIKit

// Pass-through overlay window adapted from gstack's ios-qa DebugOverlay
// (MIT License, Copyright (c) 2026 Garry Tan).

/// Exists only while comment mode is on, so a Debug build with the tool hidden
/// has no extra window at all. `Capture.windows()` skips this type.
final class OverlayWindow: UIWindow {}

/// Two fingers held still. Runs beside the app's own gestures, because a map or a pinch view
/// would otherwise claim both fingers first. `allowableMovement` follows the middle of the two
/// fingers, which a pinch leaves in place, so each finger is checked on its own.
private final class ToggleGesture: UILongPressGestureRecognizer, UIGestureRecognizerDelegate {
    private var starts: [UITouch: CGPoint] = [:]

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        for touch in touches { starts[touch] = touch.location(in: nil) }
        super.touchesBegan(touches, with: event)
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesMoved(touches, with: event)
        guard state == .possible else { return }
        for touch in touches {
            guard let start = starts[touch] else { continue }
            let now = touch.location(in: nil)
            if hypot(now.x - start.x, now.y - start.y) > allowableMovement { state = .failed }
        }
    }

    override func reset() {
        super.reset()
        starts = [:]
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
}

@MainActor
final class Overlay: NSObject {
    static let shared = Overlay()

    private(set) var isOn = false
    private var window: OverlayWindow?
    private var controller: OverlayController? { window?.rootViewController as? OverlayController }

    /// Two-finger long press on any window turns comment mode on or off.
    /// It never cancels the app's own touches.
    func installToggle() {
        NotificationCenter.default.addObserver(forName: UIWindow.didBecomeVisibleNotification, object: nil, queue: .main) { [weak self] note in
            let window = note.object as? UIWindow
            Task { @MainActor in
                guard let self, let window,
                      !(window.gestureRecognizers ?? []).contains(where: { $0 is ToggleGesture }) else { return }
                let press = ToggleGesture(target: self, action: #selector(self.pressed(_:)))
                press.numberOfTouchesRequired = 2
                press.minimumPressDuration = 0.7
                press.cancelsTouchesInView = false
                press.delegate = press
                window.addGestureRecognizer(press)
            }
        }
    }

    @objc private func pressed(_ press: UILongPressGestureRecognizer) {
        guard press.state == .began else { return }
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        set(!isOn)
    }

    func set(_ on: Bool) {
        guard on != isOn else { return }
        if on {
            guard let scene = Capture.scene() else { return }
            if window == nil {
                let w = OverlayWindow(windowScene: scene)
                // Well above .alert: apps put their own windows a little over it.
                w.windowLevel = .alert + 1000
                w.backgroundColor = .clear
                w.rootViewController = OverlayController()
                window = w
            }
            isOn = true
            window?.isHidden = false
            controller?.begin()
        } else {
            isOn = false
            controller?.end()
            window?.isHidden = true
        }
    }

    func refresh() {
        if isOn { controller?.layoutPins() }
    }
}

@MainActor
final class OverlayController: UIViewController {
    private var elements: [Element] = []
    private var timer: Timer?
    private var pins: [UIButton] = []
    private var composing = false
    private weak var previousKey: UIWindow?
    private let highlight = UIView()
    private let bar = UIView()

    override func viewDidLoad() {
        super.viewDidLoad()
        overrideUserInterfaceStyle = .dark
        view.backgroundColor = .clear

        highlight.isUserInteractionEnabled = false
        highlight.layer.borderColor = UIColor.white.cgColor
        highlight.layer.borderWidth = 2
        highlight.backgroundColor = UIColor.white.withAlphaComponent(0.12)
        highlight.isHidden = true
        view.addSubview(highlight)

        let title = UILabel()
        title.text = "Comment Mode"
        title.font = .systemFont(ofSize: 13, weight: .semibold)
        title.textColor = .white
        var config = UIButton.Configuration.plain()
        config.title = "Done"
        config.baseForegroundColor = .black
        config.background.backgroundColor = .white
        config.background.cornerRadius = 14
        config.contentInsets = .init(top: 5, leading: 12, bottom: 5, trailing: 12)
        config.titleTextAttributesTransformer = .init { var a = $0; a.font = .systemFont(ofSize: 13, weight: .semibold); return a }
        let done = UIButton(configuration: config, primaryAction: UIAction { _ in Overlay.shared.set(false) })
        let stack = UIStackView(arrangedSubviews: [title, done])
        stack.spacing = 12
        stack.alignment = .center
        stack.translatesAutoresizingMaskIntoConstraints = false
        bar.backgroundColor = UIColor(white: 0.08, alpha: 0.96)
        bar.layer.cornerRadius = 22
        bar.layer.borderWidth = 1
        bar.layer.borderColor = UIColor(white: 1, alpha: 0.18).cgColor
        bar.addSubview(stack)
        bar.translatesAutoresizingMaskIntoConstraints = true
        view.addSubview(bar)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: bar.trailingAnchor, constant: -8),
            stack.topAnchor.constraint(equalTo: bar.topAnchor, constant: 8),
            stack.bottomAnchor.constraint(equalTo: bar.bottomAnchor, constant: -8),
        ])
        // The bar always covers something. Drag it out of the way.
        bar.addGestureRecognizer(UIPanGestureRecognizer(target: self, action: #selector(dragBar(_:))))
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        guard bar.frame.isEmpty else { return }
        let size = bar.systemLayoutSizeFitting(UIView.layoutFittingCompressedSize)
        // Bottom left: floating action buttons usually sit bottom right.
        bar.frame = CGRect(x: 16,
                           y: view.bounds.height - view.safeAreaInsets.bottom - size.height - 72,
                           width: size.width, height: size.height)
    }

    @objc private func dragBar(_ pan: UIPanGestureRecognizer) {
        let move = pan.translation(in: view)
        pan.setTranslation(.zero, in: view)
        let inset = view.safeAreaInsets
        bar.center.x = min(max(bar.center.x + move.x, bar.bounds.midX + 8), view.bounds.width - bar.bounds.midX - 8)
        bar.center.y = min(max(bar.center.y + move.y, inset.top + bar.bounds.midY), view.bounds.height - inset.bottom - bar.bounds.midY)
    }

    func begin() {
        Task {
            elements = await Elements.settled()
            layoutPins()
        }
        timer = Timer.scheduledTimer(withTimeInterval: 0.7, repeats: true) { [weak self] _ in
            Task { @MainActor in
                guard let self, !self.composing else { return }
                self.elements = Elements.snapshot()
                self.layoutPins()
            }
        }
    }

    func end() {
        timer?.invalidate()
        timer = nil
        highlight.isHidden = true
        dismiss(animated: false)
    }

    // MARK: Picking an element

    private func point(_ touches: Set<UITouch>) -> CGPoint? {
        guard !composing, let touch = touches.first, touch.view === view else { return nil }
        return touch.location(in: view)
    }

    private func show(_ element: Element?) {
        highlight.isHidden = element == nil
        if let element { highlight.frame = element.frame.rect.insetBy(dx: -2, dy: -2) }
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        if let p = point(touches) { show(Elements.hit(p, in: elements)) }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        if let p = point(touches) { show(Elements.hit(p, in: elements)) }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        if !composing { show(nil) }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let p = point(touches), let element = Elements.hit(p, in: elements) else { show(nil); return }
        show(element)
        compose(element)
    }

    private func compose(_ element: Element) {
        // Taken before the sheet is up, so the picture is the screen being commented on.
        let screen = Capture.screen()
        let snapshot = elements
        let composer = Composer(
            element: element,
            crop: screen.flatMap { Capture.crop($0, to: element.frame.rect) },
            onAdd: { text, intent, severity in
                SimNote.addNote(comment: text, intent: intent, severity: severity, origin: "overlay",
                                element: element, elements: snapshot, screen: screen)
            },
            onClose: { [weak self] in self?.closed() }
        )
        present(sheet(composer), animated: true)
    }

    private func sheet<V: View>(_ content: V) -> UIViewController {
        let host = UIHostingController(rootView: content)
        host.overrideUserInterfaceStyle = .dark
        // Opaque: the system's glass sheet at half height is unreadable over a busy app.
        host.view.backgroundColor = UIColor(white: 0.08, alpha: 1)
        host.sheetPresentationController?.detents = [.medium(), .large()]
        host.sheetPresentationController?.prefersGrabberVisible = true
        // The keyboard follows the key window.
        composing = true
        previousKey = view.window?.windowScene?.keyWindow
        view.window?.makeKey()
        return host
    }

    private func closed() {
        composing = false
        show(nil)
        previousKey?.makeKey()
        layoutPins()
    }

    // MARK: Pins

    /// One pin per open comment whose element is on screen now. Elements are
    /// matched again each pass, so pins follow scrolling and vanish on other screens.
    func layoutPins() {
        pins.forEach { $0.removeFromSuperview() }
        pins = []
        let screen = Elements.screenName(elements)
        let dayAgo = Date().addingTimeInterval(-86_400)
        for (index, note) in NoteStore.notes.enumerated() {
            if note.status == "dismissed" || note.context.screen != screen { continue }
            if note.status == "resolved", (ISO8601DateFormatter().date(from: note.updatedAt) ?? .distantPast) < dayAgo { continue }
            guard let match = elements.first(where: {
                note.element.identifier.isEmpty
                    ? $0.label == note.element.label && $0.path == note.element.path
                    : $0.identifier == note.element.identifier
            }) else { continue }
            let pin = UIButton(type: .custom, primaryAction: UIAction { [weak self] _ in self?.open(note.id) })
            let (fill, ink): (UIColor, UIColor) = switch note.status {
            case "resolved": (.systemGreen, .black)
            case "acknowledged": (UIColor(white: 0.45, alpha: 1), .white)
            default: (.white, .black)
            }
            pin.backgroundColor = fill
            pin.setTitleColor(ink, for: .normal)
            pin.titleLabel?.font = .systemFont(ofSize: 12, weight: .bold)
            pin.setTitle(note.status == "resolved" ? "\u{2713}" : "\(index + 1)", for: .normal)
            pin.accessibilityLabel = "Comment \(index + 1)"
            pin.layer.cornerRadius = 13
            pin.layer.borderWidth = 2
            pin.layer.borderColor = UIColor.black.cgColor
            let r = match.frame.rect
            pin.frame = CGRect(x: min(max(r.maxX - 4, 4), view.bounds.width - 30),
                               y: min(max(r.minY - 13, view.safeAreaInsets.top), view.bounds.height - 30),
                               width: 26, height: 26)
            view.insertSubview(pin, belowSubview: bar)
            pins.append(pin)
        }
    }

    private func open(_ id: String) {
        guard !composing, let note = NoteStore.notes.first(where: { $0.id == id }) else { return }
        present(sheet(ThreadView(note: note, crop: UIImage(contentsOfFile: NoteStore.png(id, "crop").path),
                                 onClose: { [weak self] in self?.closed() })), animated: true)
    }
}

// MARK: Sheets

private struct ElementRow: View {
    let element: Element
    let crop: UIImage?

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            if let crop {
                Image(uiImage: crop).resizable().scaledToFit()
                    .frame(maxWidth: 110, maxHeight: 64)
                    .overlay(Rectangle().stroke(.white.opacity(0.18)))
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(element.label.isEmpty ? element.identifier : element.label)
                    .font(.subheadline.weight(.semibold))
                // The identifier, or the path that leads to an unnamed element.
                let name = element.identifier.isEmpty ? element.path : element.identifier
                if name != element.label {
                    Text(name).font(.caption.monospaced()).foregroundStyle(.secondary)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
    }
}

private struct Composer: View {
    let element: Element
    let crop: UIImage?
    let onAdd: (String, String, String) -> Void
    let onClose: () -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var intent = "change"
    @State private var severity = "suggestion"
    @FocusState private var focused: Bool

    private var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    ElementRow(element: element, crop: crop)
                    TextField("What should change?", text: $text, axis: .vertical)
                        .lineLimit(3...8)
                        .focused($focused)
                        .padding(12)
                        .background(Color.white.opacity(0.08))
                    Picker("Intent", selection: $intent) {
                        Text("Fix").tag("fix")
                        Text("Change").tag("change")
                        Text("Question").tag("question")
                        Text("Approve").tag("approve")
                    }
                    .pickerStyle(.segmented)
                    Picker("Severity", selection: $severity) {
                        Text("Blocking").tag("blocking")
                        Text("Important").tag("important")
                        Text("Suggestion").tag("suggestion")
                    }
                    .pickerStyle(.segmented)
                }
                .padding(16)
            }
            .background(Color(white: 0.08))
            .toolbarBackground(Color(white: 0.08), for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .navigationTitle("New Comment")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add") {
                        onAdd(trimmed, intent, severity)
                        dismiss()
                    }
                    .disabled(trimmed.isEmpty)
                }
            }
        }
        .tint(.white)
        .onAppear { focused = true }
        .onDisappear(perform: onClose)
    }
}

private struct ThreadView: View {
    let note: Note
    let crop: UIImage?
    let onClose: () -> Void

    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    ElementRow(element: note.element, crop: crop)
                    Text(note.comment).font(.body).fixedSize(horizontal: false, vertical: true)
                    Text("\(note.status.capitalized) \u{00B7} \(note.intent.capitalized) \u{00B7} \(note.severity.capitalized)")
                        .font(.caption).foregroundStyle(.secondary)
                    ForEach(Array(note.thread.enumerated()), id: \.offset) { _, message in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(message.role == "agent" ? "Agent" : "You")
                                .font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                            Text(message.content).font(.callout).fixedSize(horizontal: false, vertical: true)
                        }
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.white.opacity(message.role == "agent" ? 0.1 : 0.04))
                    }
                }
                .padding(16)
            }
            .background(Color(white: 0.08))
            .toolbarBackground(Color(white: 0.08), for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .navigationTitle("Comment")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .tint(.white)
        .onDisappear(perform: onClose)
    }
}
#endif
