import Foundation
import UIKit
import UserNotifications

@MainActor
final class MonitorNotifications {
    static let warningCategory = "earthquake-warning"
    static let stopAction = "stop-warning-monitor"
    static let demoIdentifier = "earthquake-warning-demo"

    private struct Subscription: Codable, Equatable {
        let warnings: Bool
        let updates: Bool
        let appVersion: String?
        let tsunamiRegion: String?
    }

    private let defaults = UserDefaults.standard
    private let baseURL = MonitorNotifications.configuredBaseURL()
    private let appVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    private lazy var session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 10
        configuration.timeoutIntervalForResource = 15
        return URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
    }()

    private var active = false
    private var permission: Bool?
    private var deviceToken: String?
    private var registrationRequested = false
    private var submitting = false
    private var registeredSubscription: Subscription?
    private var retryTask: Task<Void, Never>?
    private var retryDelay = 2
    private var needsSync: Bool {
        get { defaults.bool(forKey: "notification_subscription_changed") }
        set { defaults.set(newValue, forKey: "notification_subscription_changed") }
    }

    var isConfigured: Bool { baseURL != nil }
    var canSendUpdateNotices: Bool { isConfigured }
    var warningsEnabled: Bool { defaults.bool(forKey: "background_warning_notices") }
    var updatesEnabled: Bool { defaults.bool(forKey: "background_update_notices") }
    var tsunamiRegion: String? { defaults.string(forKey: "tsunami_forecast_area") }

    var warningStatus: String {
        guard isConfigured else { return "プッシュ通知サーバーが設定されていません。" }
        guard warningsEnabled else {
            if registeredSubscription?.warnings == true {
                return "サーバーに受信の停止を反映しています。"
            }
            return "バックグラウンド受信は停止しています。"
        }
        guard permission != false else { return "iOSの設定で通知を許可してください。" }
        if registeredSubscription?.warnings == true {
            return "バックグラウンド受信は有効です。"
        }
        return "地震速報の通知サーバーに接続しています。"
    }

    func becameActive() {
        active = true
        Task { [weak self] in
            let settings = await UNUserNotificationCenter.current().notificationSettings()
            guard let self, active else { return }
            updatePermission(Self.isAllowed(settings.authorizationStatus))
        }
    }

    func enteredBackground() {
        active = false
        resetRetry()
    }

    func requestPermission() async -> Bool {
        let center = UNUserNotificationCenter.current()
        var settings = await center.notificationSettings()
        if settings.authorizationStatus == .notDetermined {
            _ = try? await center.requestAuthorization(options: [.alert, .sound])
            settings = await center.notificationSettings()
        }
        let permitted = Self.isAllowed(settings.authorizationStatus)
        updatePermission(permitted)
        return permitted
    }

    func setWarnings(_ enabled: Bool) {
        guard enabled != warningsEnabled else { return }
        needsSync = true
        defaults.set(enabled, forKey: "background_warning_notices")
        resetRetry()
        synchronize()
    }

    func setTsunamiRegion(_ code: String) {
        guard code.isEmpty || (code.utf8.count == 3 && code.utf8.allSatisfy { (48...57).contains($0) }) else { return }
        let region: String? = code.isEmpty ? nil : code
        guard tsunamiRegion != region else { return }
        defaults.set(region, forKey: "tsunami_forecast_area")
        if warningsEnabled {
            needsSync = true
            resetRetry()
            synchronize()
        }
    }

    func setUpdates(_ enabled: Bool) {
        guard enabled != updatesEnabled else { return }
        needsSync = true
        defaults.set(enabled, forKey: "background_update_notices")
        resetRetry()
        synchronize()
    }

    func registered(token: Data) {
        registrationRequested = false
        guard !token.isEmpty else {
            registrationFailed()
            return
        }
        let value = token.map { String(format: "%02x", $0) }.joined()
        if deviceToken != value {
            deviceToken = value
            registeredSubscription = nil
            resetRetry()
        }
        synchronize()
    }

    func registrationFailed() {
        registrationRequested = false
        scheduleRetry()
    }

    func showDemo() async throws {
        let content = UNMutableNotificationContent()
        content.title = "地震速報の通知デモ"
        content.body = "表示テストです。対象地域や発表時刻がここに表示されます。"
        let center = UNUserNotificationCenter.current()
        center.removeDeliveredNotifications(withIdentifiers: [Self.demoIdentifier])
        try await center.add(UNNotificationRequest(identifier: Self.demoIdentifier, content: content, trigger: nil))
    }

    private func updatePermission(_ permitted: Bool) {
        if permission != permitted {
            permission = permitted
            resetRetry()
        }
        synchronize()
    }

    private func synchronize() {
        guard active, !submitting, retryTask == nil, let baseURL, permission != nil else { return }
        guard warningsEnabled || updatesEnabled || needsSync else { return }
        guard let deviceToken else {
            if !registrationRequested {
                registrationRequested = true
                UIApplication.shared.registerForRemoteNotifications()
            }
            return
        }

        let subscription = desiredSubscription
        if registeredSubscription == subscription {
            needsSync = false
            return
        }
        submitting = true
        Task {
            let success = await submit(subscription, token: deviceToken, baseURL: baseURL)
            submitting = false
            if success, self.deviceToken == deviceToken {
                registeredSubscription = subscription
                if desiredSubscription == subscription { needsSync = false }
                resetRetry()
                synchronize()
            } else {
                registeredSubscription = nil
                if self.deviceToken == deviceToken, desiredSubscription == subscription {
                    scheduleRetry()
                } else {
                    synchronize()
                }
            }
        }
    }

    private var desiredSubscription: Subscription {
        let permitted = permission == true
        return Subscription(
            warnings: permitted && warningsEnabled,
            updates: permitted && updatesEnabled && canSendUpdateNotices,
            appVersion: appVersion,
            tsunamiRegion: permitted && warningsEnabled ? tsunamiRegion : nil
        )
    }

    private func submit(_ subscription: Subscription, token: String, baseURL: URL) async -> Bool {
        let url = baseURL.appendingPathComponent("v1").appendingPathComponent("devices").appendingPathComponent(token)
        var request = URLRequest(url: url)
        request.httpMethod = "PUT"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        do {
            request.httpBody = try JSONEncoder().encode(subscription)
            let (_, response) = try await session.data(for: request)
            guard let response = response as? HTTPURLResponse else { return false }
            return (200..<300).contains(response.statusCode)
        } catch {
            return false
        }
    }

    private func scheduleRetry() {
        guard active, retryTask == nil else { return }
        let delay = retryDelay
        retryDelay = min(delay * 2, 60)
        retryTask = Task { [weak self] in
            do {
                try await Task.sleep(for: .seconds(delay))
            } catch {
                return
            }
            guard let self else { return }
            retryTask = nil
            synchronize()
        }
    }

    private func resetRetry() {
        retryTask?.cancel()
        retryTask = nil
        retryDelay = 2
    }

    private static func isAllowed(_ status: UNAuthorizationStatus) -> Bool {
        status == .authorized || status == .provisional || status == .ephemeral
    }

    private static func configuredBaseURL() -> URL? {
        guard let value = Bundle.main.object(forInfoDictionaryKey: "MonitorPushBaseURL") as? String,
              let components = URLComponents(string: value.trimmingCharacters(in: .whitespacesAndNewlines)),
              components.scheme == "https", let host = components.host, !host.isEmpty,
              components.user == nil, components.password == nil,
              components.query == nil, components.fragment == nil else { return nil }
        return components.url
    }
}
