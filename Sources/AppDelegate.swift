import UIKit
import UserNotifications

@main
@MainActor
final class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    let notifications = MonitorNotifications()

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        let stop = UNNotificationAction(
            identifier: MonitorNotifications.stopAction,
            title: "監視を停止",
            options: [.foreground]
        )
        center.setNotificationCategories([
            UNNotificationCategory(
                identifier: MonitorNotifications.warningCategory,
                actions: [stop], intentIdentifiers: [], options: []
            )
        ])
        return true
    }

    func application(
        _ application: UIApplication,
        didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {
        notifications.registered(token: deviceToken)
    }

    func application(
        _ application: UIApplication,
        didFailToRegisterForRemoteNotificationsWithError error: Error
    ) {
        notifications.registrationFailed()
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        let identifier = notification.request.identifier
        let kind = notification.request.content.userInfo["kind"] as? String
        return await MainActor.run {
            if identifier == MonitorNotifications.demoIdentifier { return [.banner, .list] }
            guard kind == "update",
                  let delegate = UIApplication.shared.delegate as? AppDelegate,
                  delegate.notifications.updatesEnabled else { return [] }
            return [.banner, .list, .sound]
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse
    ) async {
        let action = response.actionIdentifier
        let info = response.notification.request.content.userInfo
        let kind = info["kind"] as? String
        let version = info["tag"] as? String
        await MainActor.run {
            if action == MonitorNotifications.stopAction,
               let delegate = UIApplication.shared.delegate as? AppDelegate {
                delegate.notifications.setWarnings(false)
            } else if action == UNNotificationDefaultActionIdentifier, kind == "update",
                      let version, let url = AppUpdates.releaseURL(for: version) {
                AppUpdates.remember(version)
                UIApplication.shared.open(url)
            } else if action == UNNotificationDefaultActionIdentifier, kind == "tsunami" {
                UIApplication.shared.connectedScenes.compactMap { $0.delegate as? SceneDelegate }.first?.showTsunami()
            }
        }
    }
}

@MainActor
final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var controller: MonitorViewController?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene,
              let delegate = UIApplication.shared.delegate as? AppDelegate else { return }
        let controller = MonitorViewController(notifications: delegate.notifications)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = controller
        window.makeKeyAndVisible()
        self.controller = controller
        self.window = window
        if options.notificationResponse?.notification.request.content.userInfo["kind"] as? String == "tsunami" {
            showTsunami()
        }
    }

    func showTsunami() { controller?.showTsunami() }

    func sceneDidBecomeActive(_ scene: UIScene) {
        controller?.becameActive()
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        controller?.enteredBackground()
    }
}
