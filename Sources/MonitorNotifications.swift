
import Foundation
import UIKit
import UserNotifications
import FirebaseAppCheck
import FirebaseAuth
import FirebaseCore
import FirebaseMessaging
import FirebaseInstallations

@MainActor
final class MonitorNotifications {

    // MARK: - 通知識別子

    static let warningCategory = "earthquake-warning"
    static let stopAction = "stop-warning-monitor"
    static let demoIdentifier = "earthquake-warning-demo"

    // MARK: - 端末登録データ

    private struct Subscription: Codable, Equatable {

        let warnings: Bool
        let updates: Bool
        let appVersion: String?
        let tsunamiRegion: String?
        let tsunamiSubregions: [String]?
    }

    // MARK: - 基本設定

    private let defaults = UserDefaults.standard

    private let baseURL =
        MonitorNotifications.configuredBaseURL()

    private let appVersion =
        Bundle.main.object(
            forInfoDictionaryKey: "CFBundleShortVersionString"
        ) as? String

    // MARK: - HTTP通信

    private lazy var session: URLSession = {

        let configuration = URLSessionConfiguration.ephemeral

        configuration.timeoutIntervalForRequest = 10

        configuration.timeoutIntervalForResource = 15

        return URLSession(
            configuration: configuration,
            delegate: NoRedirects(),
            delegateQueue: nil
        )

    }()

    // MARK: - 状態管理

    private var active = false

    private var permission: Bool?

    private var deviceToken: String?

    private var ownershipProof: (
        fid: String,
        proof: String
    )?

    private var registrationRequested = false

    private var submitting = false

    private var deletingAccount = false

    private var ownershipConflict = false

    private var recoveringRegistration = false

    private var registeredSubscription: Subscription?

    private var retryTask: Task<Void, Never>?

    private var retryDelay = 2

    // MARK: - 端末登録復旧状態

    var requiresRegistrationRecovery: Bool {

        ownershipConflict
    }

    // MARK: - アカウント削除状態

    var isAccountDeletionPending: Bool {

        defaults.bool(
            forKey: "account_deletion_pending"
        )
    }

    private var accountDeletionConfirmed: Bool {

        get {

            defaults.bool(
                forKey: "account_deletion_confirmed"
            )
        }

        set {

            defaults.set(
                newValue,
                forKey: "account_deletion_confirmed"
            )
        }
    }

    // MARK: - Firebase Installation削除状態

    private var installationDeletionConfirmed: Bool {

        get {

            defaults.bool(
                forKey: "installation_deletion_confirmed"
            )
        }

        set {

            defaults.set(
                newValue,
                forKey: "installation_deletion_confirmed"
            )
        }
    }

    // MARK: - 同期状態

    private var needsSync: Bool {

        get {

            defaults.bool(
                forKey: "notification_subscription_changed"
            )
        }

        set {

            defaults.set(
                newValue,
                forKey: "notification_subscription_changed"
            )
        }
    }

    // MARK: - 通知設定

    var isConfigured: Bool {

        baseURL != nil && FirebaseApp.app() != nil
    }

    var canSendUpdateNotices: Bool {

        isConfigured
    }

    var warningsEnabled: Bool {

        defaults.bool(
            forKey: "background_warning_notices"
        )
    }

    var updatesEnabled: Bool {

        defaults.bool(
            forKey: "background_update_notices"
        )
    }

    private static let forecastCodes: Set<String> = {
        struct Area: Decodable { let code: String }
        guard let url = Bundle.main.url(forResource: "tsunami-regions", withExtension: "json", subdirectory: "Web/assets"),
              let data = try? Data(contentsOf: url),
              let areas = try? JSONDecoder().decode([Area].self, from: data) else { return [] }
        return Set(areas.map(\.code))
    }()

