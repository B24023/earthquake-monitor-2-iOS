
import UIKit

@MainActor
final class MonitorViewController: UIViewController {

    // MARK: - 基本設定

    private let notifications: MonitorNotifications

    private let updates = AppUpdates()

    private var updateTask: Task<Void, Never>?

    private var active = false

    private var welcomed: Bool {

        get {

            UserDefaults.standard.bool(
                forKey: "notification_intro_seen"
            )
        }

        set {

            UserDefaults.standard.set(
                newValue,
                forKey: "notification_intro_seen"
            )
        }
    }

    // MARK: - 地震観測モニタ

    private lazy var monitor = MonitorWebView(

        feed: QuakeFeed(),

        notifications: notifications

    ) { [weak self] in

        self?.showNotificationSettings()
    }

    // MARK: - 初期化

    init(notifications: MonitorNotifications) {

        self.notifications = notifications

        super.init(
            nibName: nil,
            bundle: nil
        )
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {

        fatalError("Use init(notifications:)")
    }

    // MARK: - 画面初期化

    override func viewDidLoad() {

        super.viewDidLoad()

        view.backgroundColor =
            MonitorWebView.monitorBackground

        monitor.translatesAutoresizingMaskIntoConstraints =
            false

        view.addSubview(monitor)

        let safe = view.safeAreaLayoutGuide

        NSLayoutConstraint.activate([

            monitor.topAnchor.constraint(
                equalTo: safe.topAnchor
            ),

            monitor.leadingAnchor.constraint(
                equalTo: safe.leadingAnchor
            ),

            monitor.trailingAnchor.constraint(
                equalTo: safe.trailingAnchor
            ),

            monitor.bottomAnchor.constraint(
                equalTo: safe.bottomAnchor
            )
        ])
    }

    // MARK: - 津波情報画面

    func showTsunami() {

        monitor.showTsunami()
    }

    // MARK: - フォアグラウンド移行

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

    // MARK: - バックグラウンド移行

    func enteredBackground() {

        active = false

        updateTask?.cancel()

        updateTask = nil

        monitor.suspend()

        notifications.enteredBackground()
    }

    // MARK: - 初回起動画面

    private func showWelcome() {

        let alert = UIAlertController(

            title: "地震観測モニタへようこそ",

            message:
                """
                気象庁が発表した地震情報と観測震度を地図で確認できます。

                通知を許可すると、新しいバージョンの案内を受け取れます。

                アプリを閉じた後も地震速報を受け取る場合は、画面下部の「通知設定」から監視を開始してください。

                本アプリの通知は通信環境や端末の状態によって遅延する場合があります。気象庁や携帯電話事業者による公式の緊急速報を併せてご利用ください。
                """,

            preferredStyle: .alert
        )

        alert.addAction(
            UIAlertAction(
                title: "後で",
                style: .cancel
            ) { [weak self] _ in

                self?.welcomed = true

                self?.startUpdateChecks()
            }
        )

        alert.addAction(
            UIAlertAction(
                title: "通知を許可",
                style: .default
            ) { [weak self] _ in

                guard let self else {

                    return
                }

                self.welcomed = true

                Task {

                    if await self.notifications.requestPermission(),
                       self.notifications.canSendUpdateNotices {

                        self.notifications.setUpdates(true)
                    }

                    self.startUpdateChecks()
                }
            }
        )

        present(alert, animated: true)
    }

    // MARK: - 通知設定画面

    private func showNotificationSettings() {

        guard presentedViewController == nil else {

            return
        }

        let sheet = UIAlertController(

            title: "地震速報の通知",

            message: notifications.warningStatus,

            preferredStyle: .actionSheet
        )

        let deletionPending =
            notifications.isAccountDeletionPending

        let recoveryRequired =
            notifications.requiresRegistrationRecovery

        // =====================================
        // 地震速報のバックグラウンド受信
        // =====================================

        let warningTitle =
            notifications.warningsEnabled

            ? "バックグラウンド受信を停止"

            : "バックグラウンド受信を開始"

        let warningAction = UIAlertAction(

            title: warningTitle,

            style: .default

        ) { [weak self] _ in

            self?.toggleWarnings()
        }

        warningAction.isEnabled =
            !deletionPending && !recoveryRequired

        sheet.addAction(warningAction)

        // =====================================
        // デモ通知
        // =====================================

        sheet.addAction(
            UIAlertAction(
                title: "デモ通知を表示",
                style: .default
            ) { [weak self] _ in

                self?.withNotificationPermission {

                    try await self?.notifications.showDemo()
                }
            }
        )

        // =====================================
        // アプリ更新通知
        // =====================================

        let updateTitle =
            notifications.updatesEnabled

            ? "アップデート通知をオフにする"

            : "アップデート通知を有効にする"

        let updateAction = UIAlertAction(

            title: updateTitle,

            style: .default

        ) { [weak self] _ in

            self?.toggleUpdates()
        }

        updateAction.isEnabled =
            !deletionPending && !recoveryRequired

        sheet.addAction(updateAction)

        // =====================================
        // iOSの通知設定
        // =====================================

        sheet.addAction(
            UIAlertAction(
                title: "iOSの通知設定",
                style: .default
            ) { _ in

                Self.openSystemSettings()
            }
        )

        // =====================================
        // 通知端末登録の復旧
        // =====================================

        if recoveryRequired && !deletionPending {

            sheet.addAction(
                UIAlertAction(

                    title: "通知端末登録を復旧する",

                    style: .default

                ) { [weak self] _ in

                    self?.confirmRegistrationRecovery()
                }
            )
        }

        // =====================================
        // アカウント・通知登録データ削除
        // =====================================

        let deletionTitle =
            deletionPending

            ? "アカウント削除を再試行"

            : "通知登録データ・アカウントを削除"

        sheet.addAction(
            UIAlertAction(

                title: deletionTitle,

                style: .destructive

            ) { [weak self] _ in

                self?.confirmAccountDeletion()
            }
        )

        // =====================================
        // 閉じる
        // =====================================

        sheet.addAction(
            UIAlertAction(
                title: "閉じる",
                style: .cancel
            )
        )

        // =====================================
        // iPad対応
        // =====================================

        if let popover =
            sheet.popoverPresentationController {

            popover.sourceView = view

            popover.sourceRect = CGRect(

                x: view.bounds.midX,

                y: view.safeAreaLayoutGuide
                    .layoutFrame.maxY,

                width: 0,

                height: 0
            )

            popover.permittedArrowDirections = []
        }

        present(sheet, animated: true)
    }

    // MARK: - 通知端末登録の復旧確認

    private func confirmRegistrationRecovery() {

        if let sheet = presentedViewController {

            sheet.dismiss(animated: true) { [weak self] in

                self?.confirmRegistrationRecovery()
            }

            return
        }

        let alert = UIAlertController(

            title: "通知端末登録を復旧しますか？",

            message:
                """
                現在の通知端末登録に問題が発生しています。

                古いFirebase Installationを削除し、新しい端末登録を行います。

                地震速報・津波情報・アップデート通知の設定は維持されます。

                復旧中は通知を受信できない場合があります。
                """,

            preferredStyle: .alert
        )

        alert.addAction(
            UIAlertAction(
                title: "キャンセル",
                style: .cancel
            )
        )

        alert.addAction(
            UIAlertAction(

                title: "復旧する",

                style: .default

            ) { [weak self] _ in

                guard let self else {

                    return
                }

                Task {

                    await self.performRegistrationRecovery()
                }
            }
        )

        present(alert, animated: true)
    }

    // MARK: - 通知端末登録の復旧実行

    private func performRegistrationRecovery() async {

        updateTask?.cancel()

        updateTask = nil

        defer {

            startUpdateChecks()
        }

        print("[Recovery] 復旧操作を開始")

        do {

            try await notifications
                .recoverDeviceRegistration()

            print("[Recovery] 再登録処理を開始しました")

            showMessage(
                """
                通知端末の再登録を開始しました。

                所有権確認が完了するまで、アプリを開いたままにしてください。

                通知設定画面から登録状況を確認できます。
                """
            )

        } catch {

            print(
                "[Recovery] 復旧失敗: \(error.localizedDescription)"
            )

            showMessage(
                """
                通知端末登録の復旧に失敗しました。

                \(error.localizedDescription)

                通信環境を確認して、もう一度お試しください。
                """
            )
        }
    }

    // MARK: - アカウント削除確認

    private func confirmAccountDeletion() {

        if let sheet = presentedViewController {

            sheet.dismiss(animated: true) { [weak self] in

                self?.confirmAccountDeletion()
            }

            return
        }

        let alert = UIAlertController(

            title: "アカウントを削除しますか？",

            message:
                """
                サーバーに保存されている通知登録データと匿名アカウントを削除します。

                Firebaseの通知端末登録情報も削除します。

                地震速報、津波情報、アップデート通知の登録が解除されます。

                削除後も地震情報の閲覧は可能です。

                再度通知を有効にすることで、新しく登録できます。
                """,

            preferredStyle: .alert
        )

        // キャンセル

        alert.addAction(
            UIAlertAction(
                title: "キャンセル",
                style: .cancel
            )
        )

        // 削除実行

        alert.addAction(
            UIAlertAction(

                title: "削除する",

                style: .destructive

            ) { [weak self] _ in

                guard let self else {

                    return
                }

                Task {

                    await self.performAccountDeletion()
                }
            }
        )

        present(alert, animated: true)
    }

    // MARK: - アカウント削除実行

    private func performAccountDeletion() async {

        updateTask?.cancel()

        updateTask = nil

        defer {

            startUpdateChecks()
        }

        do {

            try await notifications.deleteAccount()
            monitor.clearRegisteredRegions()

            showMessage(
                """
                通知登録データと匿名アカウントを削除しました。

                Firebaseの通知端末登録も削除しました。

                地震速報、津波情報、アップデート通知の登録は解除されています。

                引き続き地震情報を閲覧できます。
                """
            )

        } catch {

            print(
                "[Account] 削除失敗: \(error.localizedDescription)"
            )

            showMessage(
                """
                アカウントの削除を完了できませんでした。

                \(error.localizedDescription)

                通信環境を確認し、通知設定から削除を再実行してください。
                """
            )
        }
    }

    // MARK: - 地震速報通知の切り替え

    private func toggleWarnings() {

        guard !notifications.isAccountDeletionPending else {

            showMessage(
                "先にアカウントの削除を完了してください。"
            )

            return
        }

        guard !notifications.requiresRegistrationRecovery else {

            showMessage(
                "先に通知端末登録を復旧してください。"
            )

            return
        }

        if notifications.warningsEnabled {

            notifications.setWarnings(false)

        } else if notifications.isConfigured {

            withNotificationPermission { [weak self] in

                self?.notifications.setWarnings(true)
            }

        } else {

            showMessage(
                "プッシュ通知サーバーが設定されていません。"
            )
        }
    }

    // MARK: - 更新通知の切り替え

    private func toggleUpdates() {

        guard !notifications.isAccountDeletionPending else {

            showMessage(
                "先にアカウントの削除を完了してください。"
            )

            return
        }

        guard !notifications.requiresRegistrationRecovery else {

            showMessage(
                "先に通知端末登録を復旧してください。"
            )

            return
        }

        if notifications.updatesEnabled {

            notifications.setUpdates(false)

        } else if notifications.canSendUpdateNotices {

            withNotificationPermission { [weak self] in

                self?.notifications.setUpdates(true)
            }

        } else {

            showMessage(
                "アップデート通知にはプッシュ通知サーバーの設定が必要です。"
            )
        }
    }

    // MARK: - 通知許可確認

    private func withNotificationPermission(
        _ action: @escaping @MainActor () async throws -> Void
    ) {

        Task {

            guard await notifications.requestPermission() else {

                showMessage(

                    "通知を受け取るにはiOSの設定で通知を許可してください。",

                    offerSettings: true
                )

                return
            }

            do {

                try await action()

            } catch {

                showMessage(
                    "デモ通知を表示できませんでした。"
                )
            }
        }
    }

    // MARK: - メッセージ表示

    private func showMessage(
        _ message: String,
        offerSettings: Bool = false
    ) {

        if let sheet = presentedViewController {

            sheet.dismiss(animated: true) { [weak self] in

                self?.showMessage(

                    message,

                    offerSettings: offerSettings
                )
            }

            return
        }

        let alert = UIAlertController(

            title: "地震速報の通知",

            message: message,

            preferredStyle: .alert
        )

        alert.addAction(
            UIAlertAction(
                title: "閉じる",
                style: .cancel
            )
        )

        if offerSettings {

            alert.addAction(
                UIAlertAction(

                    title: "設定を開く",

                    style: .default

                ) { _ in

                    Self.openSystemSettings()
                }
            )
        }

        present(alert, animated: true)
    }

    // MARK: - iOSの通知設定を開く

    private static func openSystemSettings() {

        guard let url = URL(
            string: UIApplication
                .openNotificationSettingsURLString
        ) else {

            return
        }

        UIApplication.shared.open(url)
    }

    // MARK: - App Store更新確認の開始

    private func startUpdateChecks() {

        guard active,
              welcomed,
              !notifications.isAccountDeletionPending,
              !notifications.requiresRegistrationRecovery else {

            return
        }

        updateTask?.cancel()

        updateTask = Task { [weak self] in

            while !Task.isCancelled {

                guard let delay =
                    await self?.checkForUpdate() else {

                    return
                }

                do {

                    try await Task.sleep(
                        for: .seconds(delay)
                    )

                } catch {

                    return
                }
            }
        }
    }

    // MARK: - App Store最新バージョン確認

    private func checkForUpdate() async -> Int {

        // 地震速報画面や設定画面の表示中は
        // 更新ダイアログを表示しない

        guard active,
              !notifications.isAccountDeletionPending,
              !notifications.requiresRegistrationRecovery,
              !(await monitor.isWarningOpen()),
              presentedViewController == nil else {

            return 15
        }

        print("[Update] App Store更新確認開始")

        // App Storeから最新バージョンを取得

        guard let version = await updates.latestVersion(),
              AppUpdates.needsOffer(version),
              !Task.isCancelled else {

            return 3600
        }

        // 通信中に地震速報が発生していないか
        // 再度確認する

        guard active,
              !notifications.isAccountDeletionPending,
              !notifications.requiresRegistrationRecovery,
              !(await monitor.isWarningOpen()),
              presentedViewController == nil,
              !Task.isCancelled else {

            return 15
        }

        guard let url = AppUpdates.releaseURL(
            for: version
        ) else {

            print("[Update] App Store URL取得失敗")

            return 3600
        }

        // App Storeへの自動遷移は行わず、
        // 利用者に確認する

        showUpdateAlert(
            version: version,
            url: url
        )

        return 3600
    }

    // MARK: - App Storeアップデート確認画面

    private func showUpdateAlert(
        version: String,
        url: URL
    ) {

        guard active,
              !notifications.isAccountDeletionPending,
              !notifications.requiresRegistrationRecovery,
              presentedViewController == nil else {

            return
        }

        print("[Update] 新しいバージョンを検出: \(version)")

        let alert = UIAlertController(

            title: "新しいバージョンがあります",

            message:
                """
                地震観測モニタ v\(version) が公開されました。

                App Storeから最新版にアップデートできます。
                """,

            preferredStyle: .alert
        )

        // =====================================
        // 後で更新する
        // =====================================

        alert.addAction(
            UIAlertAction(

                title: "後で",

                style: .cancel

            ) { _ in

                AppUpdates.remember(version)

                print("[Update] アップデートを見送り")
            }
        )

        // =====================================
        // App Storeを開く
        // =====================================

        alert.addAction(
            UIAlertAction(

                title: "更新する",

                style: .default

            ) { [weak self] _ in

                Task {

                    guard await UIApplication.shared.open(url) else {

                        self?.showMessage(
                            "App Storeを開けませんでした。"
                        )

                        return
                    }

                    AppUpdates.remember(version)

                    print("[Update] App Storeを開きました")
                }
            }
        )

        present(alert, animated: true)
    }
}
