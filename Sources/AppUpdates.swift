import Foundation

@MainActor
struct AppUpdates {
    private static let offeredVersionKey = "last_offered_app_store_version"

    private static var storeID: String? {
        let id = Bundle.main.object(forInfoDictionaryKey: "MonitorAppStoreID") as? String
        guard let id, id.utf8.allSatisfy({ (48...57).contains($0) }),
              let number = UInt64(id), number > 0 else { return nil }
        return String(number)
    }

    static var storeURL: URL? {
        guard let storeID else { return nil }
        return URL(string: "https://apps.apple.com/jp/app/id\(storeID)")
    }

    private struct LookupResult: Decodable {
        struct App: Decodable {
            let trackId: UInt64
            let bundleId: String
            let version: String
        }

        let results: [App]
    }

    func latestVersion() async -> String? {
        guard let id = Self.storeID, let numericID = UInt64(id), let bundleID = Bundle.main.bundleIdentifier,
              let url = URL(string: "https://itunes.apple.com/lookup?id=\(id)&country=jp") else { return nil }
        let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
            let results = try JSONDecoder().decode(LookupResult.self, from: data).results
            return results.first { $0.trackId == numericID && $0.bundleId == bundleID }?.version
        } catch {
            return nil
        }
    }

    static func needsOffer(_ version: String) -> Bool {
        let installed = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        guard let installed, let installedParts = versionParts(installed),
              let available = versionParts(version), installedParts.lexicographicallyPrecedes(available) else {
            return false
        }
        guard let previous = UserDefaults.standard.string(forKey: offeredVersionKey),
              let previousParts = versionParts(previous) else { return true }
        return previousParts.lexicographicallyPrecedes(available)
    }

    static func remember(_ version: String) {
        guard needsOffer(version) else { return }
        UserDefaults.standard.set(version, forKey: offeredVersionKey)
    }

    private static func versionParts(_ value: String) -> [UInt]? {
        let parts = value.split(separator: ".", omittingEmptySubsequences: false)
        guard (1...3).contains(parts.count) else { return nil }
        let numbers = parts.compactMap { part in
            part.utf8.allSatisfy { (48...57).contains($0) } ? UInt(part) : nil
        }
        guard numbers.count == parts.count else { return nil }
        return numbers + Array(repeating: 0, count: 3 - numbers.count)
    }
}