    var tsunamiRegions: [String] {
        if let codes = defaults.stringArray(forKey: "tsunami_forecast_areas") {
            return codes.filter(Self.forecastCodes.contains)
        }
        if let previous = defaults.string(forKey: "tsunami_forecast_area"), Self.forecastCodes.contains(previous) {
            return [previous]
        }
        return []
    }

    // MARK: - 通知状態の表示

    var warningStatus: String {

        if deletingAccount {

            return "アカウントを削除しています。"
        }

        if isAccountDeletionPending {

            return "アカウント削除が未完了です。通知登録データの削除を再実行してください。"
        }

        if recoveringRegistration {

            return "通知端末登録を復旧しています。"
        }

        if ownershipConflict {

            return "端末登録の復旧が必要です。通知設定から復旧してください。"
        }

        guard isConfigured else {

            return "プッシュ通知サーバーが設定されていません。"
        }

        guard warningsEnabled else {

            if registeredSubscription?.warnings == true {

                return "サーバーに受信の停止を反映しています。"
            }

            return "バックグラウンド受信は停止しています。"
        }

        guard permission != false else {

            return "iOSの設定で通知を許可してください。"
        }

        if registeredSubscription?.warnings == true {

            return "バックグラウンド受信は有効です。"
        }

        return "地震速報の通知サーバーに接続しています。"
    }

    // MARK: - フォアグラウンド移行

    func becameActive() {

        active = true

        Task { [weak self] in

            let settings = await UNUserNotificationCenter
                .current()
                .notificationSettings()

            guard let self, active else {

                return
            }

            updatePermission(
                Self.isAllowed(
                    settings.authorizationStatus
                )
            )
        }
    }

    // MARK: - バックグラウンド移行

    func enteredBackground() {

        active = false

        resetRetry()
    }

    // MARK: - 通知許可

    func requestPermission() async -> Bool {

        let center = UNUserNotificationCenter.current()

        var settings = await center.notificationSettings()

        if settings.authorizationStatus == .notDetermined {

            _ = try? await center.requestAuthorization(
                options: [.alert, .sound]
            )

            settings = await center.notificationSettings()
        }

        let permitted = Self.isAllowed(
            settings.authorizationStatus
        )

        updatePermission(permitted)

        print("[通知] 通知許可: \(permitted)")

        return permitted
    }

    // MARK: - 地震速報通知設定

    func setWarnings(_ enabled: Bool) {

        guard !deletingAccount,
              !isAccountDeletionPending,
              !recoveringRegistration else {

            return
        }

        guard enabled != warningsEnabled else {

            return
        }

        needsSync = true

        defaults.set(
            enabled,
            forKey: "background_warning_notices"
        )

        print("[通知] 地震速報: \(enabled)")

        resetRetry()

        synchronize()
    }

    // MARK: - 津波予報区設定

    func setTsunamiRegions(_ codes: [String]) -> Bool {
        guard !deletingAccount, !isAccountDeletionPending, !recoveringRegistration,
              codes.count <= 3, Set(codes).count == codes.count,
              codes.allSatisfy(Self.forecastCodes.contains) else { return false }
        guard codes != tsunamiRegions else { return true }

        defaults.set(codes, forKey: "tsunami_forecast_areas")
        defaults.removeObject(forKey: "tsunami_forecast_area")
        if warningsEnabled {
            needsSync = true
            resetRetry()
            synchronize()
        }
        return true
    }

    // MARK: - アプリ更新通知設定

    func setUpdates(_ enabled: Bool) {

        guard !deletingAccount,
              !isAccountDeletionPending,
              !recoveringRegistration else {

            return
        }

        guard enabled != updatesEnabled else {

            return
        }

        needsSync = true

        defaults.set(
            enabled,
            forKey: "background_update_notices"
        )

        print("[通知] 更新通知: \(enabled)")

        resetRetry()

        synchronize()
    }

    // MARK: - FCM登録成功

