import UIKit

@MainActor
final class MonitorViewController: UIViewController {
    private let notifications: MonitorNotifications
    private let updates = AppUpdates()
    private var updateTask: Task<Void, Never>?
    private var active = false
    private var welcomed: Bool {
        get { UserDefaults.standard.bool(forKey: "notification_intro_seen") }
        set { UserDefaults.standard.set(newValue, forKey: "notification_intro_seen") }
    }
    private lazy var monitor = MonitorWebView(feed: QuakeFeed(), notifications: notifications) { [weak self] in
        self?.showNotificationSettings()
    }

    init(notifications: MonitorNotifications) {
        self.notifications = notifications
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("Use init(notifications:)") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = MonitorWebView.monitorBackground
        monitor.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(monitor)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            monitor.topAnchor.constraint(equalTo: safe.topAnchor),
            monitor.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            monitor.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
            monitor.bottomAnchor.constraint(equalTo: safe.bottomAnchor)
        ])
    }

    func showTsunami() { monitor.showTsunami() }

    func becameActive() {
        active = true
        monitor.resume()
        notifications.becameActive()
        if welcomed {
            startUpdateChecks()
        } else if presentedViewController == nil {
            showWelcome()
        }
    }

    func enteredBackground() {
        active = false
        updateTask?.cancel()
        updateTask = nil
        monitor.suspend()
        notifications.enteredBackground()
    }

    private func showWelcome() {
        let alert = UIAlertController(
            title: "地震観測モニタへようこそ",
            message: "気象庁が発表した地震情報と観測震度を地図で確認できます。\n\n通知を許可すると、新しいバージョンの案内を受け取れます。アプリを閉じた後も地震速報を受け取る場合は、画面下部の「通知設定」から監視を開始してください。",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "後で", style: .cancel) { [weak self] _ in
            self?.welcomed = true
            self?.startUpdateChecks()
        })
        alert.addAction(UIAlertAction(title: "通知を許可", style: .default) { [weak self] _ in
            guard let self else { return }
            self.welcomed = true
            Task {
                if await self.notifications.requestPermission(), self.notifications.canSendUpdateNotices {
                    self.notifications.setUpdates(true)
                }
                self.startUpdateChecks()
            }
        })
        present(alert, animated: true)
    }

    private func showNotificationSettings() {
        guard presentedViewController == nil else { return }
        let sheet = UIAlertController(
            title: "地震速報の通知", message: notifications.warningStatus, preferredStyle: .actionSheet
        )
        let warningTitle = notifications.warningsEnabled ? "バックグラウンド受信を停止" : "バックグラウンド受信を開始"
        sheet.addAction(UIAlertAction(title: warningTitle, style: .default) { [weak self] _ in
            self?.toggleWarnings()
        })
        sheet.addAction(UIAlertAction(title: "デモ通知を表示", style: .default) { [weak self] _ in
            self?.withNotificationPermission {
                try await self?.notifications.showDemo()
            }
        })
        let updateTitle = notifications.updatesEnabled ? "アップデート通知をオフにする" : "アップデート通知を有効にする"
        sheet.addAction(UIAlertAction(title: updateTitle, style: .default) { [weak self] _ in
            self?.toggleUpdates()
        })
        sheet.addAction(UIAlertAction(title: "iOSの通知設定", style: .default) { _ in
            Self.openSystemSettings()
        })
        sheet.addAction(UIAlertAction(title: "閉じる", style: .cancel))
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = view
            popover.sourceRect = CGRect(x: view.bounds.midX, y: view.safeAreaLayoutGuide.layoutFrame.maxY, width: 0, height: 0)
            popover.permittedArrowDirections = []
        }
        present(sheet, animated: true)
    }

    private func toggleWarnings() {
        if notifications.warningsEnabled {
            notifications.setWarnings(false)
        } else if notifications.isConfigured {
            withNotificationPermission { [weak self] in self?.notifications.setWarnings(true) }
        } else {
            showMessage("プッシュ通知サーバーが設定されていません。")
        }
    }

    private func toggleUpdates() {
        if notifications.updatesEnabled {
            notifications.setUpdates(false)
        } else if notifications.canSendUpdateNotices {
            withNotificationPermission { [weak self] in self?.notifications.setUpdates(true) }
        } else {
            showMessage("アップデート通知にはプッシュ通知サーバーの設定が必要です。")
        }
    }

    private func withNotificationPermission(_ action: @escaping @MainActor () async throws -> Void) {
        Task {
            guard await notifications.requestPermission() else {
                showMessage("通知を受け取るにはiOSの設定で通知を許可してください。", offerSettings: true)
                return
            }
            do {
                try await action()
            } catch {
                showMessage("デモ通知を表示できませんでした。")
            }
        }
    }

    private func showMessage(_ message: String, offerSettings: Bool = false) {
        // Let the settings sheet complete its dismissal before presenting another alert.
        if let sheet = presentedViewController {
            sheet.dismiss(animated: true) { [weak self] in
                self?.showMessage(message, offerSettings: offerSettings)
            }
            return
        }
        let alert = UIAlertController(title: "地震速報の通知", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "閉じる", style: .cancel))
        if offerSettings {
            alert.addAction(UIAlertAction(title: "設定を開く", style: .default) { _ in Self.openSystemSettings() })
        }
        present(alert, animated: true)
    }

    private static func openSystemSettings() {
        guard let url = URL(string: UIApplication.openNotificationSettingsURLString) else { return }
        UIApplication.shared.open(url)
    }

    private func startUpdateChecks() {
        guard active, welcomed else { return }
        updateTask?.cancel()
        updateTask = Task { [weak self] in
            while !Task.isCancelled, let self {
                let delay = await self.checkForUpdate()
                try? await Task.sleep(for: .seconds(delay))
            }
        }
    }

    private func checkForUpdate() async -> Int {
        guard !(await monitor.isWarningOpen()), presentedViewController == nil else { return 15 }
        guard let version = await updates.latestVersion(), AppUpdates.needsOffer(version), !Task.isCancelled else {
            return 3_600
        }
        guard !(await monitor.isWarningOpen()), active, presentedViewController == nil, !Task.isCancelled else {
            return 15
        }
        if let url = AppUpdates.releaseURL(for: version) {
            // Opening the update can background the app before it returns.
            AppUpdates.remember(version)
            _ = await UIApplication.shared.open(url)
        }
        return 3_600
    }
}
