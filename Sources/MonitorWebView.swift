import UIKit
import WebKit

@MainActor
final class MonitorWebView: UIView, WKNavigationDelegate {
    static let monitorBackground = UIColor(red: 240.0 / 255, green: 244.0 / 255, blue: 242.0 / 255, alpha: 1)

    private static let externalHosts: Set<String> = [
        "www.jma.go.jp", "www.data.jma.go.jp", "xml.kishou.go.jp", "www.naturalearthdata.com", "www.p2pquake.net"
    ]

    private let webView: WKWebView
    private let onNotificationSettings: () -> Void
    private var suspended = false
    private var needsReload = false
    private var openTsunamiOnLoad = false

    init(feed: QuakeFeed, notifications: MonitorNotifications, onNotificationSettings: @escaping () -> Void) {
        self.onNotificationSettings = onNotificationSettings
        let configuration = WKWebViewConfiguration()
        configuration.defaultWebpagePreferences.preferredContentMode = .mobile
        let handler = MonitorSchemeHandler(feed: feed, notifications: notifications)
        configuration.setURLSchemeHandler(handler, forURLScheme: MonitorSchemeHandler.scheme)
        configuration.userContentController.addScriptMessageHandler(handler, contentWorld: .page, name: "tsunamiRegion")
        configuration.userContentController.addScriptMessageHandler(handler, contentWorld: .page, name: "monitorTabs")
        webView = WKWebView(frame: .zero, configuration: configuration)
        super.init(frame: .zero)

        backgroundColor = Self.monitorBackground
        webView.underPageBackgroundColor = Self.monitorBackground
        webView.scrollView.backgroundColor = Self.monitorBackground
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.navigationDelegate = self
        webView.translatesAutoresizingMaskIntoConstraints = false
        addSubview(webView)
        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: safeAreaLayoutGuide.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: safeAreaLayoutGuide.trailingAnchor),
            webView.topAnchor.constraint(equalTo: safeAreaLayoutGuide.topAnchor),
            webView.bottomAnchor.constraint(equalTo: safeAreaLayoutGuide.bottomAnchor),
        ])
        loadMonitor()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    func resume() {
        suspended = false
        if needsReload {
            loadMonitor()
        } else if !webView.isLoading {
            sendLifecycleEvent()
        }
    }

    func suspend() {
        suspended = true
        if !webView.isLoading { sendLifecycleEvent() }
    }

    func isWarningOpen() async -> Bool {
        guard !webView.isLoading, !needsReload else { return true }
        let result = try? await webView.evaluateJavaScript(
            "document.querySelector('#recent-earthquake[open], #tsunami-alert[open], #tsunami-banner:not([hidden]), #tsunami-page:not([hidden])[data-alert]') !== null"
        )
        return result as? Bool ?? true
    }

    private func loadMonitor() {
        needsReload = false
        webView.load(URLRequest(url: MonitorSchemeHandler.home))
    }

    private func sendLifecycleEvent() {
        let event = suspended ? "quake-monitor-suspend" : "quake-monitor-resume"
        webView.evaluateJavaScript("window.dispatchEvent(new Event('\(event)'));", completionHandler: nil)
    }

    func clearRegisteredRegions() {
        webView.evaluateJavaScript("window.dispatchEvent(new Event('quake-regions-cleared'));", completionHandler: nil)
    }

    func showTsunami() {
        guard webView.url != nil, !webView.isLoading, !needsReload else {
            openTsunamiOnLoad = true
            return
        }
        openTsunamiOnLoad = false
        webView.evaluateJavaScript("window.location.hash = '#tsunami';", completionHandler: nil)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        sendLifecycleEvent()
        if openTsunamiOnLoad { showTsunami() }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        needsReload = true
        if !suspended { loadMonitor() }
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url, navigationAction.targetFrame?.isMainFrame == true else {
            decisionHandler(.cancel)
            return
        }
        if MonitorSchemeHandler.isAppURL(url), url.path == "/" {
            decisionHandler(.allow)
            return
        }
        decisionHandler(.cancel)
        guard navigationAction.navigationType == .linkActivated else { return }
        if MonitorSchemeHandler.isAppURL(url), url.path == "/settings/notifications" {
            onNotificationSettings()
        } else if url.scheme == "https", let host = url.host, Self.externalHosts.contains(host),
                  url.port == nil, url.user == nil, url.password == nil {
            UIApplication.shared.open(url)
        }
    }
}

@MainActor
private final class MonitorSchemeHandler: NSObject, WKURLSchemeHandler, WKScriptMessageHandlerWithReply {
    static let scheme = "earthquake-monitor"
    static let home = URL(string: "earthquake-monitor://monitor/")!