    func registered(fid: String) {

        registrationRequested = false

        guard !deletingAccount,
              !isAccountDeletionPending,
              !recoveringRegistration else {

            return
        }

        guard fid.range(
            of: "^[A-Za-z0-9_-]{22}$",
            options: .regularExpression
        ) != nil else {

            registrationFailed()

            return
        }

        if deviceToken != fid {

            deviceToken = fid

            if ownershipProof?.fid != fid {

                ownershipProof = nil
            }

            registeredSubscription = nil

            ownershipConflict = false

            resetRetry()
        }

        print("[FCM] FID登録完了")

        synchronize()
    }

    // MARK: - FCM登録失敗

    func registrationFailed() {

        registrationRequested = false

        guard !deletingAccount,
              !isAccountDeletionPending,
              !recoveringRegistration else {

            return
        }

        print("[FCM] 登録失敗・再試行")

        scheduleRetry()
    }

    // MARK: - FID所有権確認コード受信

    func receivedOwnershipProof(
        fid: String,
        proof: String
    ) {

        guard !deletingAccount,
              !isAccountDeletionPending,
              !recoveringRegistration else {

            return
        }

        guard fid.range(
            of: "^[A-Za-z0-9_-]{22}$",
            options: .regularExpression
        ) != nil else {

            print("[Ownership] 無効なFID")

            return
        }

        guard proof.range(
            of: "^[a-f0-9]{64}$",
            options: .regularExpression
        ) != nil else {

            print("[Ownership] 無効な認証コード")

            return
        }

        guard deviceToken == nil ||
              deviceToken == fid else {

            print("[Ownership] FID不一致")

            return
        }

        ownershipProof = (
            fid: fid,
            proof: proof
        )

        print("[Ownership] 認証コード受信成功")

        if !submitting {

            resetRetry()

            synchronize()
        }
    }

    // MARK: - デモ通知

    func showDemo() async throws {

        let content = UNMutableNotificationContent()

        content.title = "地震速報の通知デモ"

        content.body =
            "表示テストです。対象地域や発表時刻がここに表示されます。"

        let center = UNUserNotificationCenter.current()

        center.removeDeliveredNotifications(
            withIdentifiers: [Self.demoIdentifier]
        )

        try await center.add(
            UNNotificationRequest(
                identifier: Self.demoIdentifier,
                content: content,
                trigger: nil
            )
        )
    }

    // MARK: - 通知許可状態の更新

    private func updatePermission(_ permitted: Bool) {

        if permission != permitted {

            permission = permitted

            resetRetry()
        }

        synchronize()
    }

    // MARK: - サーバーとの同期

    private func synchronize() {

        // アカウント削除・端末復旧中は同期しない
        guard !deletingAccount,
              !isAccountDeletionPending,
              !ownershipConflict,
              !recoveringRegistration else {

            return
        }

        guard active,
              !submitting,
              retryTask == nil,
              let baseURL,
              FirebaseApp.app() != nil,
              permission != nil
        else {

            return
        }

        guard warningsEnabled ||
                updatesEnabled ||
                needsSync
        else {

            return
        }

        // FIDをまだ取得していない場合
        guard let deviceToken else {

            if !registrationRequested {

                registrationRequested = true

                print("[APNs] デバイス登録要求")

                UIApplication.shared
                    .registerForRemoteNotifications()
            }

            return
        }

        let subscription = desiredSubscription

        // すでに同期済みの場合
        if registeredSubscription == subscription {

            needsSync = false

            return
        }

        submitting = true

        print("[PushServer] 通知設定の同期開始")

        Task {

            let success = await submit(
                subscription,
                token: deviceToken,
                baseURL: baseURL
            )

            submitting = false

            if success,
               self.deviceToken == deviceToken {

                registeredSubscription = subscription

                if ownershipProof?.fid == deviceToken {

                    ownershipProof = nil
                }

                if desiredSubscription == subscription {

                    needsSync = false
                }

                print("[PushServer] 端末登録・同期成功")

                resetRetry()

                synchronize()

            } else {

                registeredSubscription = nil

                print("[PushServer] 同期未完了")

                // 所有権不一致時は自動再試行しない
                guard !ownershipConflict else {

                    print("[Ownership] 端末登録の復旧が必要です")

                    return
                }

                if self.deviceToken == deviceToken,
                   desiredSubscription == subscription {

                    scheduleRetry()

                } else {

                    synchronize()
                }
            }
        }
    }

