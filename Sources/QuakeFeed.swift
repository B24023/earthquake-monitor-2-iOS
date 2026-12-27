import CoreFoundation
import Foundation

actor QuakeFeed {
    private typealias JSONObject = [String: Any]

    private struct Event {
        let id: String
        let revision: String
        let sortTime: String
        let json: JSONObject
    }

    private enum FeedError: Error {
        case invalidCatalog
        case invalidObservation
        case unexpectedResponse
        case httpStatus(Int)
    }

    private static let baseURL = URL(string: "https://www.jma.go.jp/bosai/quake/data/")!
    private static let intensities: Set<String> = ["1", "2", "3", "4", "5-", "5+", "6-", "6+", "7"]
    private static let reportTitles: Set<String> = [
        "震度速報", "震源・震度情報", "震源・震度に関する情報", "各地の震度に関する情報"
    ]
    private static let hokkaidoAdvisory = "北海道・三陸沖後発地震注意情報"
    private static let nankaiAdvisory = "南海トラフ地震臨時情報"
    private static let nankaiFollowup = "南海トラフ地震関連解説情報"
    private static let nankaiStatuses = ["調査中", "巨大地震注意", "巨大地震警戒", "調査終了"]
    private static let publicReportTypes: Set<String> = ["発表", "訂正", "取消"]
    private static let coordinatePattern = try! NSRegularExpression(
        pattern: #"([+-][0-9]+(?:\.[0-9]+)?)([+-][0-9]+(?:\.[0-9]+)?)([+-][0-9]+)?/"#
    )

    private let session: URLSession
    private var events: [Event] = []
    private var eventsByID: [String: Event] = [:]
    private var detailsByRevision: [String: Data] = [:]
    private var advisories: [[String: String]] = []
    private var checkedAt: String?
    private var catalogRequest: Task<Data, Error>?

    init(session: URLSession? = nil) {
        if let session {
            self.session = session
        } else {
            let configuration = URLSessionConfiguration.ephemeral
            configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
            configuration.timeoutIntervalForRequest = 6
            configuration.timeoutIntervalForResource = 10
            self.session = URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
        }
    }

    func catalog() async throws -> Data {
        if let catalogRequest {
            return try await catalogRequest.value
        }
        let request = Task { try await refreshCatalog() }
        catalogRequest = request
        defer { catalogRequest = nil }
        return try await request.value
    }

    func detail(_ id: String) async throws -> Data? {
        guard let event = eventsByID[id] else { return nil }
        if let cached = detailsByRevision[event.revision] { return cached }

        let data = try await read(event.revision)
        guard let report = try JSONSerialization.jsonObject(with: data) as? JSONObject else {
            throw FeedError.invalidObservation
        }
        var detail = try Self.observations(report, eventID: id)
        detail["event"] = event.json
        let result = try JSONSerialization.data(withJSONObject: detail)
        if eventsByID[id]?.revision == event.revision {
            detailsByRevision[event.revision] = result
        }
        return result
    }

    func advisoryFollowup(_ revision: String) async throws -> Data? {
        guard let entry = advisories.first(where: { $0["followupRevision"] == revision }) else { return nil }
        if let cached = detailsByRevision[revision] { return cached }

        let data = try await read(revision)
        guard let report = try JSONSerialization.jsonObject(with: data) as? JSONObject,
              let control = report["Control"] as? JSONObject, Self.text(control, "Status") == "通常",
              let head = report["Head"] as? JSONObject,
              Self.text(head, "InfoType") != "取消",
              entry["kind"] == "hokkaido"
                ? Self.text(head, "Title") == Self.hokkaidoAdvisory && Self.text(head, "ReportDateTime") == entry["reportedAt"]
                : Self.text(head, "Title").hasPrefix(Self.nankaiFollowup),
              let headline = head["Headline"] as? JSONObject else { throw FeedError.unexpectedResponse }

        let result = try JSONSerialization.data(withJSONObject: ["headline": Self.text(headline, "Text")])
        if advisories.contains(where: { $0["followupRevision"] == revision }) {
            detailsByRevision[revision] = result
        }
        return result
    }

    private func refreshCatalog() async throws -> Data {
        var stale = false
        do {
            let data = try await read("list.json")
            guard let rows = try JSONSerialization.jsonObject(with: data) as? [JSONObject] else {
                throw FeedError.invalidCatalog
            }
            let updated = Self.catalogEntries(rows)
            advisories = Self.advisoryEntries(rows)
            let revisions = Set(updated.map(\.revision) + advisories.compactMap { $0["followupRevision"] })
            events = updated
            eventsByID = Dictionary(uniqueKeysWithValues: updated.map { ($0.id, $0) })
            detailsByRevision = detailsByRevision.filter { revisions.contains($0.key) }
            let clock = ISO8601DateFormatter()
            clock.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            checkedAt = clock.string(from: Date())
        } catch {
            guard checkedAt != nil else { throw error }
            stale = true
        }
        guard let checkedAt else { throw FeedError.invalidCatalog }
        return try JSONSerialization.data(withJSONObject: [
            "events": events.map(\.json),
            "advisories": advisories,
            "checkedAt": checkedAt,
            "stale": stale
        ])
    }

    private func read(_ filename: String) async throws -> Data {
        let url = Self.baseURL.appendingPathComponent(filename)
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        if filename == "list.json" {
            request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        }
        let (data, response) = try await session.data(for: request)
        guard let response = response as? HTTPURLResponse else { throw FeedError.unexpectedResponse }
        guard response.statusCode == 200 else { throw FeedError.httpStatus(response.statusCode) }
        return data
    }

    private static func catalogEntries(_ rows: [JSONObject]) -> [Event] {
        var seen = Set<String>()
        var events: [Event] = []
        for row in rows.sorted(by: { text($0, "rdt") > text($1, "rdt") }) {
            let id = text(row, "eid")
            let title = text(row, "ttl")
            guard matches(id, #"[0-9]{14}"#), reportTitles.contains(title), !seen.contains(id) else {
                continue
            }
            if text(row, "ift") == "取消" {
                seen.insert(id)
                continue
            }

            let revision = text(row, "json")
            let maximum = text(row, "maxi")
            let reportedAt = text(row, "rdt")
            guard matches(revision, #"[0-9]{14}_[0-9]{14}_[A-Za-z0-9]+_[0-9]+\.json"#),
                  intensities.contains(maximum), !reportedAt.isEmpty else { continue }

            let sourceName = text(row, "anm")
            let occurredAt = nonempty(row, "at")
            let coordinates = epicenter(text(row, "cod"))
            let json: JSONObject = [
                "id": id,
                "name": sourceName.isEmpty ? "震源情報の発表待ち" : sourceName,
                "occurredAt": nullable(occurredAt),
                "reportedAt": reportedAt,
                "magnitude": nullable(nonempty(row, "mag")),
                "maximum": maximum,
                "kind": title,
                "revision": revision,
                "epicenter": nullable(coordinates?.point),
                "depth": nullable(coordinates?.depth)
            ]
            seen.insert(id)
            events.append(Event(id: id, revision: revision, sortTime: occurredAt ?? reportedAt, json: json))
        }
        return Array(events.sorted(by: { $0.sortTime > $1.sortTime }).prefix(24))
    }

    private static func advisoryEntries(_ rows: [JSONObject]) -> [[String: String]] {
        let clock = ISO8601DateFormatter()
        let reports = rows.filter { row in
            let title = text(row, "ttl")
            return (title == hokkaidoAdvisory || title.hasPrefix(nankaiAdvisory) || title.hasPrefix(nankaiFollowup))
                && publicReportTypes.contains(text(row, "ift"))
                && clock.date(from: text(row, "rdt")) != nil
        }.sorted { first, second in
            let firstTime = text(first, "rdt")
            let secondTime = text(second, "rdt")
            return firstTime == secondTime ? text(first, "ctt") > text(second, "ctt") : firstTime > secondTime
        }

        var results: [[String: String]] = []
        if let report = reports.first(where: { text($0, "ttl") == hokkaidoAdvisory }) {
            let issued = reports.first {
                text($0, "ttl") == hokkaidoAdvisory && text($0, "ift") == "発表"
                    && text($0, "eid") == text(report, "eid")
            } ?? report
            var advisory = [
                "kind": "hokkaido", "title": hokkaidoAdvisory, "reportedAt": text(report, "rdt"),
                "issuedAt": text(issued, "rdt"), "status": text(report, "ift") == "取消" ? "取消" : "発表あり",
            ]
            let revision = text(report, "json")
            if advisory["status"] != "取消", matches(revision, #"[0-9]{14}_[0-9]{14}_VYSE60_[0-9]+\.json"#) {
                advisory["followupRevision"] = revision
            }
            results.append(advisory)
        }
        if let report = reports.first(where: { text($0, "ttl").hasPrefix(nankaiAdvisory) }) {
            let title = text(report, "ttl")
                .replacingOccurrences(of: "（", with: "(").replacingOccurrences(of: "）", with: ")")
            let keyword = nankaiStatuses.first { title == "\(nankaiAdvisory)(\($0))" }
            let status = text(report, "ift") == "取消" ? "取消" : (keyword ?? "発表あり")
            let reportedAt = text(report, "rdt")
            var advisory = ["kind": "nankai", "title": nankaiAdvisory, "status": status, "reportedAt": reportedAt]
            // VYSE51 is an ad hoc follow-up. The monthly VYSE52 has no bearing on this status.
            if status == "巨大地震警戒" || status == "巨大地震注意",
               let followup = reports.first(where: {
                   text($0, "ttl").hasPrefix(nankaiFollowup) && text($0, "rdt") > reportedAt
                       && matches(text($0, "json"), #"[0-9]{14}_[0-9]{14}_VYSE51_[0-9]+\.json"#)
               }), text(followup, "ift") != "取消" {
                advisory["followupRevision"] = text(followup, "json")
                advisory["followupAt"] = text(followup, "rdt")
            }
            results.append(advisory)
        }
        return results.sorted { ($0["reportedAt"] ?? "") > ($1["reportedAt"] ?? "") }
    }

    private static func epicenter(_ value: String) -> (point: [String: Double], depth: Double?)? {
        let entire = NSRange(value.startIndex..<value.endIndex, in: value)
        guard let match = coordinatePattern.firstMatch(in: value, range: entire), match.range == entire,
              let latRange = Range(match.range(at: 1), in: value), let lat = Double(value[latRange]), lat.isFinite,
              let lonRange = Range(match.range(at: 2), in: value), let lon = Double(value[lonRange]), lon.isFinite else {
            return nil
        }
        let meters = Range(match.range(at: 3), in: value).flatMap { Double(value[$0]) }
        let depth = meters.flatMap { $0.isFinite ? -$0 / 1000 : nil }
        return (["lat": lat, "lon": lon], depth)
    }

    private static func observations(_ report: JSONObject, eventID: String) throws -> JSONObject {
        guard let head = report["Head"] as? JSONObject,
              head["EventID"] as? String == eventID, text(head, "InfoType") != "取消",
              let body = report["Body"] as? JSONObject,
              let intensity = body["Intensity"] as? JSONObject,
              let observation = intensity["Observation"] as? JSONObject else {
            throw FeedError.invalidObservation
        }

        var areas: [JSONObject] = []
        var stations: [JSONObject] = []
        var stationIndices: [String: Int] = [:]
        for prefecture in try objects(observation, "Pref") {
            for area in try objects(prefecture, "Area") {
                guard let name = area["Name"] as? String else { throw FeedError.invalidObservation }
                areas.append(["name": name, "intensity": nullable(nonempty(area, "MaxInt"))])
                for city in try objects(area, "City") {
                    for station in try objects(city, "IntensityStation") {
                        guard let id = station["Code"] as? String, let name = station["Name"] as? String else {
                            throw FeedError.invalidObservation
                        }
                        let point = station["latlon"] as? JSONObject ?? [:]
                        let lat = coordinate(point["lat"], limit: 90)
                        let lon = coordinate(point["lon"], limit: 180)
                        let hasPosition = lat != nil && lon != nil
                        let level = text(station, "Int")
                        let result: JSONObject = [
                            "id": id,
                            "name": name,
                            "intensity": nullable(intensities.contains(level) ? level : nil),
                            "lat": nullable(hasPosition ? lat : nil),
                            "lon": nullable(hasPosition ? lon : nil)
                        ]
                        if let index = stationIndices[id] {
                            stations[index] = result
                        } else {
                            stationIndices[id] = stations.count
                            stations.append(result)
                        }
                    }
                }
            }
        }
        return ["stations": stations, "areas": areas]
    }

    private static func coordinate(_ value: Any?, limit: Double) -> Double? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              abs(number.doubleValue) <= limit else { return nil }
        return number.doubleValue
    }

    private static func objects(_ row: JSONObject, _ key: String) throws -> [JSONObject] {
        guard let value = row[key] else { return [] }
        guard let objects = value as? [JSONObject] else { throw FeedError.invalidObservation }
        return objects
    }

    private static func matches(_ value: String, _ pattern: String) -> Bool {
        value.range(of: pattern, options: .regularExpression) == value.startIndex..<value.endIndex
    }

    private static func text(_ row: JSONObject, _ key: String) -> String {
        row[key] as? String ?? ""
    }

    private static func nonempty(_ row: JSONObject, _ key: String) -> String? {
        let value = text(row, key)
        return value.isEmpty ? nil : value
    }

    private static func nullable<T>(_ value: T?) -> Any {
        if let value { return value }
        return NSNull()
    }
}

final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}