    private static let assets = [
        "/": (file: "index", ext: "html", mime: "text/html"),
        "/assets/monitor.css": (file: "monitor", ext: "css", mime: "text/css"),
        "/assets/weather.css": (file: "weather", ext: "css", mime: "text/css"),
        "/assets/tabs.js": (file: "tabs", ext: "js", mime: "text/javascript"),
        "/assets/hazard-reports.js": (file: "hazard-reports", ext: "js", mime: "text/javascript"),
        "/assets/weather.js": (file: "weather", ext: "js", mime: "text/javascript"),
        "/assets/monitor.js": (file: "monitor", ext: "js", mime: "text/javascript"),
        "/assets/realtime.js": (file: "realtime", ext: "js", mime: "text/javascript"),
        "/assets/earthquake-news.js": (file: "earthquake-news", ext: "js", mime: "text/javascript"),
        "/assets/tsunami-bulletins.js": (file: "tsunami-bulletins", ext: "js", mime: "text/javascript"),
        "/assets/tsunami.js": (file: "tsunami", ext: "js", mime: "text/javascript"),
        "/assets/tsunami-regions.json": (file: "tsunami-regions", ext: "json", mime: "application/json"),
        "/assets/land.json": (file: "land", ext: "json", mime: "application/json"),
    ]