    // MARK: - 登録する通知設定

    private var desiredSubscription: Subscription {

        let permitted = permission == true

        let regions = permitted && warningsEnabled ? tsunamiRegions : []

        return Subscription(

            warnings:
                permitted && warningsEnabled,

            updates:
                permitted &&
                updatesEnabled &&
                canSendUpdateNotices,

            appVersion:
                appVersion,

            tsunamiRegion: regions.first,
            tsunamiSubregions: regions.count > 1 ? Array(regions.dropFirst()) : nil
        )
    }

    // MARK: - アカウント削除エラー

    private enum AccountDeletionError: LocalizedError {

        case busy
        case notConfigured
        case noAccount
        case missingDeletionKey
        case invalidResponse
        case serverError(Int)

        var errorDescription: String? {

            switch self {

            case .busy:

                return "通知設定の同期または別の処理を実行中です。少し時間をおいて再操作してください。"

            case .notConfigured:

                return "通知サーバーが設定されていません。"

            case .noAccount:

                return "削除対象の匿名アカウントを確認できません。"

            case .missingDeletionKey:

                return "以前の削除確認キーを取得できません。削除状況の確認が必要です。"

            case .invalidResponse:

                return "サーバーから正常な応答を取得できませんでした。"

            case .serverError(let status):

                return "削除を確認できませんでした。HTTP \(status)"
            }
        }
    }

    // MARK: - アカウント削除確認キー

    private func deletionKey() -> String {

        let name = "account_deletion_key"

        // 削除を再試行するときは同じキーを使用する
        if let existing = defaults.string(forKey: name),
           existing.range(
               of: "^[a-f0-9]{64}$",
               options: .regularExpression
           ) != nil {

            return existing
        }

        // 初回の削除要求用のキーを生成
        let key = (
            UUID().uuidString +
            UUID().uuidString
        )
        .replacingOccurrences(of: "-", with: "")
        .lowercased()

        // アプリ再起動後も再利用できるよう保存
        defaults.set(
            key,
            forKey: name
        )

        print("[Account] 削除確認キー生成完了")

        return key
    }

    // MARK: - アカウント・通知登録データ削除

