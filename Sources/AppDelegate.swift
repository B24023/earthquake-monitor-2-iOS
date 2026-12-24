
import UIKit
import UserNotifications
import FirebaseCore
import FirebaseMessaging
import FirebaseAppCheck

// MARK: - App Check Provider

final class MonitorAppCheckProviderFactory:
    NSObject, AppCheckProviderFactory {

    func createProvider(
        with app: FirebaseApp
    ) -> AppCheckProvider? {

        return AppAttestProvider(app: app)
    }
}

// MARK: - AppDelegate

@main
@MainActor
final class AppDelegate: UIResponder,
                         UIApplicationDelegate,
                         UNUserNotificationCenterDelegate,
                         MessagingDelegate {

    let notifications = MonitorNotifications()

    // MARK: - アプリ起動

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions:
            [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {

        if let path = Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist"),
           let options = FirebaseOptions(contentsOfFile: path) {
            AppCheck.setAppCheckProviderFactory(MonitorAppCheckProviderFactory())
            FirebaseApp.configure(options: options)
            Messaging.messaging().delegate = self
        }

        // =====================================
        // 通知センター
        // =====================================

        let center = UNUserNotificationCenter.current()

        center.delegate = self

        // 監視停止ボタン
        let stop = UNNotificationAction(
            identifier: MonitorNotifications.stopAction,
            title: "監視を停止",
            options: [.foreground]
        )

        // 通知カテゴリー
        center.setNotificationCategories([

            UNNotificationCategory(
                identifier: MonitorNotifications.warningCategory,
                actions: [stop],
                intentIdentifiers: [],
                options: []
            )
        ])

        return true
    }

    // MARK: - APNs登録成功

    func application(
        _ application: UIApplication,
        didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {

        guard FirebaseApp.app() != nil else { return }

        print("[APNs] デバイストークン取得成功")

        Messaging.messaging().apnsToken = deviceToken

        Task {

            do {

                print("[FCM] 登録処理を開始")

                try await Messaging.messaging().register()

                print("[FCM] 登録成功")

            } catch {

                print(
                    "[FCM] 登録失敗: \(error.localizedDescription)"
                )

                notifications.registrationFailed()
            }
        }
    }

    // MARK: - APNs登録失敗

    func application(
        _ application: UIApplication,
        didFailToRegisterForRemoteNotificationsWithError error: Error
    ) {

        print(
            "[APNs] 登録失敗: \(error.localizedDescription)"
        )

        notifications.registrationFailed()
    }

    // MARK: - Firebase Installation ID取得

    nonisolated func messaging(
        _ messaging: Messaging,
        didReceiveRegistration installationId: String?
    ) {

        guard let installationId,
              !installationId.isEmpty else {

            print("[FCM] FID取得失敗")

            Task { @MainActor in

                self.notifications.registrationFailed()
            }

            return
        }

        print("[FCM] FID取得成功")

        Task { @MainActor in

            self.notifications.registered(
                fid: installationId
            )
        }
    }

    // MARK: - FCM登録解除

    nonisolated func messaging(
        _ messaging: Messaging,
        didUnregister installationId: String
    ) {

        print("[FCM] 登録解除完了")
    }

    // MARK: - フォアグラウンド通知

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler:
            @escaping (UNNotificationPresentationOptions) -> Void
    ) {

        let identifier =
            notification.request.identifier

        let kind =
            notification.request.content.userInfo["kind"] as? String

        let fid =
            notification.request.content.userInfo["fid"] as? String

        let proof =
            notification.request.content.userInfo["proof"] as? String

        nonisolated(unsafe) let finish = completionHandler

        DispatchQueue.main.async {

            print("[通知] フォアグラウンド通知受信")

            // =====================================
            // FID所有権確認通知
            // =====================================

            if kind == "ownership" {

                print("[Ownership] 確認通知を受信")

                if let fid, let proof {

                    self.notifications.receivedOwnershipProof(
                        fid: fid,
                        proof: proof
                    )

                } else {

                    print("[Ownership] 認証情報が不足")
                }

                // アプリ起動中は利用者に通知を表示しない
                finish([])

                return
            }

            // =====================================
            // デモ通知
            // =====================================

            if identifier == MonitorNotifications.demoIdentifier {

                finish([.banner, .list])

                return
            }

            // =====================================
            // アプリ更新通知
            // =====================================

            if kind == "update",
               self.notifications.updatesEnabled {

                finish([.banner, .list, .sound])

                return
            }

            // =====================================
            // その他の通知
            // =====================================

            // フォアグラウンド中は既存仕様に従って抑制
            finish([])
        }
    }

    // MARK: - 通知タップ時の処理

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler:
            @escaping () -> Void
    ) {

        let action = response.actionIdentifier

        let kind = response.notification.request
            .content.userInfo["kind"] as? String

        let version = response.notification.request
            .content.userInfo["tag"] as? String

        let fid = response.notification.request
            .content.userInfo["fid"] as? String

        let proof = response.notification.request
            .content.userInfo["proof"] as? String

        nonisolated(unsafe) let finish = completionHandler

        DispatchQueue.main.async {

            defer {

                finish()

                print("[通知] タップ処理完了")
            }

            print("[通知] タップ処理開始")

            print("[通知] Action: \(action)")

            print("[通知] Kind: \(kind ?? "none")")

            // =====================================
            // FID所有権確認通知
            // =====================================

            if kind == "ownership" {

                guard action ==
                    UNNotificationDefaultActionIdentifier
                else {

                    return
                }

                print("[Ownership] 確認通知をタップ")

                if let fid, let proof {

                    self.notifications.receivedOwnershipProof(
                        fid: fid,
                        proof: proof
                    )

                } else {

                    print("[Ownership] 認証情報が不足")
                }

                return
            }

            // =====================================
            // 地震速報監視停止
            // =====================================

            if action == MonitorNotifications.stopAction {

                print("[通知] 地震速報の監視を停止")

                self.notifications.setWarnings(false)

                return
            }

            guard action ==
                UNNotificationDefaultActionIdentifier
            else {

                return
            }

            // =====================================
            // アプリ更新通知
            // =====================================

            if kind == "update",
               let version,
               let url = AppUpdates.releaseURL(for: version) {

                print("[通知] アプリ更新情報を表示")

                AppUpdates.remember(version)

                UIApplication.shared.open(url)

                return
            }

            // =====================================
            // 津波通知
            // =====================================

            if kind == "tsunami" {

                print("[通知] 津波情報を表示")

                UIApplication.shared.connectedScenes
                    .compactMap {

                        $0.delegate as? SceneDelegate
                    }
                    .first?
                    .showTsunami()

                return
            }

            // =====================================
            // 地震速報・通常通知
            // =====================================

            print("[通知] 通常のアプリ起動")
        }
    }
}