    private let feed: QuakeFeed
    private let notifications: MonitorNotifications
    private var requests: [ObjectIdentifier: Task<Void, Never>] = [:]
    private static let publicFeedSession: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 6
        configuration.timeoutIntervalForResource = 10
        return URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
    }()

    init(feed: QuakeFeed, notifications: MonitorNotifications) {
        self.feed = feed
        self.notifications = notifications
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void
    ) {
        guard message.frameInfo.isMainFrame, let url = message.frameInfo.request.url,
              Self.isAppURL(url), url.path == "/" else {
            replyHandler(nil, "Invalid page")
            return
        }
        switch message.name {
        case "tsunamiRegion":
            guard let codes = message.body as? [String], notifications.setTsunamiRegions(codes) else {
                replyHandler(nil, "Could not save forecast areas")
                return
            }
            replyHandler(notifications.tsunamiRegions, nil)
        case "monitorTabs":
            let defaults = UserDefaults.standard
            let key = "visible_optional_tabs"
            let supported: Set<String> = ["weather", "landslide", "snow", "volcano", "wave"]
            if let tabs = message.body as? [String] {
                guard tabs.count == Set(tabs).count, Set(tabs).isSubset(of: supported) else {
                    replyHandler(nil, "Invalid tabs")
                    return
                }
                defaults.set(tabs, forKey: key)
            }
            replyHandler(defaults.stringArray(forKey: key) ?? ["weather"], nil)
        default:
            replyHandler(nil, "Unknown setting")
        }
    }

    static func isAppURL(_ url: URL) -> Bool {
        url.scheme == scheme && url.host == home.host && url.port == nil && url.user == nil && url.password == nil
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url, Self.isAppURL(url) else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }
        guard urlSchemeTask.request.httpMethod == "GET" else {
            send(urlSchemeTask, status: 403)
            return
        }

        if let asset = Self.assets[url.path] {
            let subdirectory = url.path == "/" ? "Web" : "Web/assets"
            guard let file = Bundle.main.url(forResource: asset.file, withExtension: asset.ext, subdirectory: subdirectory),
                  let data = try? Data(contentsOf: file) else {
                send(urlSchemeTask, status: 500)
                return
            }
            send(urlSchemeTask, status: 200, data: data, mime: asset.mime)
            return
        }

        let catalogPath = "/api/earthquakes"
        switch url.path {
        case catalogPath:
            request(urlSchemeTask, failureStatus: 503) { [feed] in try await feed.catalog() }
        case let path where path.hasPrefix(catalogPath + "/"):
            let id = String(path.dropFirst(catalogPath.count + 1))
            request(urlSchemeTask, failureStatus: 502) { [feed] in try await feed.detail(id) }
        case let path where path.hasPrefix("/api/advisory-followup/"):
            let revision = String(path.dropFirst("/api/advisory-followup/".count))
            request(urlSchemeTask, failureStatus: 502) { [feed] in try await feed.advisoryFollowup(revision) }
        case "/api/hazards/warnings", "/api/hazards/areas", "/api/hazards/volcano":
            let files = [
                "/api/hazards/warnings": "warning/data/r8/map.json",
                "/api/hazards/areas": "common/const/area.json",
                "/api/hazards/volcano": "volcano/data/warning.json",
            ]
            guard url.query == nil, let file = files[url.path],
                  let endpoint = URL(string: "https://www.jma.go.jp/bosai/" + file) else {
                send(urlSchemeTask, status: 400)
                return
            }
            request(urlSchemeTask, failureStatus: 502) {
                var request = URLRequest(url: endpoint, cachePolicy: .reloadIgnoringLocalCacheData)
                request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
                let (data, response) = try await Self.publicFeedSession.data(for: request)
                guard (response as? HTTPURLResponse)?.statusCode == 200, data.count <= 12 * 1024 * 1024 else {
                    throw URLError(.badServerResponse)
                }
                return data
            }
        case "/api/weather":
            guard url.query == nil else {
                send(urlSchemeTask, status: 400)
                return
            }
            let endpoint = URL(string: "https://217.142.233.105/api/weather")!
            request(urlSchemeTask, failureStatus: 502) { try await Self.readPublicFile(endpoint) }
        case "/api/tsunami-region":
            let data = try? JSONEncoder().encode(notifications.tsunamiRegions)
            send(urlSchemeTask, status: data == nil ? 500 : 200, data: data)
        case let path where path.hasPrefix("/api/earthquake-news/"):
            let file = String(path.dropFirst("/api/earthquake-news/".count))
            guard url.query == nil, let endpoint = Self.newsURL(file) else {
                send(urlSchemeTask, status: 400)
                return
            }
            request(urlSchemeTask, failureStatus: 502, mime: "text/plain") { try await Self.readPublicFile(endpoint) }
        case let path where path.hasPrefix("/api/tsunami/"):
            let file = String(path.dropFirst("/api/tsunami/".count))
            guard url.query == nil, Self.isTsunamiFile(file) else {
                send(urlSchemeTask, status: 400)
                return
            }
            let base = URL(string: "https://www.jma.go.jp/bosai/tsunami/data/")!
            request(urlSchemeTask, failureStatus: 502) { try await Self.readPublicFile(base.appendingPathComponent(file)) }
        case "/api/p2p/history":
            guard let query = url.query, ["codes=556&limit=10", "codes=556&limit=30", "codes=551&limit=30"].contains(query) else {
                send(urlSchemeTask, status: 400)
                return
            }
            request(urlSchemeTask, failureStatus: 502) { try await Self.warningHistory(query: query) }
        default:
            send(urlSchemeTask, status: 404)
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        requests.removeValue(forKey: ObjectIdentifier(urlSchemeTask))?.cancel()
    }

    private func request(
        _ schemeTask: WKURLSchemeTask,
        failureStatus: Int,
        mime: String = "application/json",
        operation: @escaping @MainActor () async throws -> Data?
    ) {
        let key = ObjectIdentifier(schemeTask)
        requests[key] = Task { [weak self] in
            let data: Data?
            let status: Int
            do {
                data = try await operation()
                status = data == nil ? 404 : 200
            } catch {
                data = nil
                status = failureStatus
            }
            // WebKit invalidates a scheme task as soon as its stop callback runs.
            guard let self, requests.removeValue(forKey: key) != nil else { return }
            send(schemeTask, status: status, data: data, mime: mime)
        }
    }

    private static func warningHistory(query: String) async throws -> Data {
        let url = URL(string: "https://api.p2pquake.net/v2/history?\(query)")!
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let response = response as? HTTPURLResponse, (200..<300).contains(response.statusCode) else {
            throw URLError(.badServerResponse)
        }
        return data
    }

    private static func isTsunamiFile(_ file: String) -> Bool {
        if file == "list.json" || file == "clearweb.json" { return true }
        let pattern = #"[0-9]{14}_[0-9]{14}_VTSE41_[0-9]+\.json"#
        return file.range(of: pattern, options: .regularExpression) == file.startIndex..<file.endIndex
    }

    private static func newsURL(_ file: String) -> URL? {
        let jma = "https://www.data.jma.go.jp"
        switch file {
        case "latest.xml": return URL(string: jma + "/developer/xml/feed/eqvol.xml")
        case "history.xml": return URL(string: jma + "/developer/xml/feed/eqvol_l.xml")
        case "forecasts.html": return URL(string: jma + "/eew/data/nc/fc_hist/index.html")
        default:
            let pattern = #"[0-9]{14}_[0-9]+_(?:VXSE5[123]|VXSE6[12]|VYSE5[012])_[A-Za-z0-9]+\.xml"#
            guard file.range(of: pattern, options: .regularExpression) == file.startIndex..<file.endIndex else { return nil }
            return URL(string: jma + "/developer/xml/data/" + file)
        }
    }

    private static func readPublicFile(_ url: URL) async throws -> Data? {
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        let (bytes, response) = try await publicFeedSession.bytes(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode
        if status == 404 { return nil }
        let maximum = 2 * 1024 * 1024
        guard status == 200, response.expectedContentLength <= Int64(maximum) else { throw URLError(.badServerResponse) }
        var data = Data()
        for try await byte in bytes {
            guard data.count < maximum else { throw URLError(.dataLengthExceedsMaximum) }
            data.append(byte)
        }
        return data
    }

    private func send(_ task: WKURLSchemeTask, status: Int, data: Data? = nil, mime: String = "application/json") {
        let body = data ?? Data("{}".utf8)
        let headers = ["Content-Type": "\(mime); charset=utf-8", "Cache-Control": "no-store"]
        guard let url = task.request.url,
              let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers) else {
            task.didFailWithError(URLError(.badServerResponse))
            return
        }
        task.didReceive(response)
        task.didReceive(body)
        task.didFinish()
    }
}