    func deleteAccount() async throws {

        guard !submitting,
              !deletingAccount,
              !recoveringRegistration else {

            throw AccountDeletionError.busy
        }

        guard let baseURL, FirebaseApp.app() != nil else {

            throw AccountDeletionError.notConfigured
        }

        // =====================================
        // 初回削除時の準備
        // =====================================

        if !isAccountDeletionPending {

            guard let user = Auth.auth().currentUser,
                  user.isAnonymous else {

                throw AccountDeletionError.noAccount
            }

            // 以前の削除操作のキーを破棄
            defaults.removeObject(
                forKey: "account_deletion_key"
            )

            accountDeletionConfirmed = false

            installationDeletionConfirmed = false

            // 削除待ち状態になる前にキーを生成する
            _ = deletionKey()

        } else {

            print("[Account] 未完了の削除処理を再開")
        }

        deletingAccount = true

        defer {

            deletingAccount = false
        }

        resetRetry()

        // 削除中の自動再登録を防止
        defaults.set(
            true,
            forKey: "account_deletion_pending"
        )

        print("[Account] アカウント削除開始")

        // =====================================
        // サーバー側のアカウント削除
        // =====================================

        if !accountDeletionConfirmed {

            // 削除待ち状態では保存済みのキーを再利用する
            guard let key = defaults.string(
                forKey: "account_deletion_key"
            ),
            key.range(
                of: "^[a-f0-9]{64}$",
                options: .regularExpression
            ) != nil else {

                throw AccountDeletionError.missingDeletionKey
            }

            // Firebase App Check
            let appCheckToken = try await AppCheck

                .appCheck()

                .token(forcingRefresh: false)

            print("[Account] AppCheckトークン取得成功")

            // =================================
            // Firebase Authentication
            // =================================

            var authToken: String?

            if let user = Auth.auth().currentUser,
               user.isAnonymous {

                do {

                    authToken = try await user.getIDToken(
                        forcingRefresh: false
                    )

                    print("[Account] IDトークン取得成功")

                } catch {

                    // Firebase上で既に削除済みの場合など
                    print(
                        "[Account] 保存済みの削除記録で復旧を試行"
                    )
                }

            } else {

                print(
                    "[Account] 保存済みの削除記録を使用"
                )
            }

            // =================================
            // 削除APIへの通信
            // =================================

            let url = baseURL

                .appendingPathComponent("v1")

                .appendingPathComponent("account")

            var request = URLRequest(url: url)

            request.httpMethod = "DELETE"

            // App Check
            request.setValue(
                appCheckToken.token,
                forHTTPHeaderField: "X-Firebase-AppCheck"
            )

            // 削除確認キー
            request.setValue(
                key,
                forHTTPHeaderField: "X-Deletion-Key"
            )

            // 匿名認証情報が取得できた場合のみ追加
            if let authToken {

                request.setValue(
                    "Bearer \(authToken)",
                    forHTTPHeaderField: "Authorization"
                )
            }

            print("[Account] 削除リクエスト送信")

            let (_, response) = try await session.data(
                for: request
            )

            guard let response =
                response as? HTTPURLResponse else {

                throw AccountDeletionError.invalidResponse
            }

            print(
                "[Account] HTTP Status: \(response.statusCode)"
            )

            guard response.statusCode == 204 else {

                throw AccountDeletionError.serverError(
                    response.statusCode
                )
            }

            // サーバー側の削除完了を記録
            accountDeletionConfirmed = true

            print("[Account] サーバー側データ削除成功")

        } else {

            print("[Account] サーバー側は削除済み")
        }

        // =====================================
        // FCM登録解除・FID削除
        // =====================================

        if !installationDeletionConfirmed {

            // FCMの自動登録を防止
            Messaging.messaging().isAutoInitEnabled = false

            print("[Account] FCM登録解除開始")

            do {

                try await Messaging.messaging().unregister()

                print("[Account] FCM登録解除成功")

            } catch {

                print(
                    "[Account] FCM登録解除: \(error.localizedDescription)"
                )
            }

            // Firebase Installation自体を削除
            print("[Account] FID削除開始")

            try await Installations

                .installations()

                .delete()

            installationDeletionConfirmed = true

            print("[Account] FID削除成功")

        } else {

            print("[Account] Firebase Installationは削除済み")
        }

        // =====================================
        // Firebaseローカル認証状態の解除
        // =====================================

        if Auth.auth().currentUser != nil {

            try Auth.auth().signOut()
        }

        print("[Account] Firebaseサインアウト成功")

        // =====================================
        // ローカル通知設定を初期化
        // =====================================

        defaults.set(
            false,
            forKey: "background_warning_notices"
        )

        defaults.set(
            false,
            forKey: "background_update_notices"
        )

        defaults.removeObject(forKey: "tsunami_forecast_area")
        defaults.removeObject(forKey: "tsunami_forecast_areas")

        defaults.removeObject(
            forKey: "notification_subscription_changed"
        )

        // =====================================
        // 端末登録状態を初期化
        // =====================================

        deviceToken = nil

        ownershipProof = nil

        registeredSubscription = nil

        registrationRequested = false

        ownershipConflict = false

        recoveringRegistration = false

        needsSync = false

        resetRetry()

        // =====================================
        // 端末に残っている通知を削除
        // =====================================

        let center = UNUserNotificationCenter.current()

        center.removeAllDeliveredNotifications()

        center.removeAllPendingNotificationRequests()

        // =====================================
        // 削除完了
        // =====================================

        defaults.set(
            false,
            forKey: "account_deletion_pending"
        )

        installationDeletionConfirmed = false

        accountDeletionConfirmed = false

        // 使用済みの削除確認キーを消去
        defaults.removeObject(
            forKey: "account_deletion_key"
        )

        print("[Account] 削除確認キー消去完了")

        print("[Account] ローカル設定初期化成功")

        print("[Account] アカウント削除完了")
    }

