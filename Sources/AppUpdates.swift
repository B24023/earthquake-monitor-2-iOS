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

    private static var storeURL: URL? {
        guard let storeID else { return nil }
        return URL(string: "https://apps.apple.com/jp/app/id\(storeID)")
    }

    static func releaseURL(for version: String) -> URL? {
        guard versionParts(version) != nil else { return nil }
        return storeURL ?? URL(string: "https://github.com/B24023/earthquake-monitor-2-iOS/releases/tag/v\(version)")
    }

    private struct LookupResult: Decodable {
        struct App: Decodable {
            let trackId: UInt64
            let bundleId: String
            let version: String
        }

        let results: [App]
    }

    private struct Release: Decodable {
        struct Asset: Decodable { let name: String }
        let tag_name: String
        let draft: Bool
        let prerelease: Bool
        let assets: [Asset]
    }

    func latestVersion() async -> String? {
        if Self.storeID == nil {
            let url = URL(string: "https://api.github.com/repos/B24023/earthquake-monitor-2-iOS/releases/latest")!
            let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
            guard let (data, response) = try? await URLSession.shared.data(for: request),
                  (response as? HTTPURLResponse)?.statusCode == 200,
                  let release = try? JSONDecoder().decode(Release.self, from: data),
                  !release.draft, !release.prerelease, release.tag_name.hasPrefix("v") else { return nil }
            let version = String(release.tag_name.dropFirst())
            return release.assets.contains { $0.name == "EarthquakeMonitor-\(version)-unsigned.ipa" } && Self.versionParts(version) != nil
                ? version : nil
        }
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
