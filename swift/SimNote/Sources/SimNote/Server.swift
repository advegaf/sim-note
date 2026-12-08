#if DEBUG && canImport(UIKit)
import Foundation
import Network

// Listener and peer check adapted from gstack's ios-qa StateServer
// (MIT License, Copyright (c) 2026 Garry Tan).

struct Request {
    var method = ""
    var path = ""
    var query: [String: String] = [:]
    var headers: [String: String] = [:]
    var body = Data()

    /// Nil until the buffer holds the whole request.
    init?(_ buf: Data) {
        guard let split = buf.range(of: Data("\r\n\r\n".utf8)),
              let head = String(data: buf[..<split.lowerBound], encoding: .utf8) else { return nil }
        var lines = head.components(separatedBy: "\r\n")
        let first = lines.removeFirst().split(separator: " ")
        guard first.count >= 2 else { return nil }
        method = String(first[0])
        let target = first[1].split(separator: "?", maxSplits: 1)
        path = String(target.first ?? "/")
        if target.count > 1 {
            for pair in target[1].split(separator: "&") {
                let kv = pair.split(separator: "=", maxSplits: 1)
                query[String(kv[0])] = kv.count > 1 ? String(kv[1]) : ""
            }
        }
        for line in lines {
            guard let colon = line.firstIndex(of: ":") else { continue }
            headers[line[..<colon].lowercased()] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
        }
        let length = Int(headers["content-length"] ?? "") ?? 0
        guard buf.count - split.upperBound >= length else { return nil }
        body = buf.subdata(in: split.upperBound..<(split.upperBound + length))
    }
}

struct Response {
    var status = 200
    var type = "application/json"
    var body = Data()

    static func json(_ object: Any, status: Int = 200) -> Response {
        Response(status: status, body: (try? JSONSerialization.data(withJSONObject: object)) ?? Data("{}".utf8))
    }

    static func encoded<T: Encodable>(_ value: T) -> Response {
        Response(body: (try? JSONEncoder().encode(value)) ?? Data("{}".utf8))
    }

    static func png(_ data: Data?) -> Response {
        guard let data else { return .json(["error": "not_found"], status: 404) }
        return Response(type: "image/png", body: data)
    }
}

final class Server: @unchecked Sendable {
    static let shared = Server()

    let token = (0..<16).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
    private let queue = DispatchQueue(label: "simnote.server")
    private var listener: NWListener?

    func start(_ handler: @escaping @MainActor (Request) async -> Response) {
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        // Port 0: several simulators share the Mac's network stack, so a fixed port collides.
        guard let l = try? NWListener(using: params, on: .any) else { return }
        listener = l
        l.stateUpdateHandler = { [weak self] state in
            if case .ready = state, let port = l.port?.rawValue { self?.writeEndpoint(port) }
        }
        l.newConnectionHandler = { [weak self] c in
            guard let self, Self.allowed(c) else { c.cancel(); return }
            c.start(queue: self.queue)
            self.read(c, Data(), handler)
        }
        l.start(queue: queue)
    }

    /// Loopback (simulator, same device) or the CoreDevice tunnel, whose peers
    /// sit in the unique-local range fc00::/7. Everything else is dropped, so
    /// the wildcard bind is not reachable from the local network.
    private static func allowed(_ c: NWConnection) -> Bool {
        guard case .hostPort(let host, _) = c.endpoint else { return false }
        switch host {
        case .ipv4(let a): return a == .loopback
        case .ipv6(let a):
            if a.isLoopback || a.asIPv4 == .loopback { return true }
            return a.rawValue.first.map { ($0 & 0xFE) == 0xFC } ?? false
        default: return false
        }
    }

    private func read(_ c: NWConnection, _ buf: Data, _ handler: @escaping @MainActor (Request) async -> Response) {
        c.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { [weak self] data, _, done, error in
            guard let self else { return }
            var buf = buf
            if let data { buf.append(data) }
            if let request = Request(buf) {
                let authorized = request.path == "/healthz" || request.headers["authorization"] == "Bearer \(self.token)"
                Task { @MainActor in
                    let r = authorized ? await handler(request) : .json(["error": "unauthorized"], status: 401)
                    var out = Data("HTTP/1.1 \(r.status) \(r.status == 200 ? "OK" : "Error")\r\nContent-Type: \(r.type)\r\nContent-Length: \(r.body.count)\r\nConnection: close\r\n\r\n".utf8)
                    out.append(r.body)
                    c.send(content: out, completion: .contentProcessed { _ in c.cancel() })
                }
            } else if done || error != nil || buf.count > 1_000_000 {
                c.cancel()
            } else {
                self.read(c, buf, handler)
            }
        }
    }

    /// The Mac relay reads this file to find the port and token for this launch.
    private func writeEndpoint(_ port: UInt16) {
        let info = Bundle.main.infoDictionary ?? [:]
        let endpoint: [String: Any] = [
            "port": Int(port),
            "token": token,
            "bundleId": Bundle.main.bundleIdentifier ?? "",
            "appVersion": info["CFBundleShortVersionString"] as? String ?? "",
            "build": info["CFBundleVersion"] as? String ?? "",
            "pid": Int(ProcessInfo.processInfo.processIdentifier),
        ]
        let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("sim-note")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try? JSONSerialization.data(withJSONObject: endpoint).write(to: dir.appendingPathComponent("endpoint.json"), options: .atomic)
    }
}
#endif