    // MARK: - 通知端末登録の復旧

    func recoverDeviceRegistration() async throws {

        guard isConfigured else {
            throw AccountDeletionError.notConfigured
        }

        guard ownershipConflict,
              !submitting,
              !deletingAccount,
              !isAccountDeletionPending,
              !recoveringRegistration else {

            throw AccountDeletionError.busy
        }

        recoveringRegistration = true

        resetRetry()

        defer {

            recoveringRegistration = false

            synchronize()
        }

        print("[Recovery] 端末登録の復旧開始")

        // FCMの自動登録を停止
        Messaging.messaging().isAutoInitEnabled = false

        // =====================================
        // 古いFCM登録を解除
        // =====================================

        do {

            try await Messaging.messaging().unregister()

            print("[Recovery] 古いFCM登録解除成功")

        } catch {

            print(
                "[Recovery] FCM登録解除: \(error.localizedDescription)"
            )
        }

        // =====================================
        // 古いFirebase Installationを削除
        // =====================================

        try await Installations

            .installations()

            .delete()

        print("[Recovery] 古いInstallationの削除成功")

        // =====================================
        // 端末登録状態を初期化
        // =====================================

        deviceToken = nil

        ownershipProof = nil

        registeredSubscription = nil

        registrationRequested = false

        ownershipConflict = false

        needsSync = true

        resetRetry()

        print("[Recovery] 新しい端末登録を開始")
    }

    // MARK: - Firebase匿名認証

    private func authenticationToken() async throws -> String {

        let user: FirebaseAuth.User

        if let currentUser = Auth.auth().currentUser {

            user = currentUser

            print("[Auth] 既存の匿名アカウントを使用")

        } else {

            print("[Auth] 匿名認証開始")

            let result = try await Auth.auth()

                .signInAnonymously()

            user = result.user

            print("[Auth] 匿名認証成功")
        }

        let token = try await user.getIDToken(
            forcingRefresh: false
        )

        print("[Auth] IDトークン取得成功")

        return token
    }

    // MARK: - 認証付き端末登録