// MARK: - SceneDelegate

@MainActor
final class SceneDelegate: UIResponder,
                           UIWindowSceneDelegate {

    var window: UIWindow?

    private var controller: MonitorViewController?

    // MARK: - 画面初期化

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options: UIScene.ConnectionOptions
    ) {

        print("[Scene] 画面初期化開始")

        guard let scene = scene as? UIWindowScene,
              let delegate =
                UIApplication.shared.delegate as? AppDelegate
        else {

            print("[Scene] 画面初期化失敗")

            return
        }

        let controller = MonitorViewController(
            notifications: delegate.notifications
        )

        let window = UIWindow(windowScene: scene)

        window.rootViewController = controller

        self.controller = controller

        self.window = window

        window.makeKeyAndVisible()

        print("[Scene] 画面初期化完了")

        // =====================================
        // 通知経由でのアプリ起動
        // =====================================

        if let response = options.notificationResponse {

            let userInfo =
                response.notification.request.content.userInfo

            let kind = userInfo["kind"] as? String

            print("[Scene] 通知経由でアプリ起動")

            print("[Scene] Kind: \(kind ?? "none")")

            // FID所有権確認
            if kind == "ownership",
               response.actionIdentifier ==
                   UNNotificationDefaultActionIdentifier {

                let fid = userInfo["fid"] as? String

                let proof = userInfo["proof"] as? String

                if let fid, let proof {

                    delegate.notifications.receivedOwnershipProof(
                        fid: fid,
                        proof: proof
                    )

                    print("[Ownership] 起動時の確認通知を処理")
                }
            }

            // 津波情報画面
            if kind == "tsunami" {

                showTsunami()
            }
        }
    }

    // MARK: - 津波情報の表示

    func showTsunami() {

        print("[Scene] 津波情報画面を表示")

        controller?.showTsunami()
    }

    // MARK: - フォアグラウンド移行

    func sceneDidBecomeActive(_ scene: UIScene) {

        print("[Scene] フォアグラウンド移行")

        controller?.becameActive()
    }

    // MARK: - バックグラウンド移行

    func sceneDidEnterBackground(_ scene: UIScene) {

        print("[Scene] バックグラウンド移行")

        controller?.enteredBackground()
    }
}