    private func submit(
        _ subscription: Subscription,
        token: String,
        baseURL: URL
    ) async -> Bool {

        let url = baseURL

            .appendingPathComponent("v1")

            .appendingPathComponent("devices")

            .appendingPathComponent(token)

        var request = URLRequest(url: url)

        request.httpMethod = "PUT"

        request.setValue(
            "application/json",
            forHTTPHeaderField: "Content-Type"
        )

        // =====================================
        // Firebase App Check
        // =====================================

        do {

            print("[AppCheck] トークン取得開始")

            let appCheckToken = try await AppCheck

                .appCheck()

                .token(forcingRefresh: false)

            guard !appCheckToken.token.isEmpty else {

                print("[AppCheck] トークンが空です")

                return false
            }

            request.setValue(
                appCheckToken.token,
                forHTTPHeaderField: "X-Firebase-AppCheck"
            )

            print("[AppCheck] トークン取得成功")

        } catch {

            print(
                "[AppCheck] トークン取得失敗: \(error.localizedDescription)"
            )

            return false
        }

        // =====================================
        // Firebase Authentication
        // =====================================

        do {

            let authToken = try await authenticationToken()

            guard !authToken.isEmpty else {

                print("[Auth] IDトークンが空です")

                return false
            }

            request.setValue(
                "Bearer \(authToken)",
                forHTTPHeaderField: "Authorization"
            )

            print("[Auth] 認証ヘッダー設定完了")

        } catch {

            print(
                "[Auth] 認証失敗: \(error.localizedDescription)"
            )

            return false
        }

        // =====================================
        // FID所有権確認
        // =====================================

        if let ownershipProof,
           ownershipProof.fid == token {

            request.setValue(
                ownershipProof.proof,
                forHTTPHeaderField: "X-Device-Proof"
            )

            print("[Ownership] 認証コード送信")
        }

        // =====================================
        // PushServerへの通知設定送信
        // =====================================

        do {

            request.httpBody = try JSONEncoder()
                .encode(subscription)

            print(
                "[PushServer] 接続先: \(baseURL.absoluteString)"
            )

            let (_, response) = try await session.data(
                for: request
            )

            guard let response =
                response as? HTTPURLResponse else {

                print("[PushServer] HTTP応答を取得できません")

                return false
            }

            let status = response.statusCode

            print("[PushServer] HTTP Status: \(status)")

            switch status {

            // =================================
            // 正常終了
            // =================================

            case 200..<300:

                ownershipConflict = false

                print("[PushServer] 登録成功")

                return true

            // =================================
            // 認証エラー
            // =================================

            case 401:

                print("[PushServer] 認証エラー")

                return false

            case 403:

                print("[PushServer] アクセス拒否")

                return false

            // =================================
            // FID所有権不一致
            // =================================

            case 409:

                ownershipConflict = true

                resetRetry()

                print("[Ownership] FIDの所有権が一致しません")

                print("[Recovery] 端末登録の復旧が必要です")

                return false

            // =================================
            // FID所有権確認待ち
            // =================================

            case 428:

                print("[Ownership] 端末の所有権確認待ち")

                return false

            // =================================
            // レート制限
            // =================================

            case 429:

                print("[PushServer] リクエスト回数制限")

                return false

            // =================================
            // サーバーエラー
            // =================================

            case 500..<600:

                print("[PushServer] サーバーエラー")

                return false

            default:

                print("[PushServer] 登録失敗: HTTP \(status)")

                return false
            }

        } catch {

            print(
                "[PushServer] 通信失敗: \(error.localizedDescription)"
            )

            return false
        }
    }

    // MARK: - 再試行

    private func scheduleRetry() {

        guard active,
              !deletingAccount,
              !isAccountDeletionPending,
              !ownershipConflict,
              !recoveringRegistration,
              retryTask == nil else {

            return
        }

        let delay = retryDelay

        retryDelay = min(delay * 2, 60)

        print("[PushServer] \(delay)秒後に再試行")

        retryTask = Task { [weak self] in

            do {

                try await Task.sleep(
                    for: .seconds(delay)
                )

            } catch {

                return
            }

            guard let self else {

                return
            }

            retryTask = nil

            synchronize()
        }
    }

    // MARK: - 再試行状態の初期化

    private func resetRetry() {

        retryTask?.cancel()

        retryTask = nil

        retryDelay = 2
    }

    // MARK: - 通知許可の判定

    private static func isAllowed(
        _ status: UNAuthorizationStatus
    ) -> Bool {

        status == .authorized ||

        status == .provisional ||

        status == .ephemeral
    }

    // MARK: - サーバーURLの取得

    private static func configuredBaseURL() -> URL? {

        guard let value = Bundle.main.object(
            forInfoDictionaryKey: "MonitorPushBaseURL"
        ) as? String,

        let components = URLComponents(
            string: value.trimmingCharacters(
                in: .whitespacesAndNewlines
            )
        ),

        components.scheme == "https",

        let host = components.host,

        !host.isEmpty,

        components.user == nil,

        components.password == nil,

        components.query == nil,

        components.fragment == nil

        else {

            return nil
        }

        return components.url
    }
}
