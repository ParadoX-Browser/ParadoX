import Foundation
import UIKit
import WebKit

/// タブごとの WKWebView の遷移通知を受けて、世界線への記録へつなぎます。
///
/// 記録の入口は複数あります（BrowserStore.recordNavigationIfNeeded で集約）:
/// - didCommit: 読み込みが終わらないページでも記録されます。
/// - didFinish: 最終 URL とタイトルを確定します。
/// - URL の KVO: SPA の pushState やハッシュ変更など、読み込みを伴わない
///   遷移を拾います。読み込み中の URL 変化（リダイレクト連鎖）は
///   ここでは拾わず、didCommit / didFinish の到達先だけを記録します。
/// - 読み込み失敗: 行き先 URL をタブに残します。
final class WebViewDelegate: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    private weak var store: BrowserStore?
    private let tabID: UUID
    private var observations: [NSKeyValueObservation] = []

    init(store: BrowserStore, tabID: UUID) {
        self.store = store
        self.tabID = tabID
    }

    deinit {
        observations.forEach { $0.invalidate() }
    }

    /// SPA の pushState 等を拾うため URL とタイトルを監視します。
    func observe(_ webView: WKWebView) {
        let urlObservation = webView.observe(\.url, options: [.new]) {
            [weak self, weak webView] _, change in
            guard let self, let webView,
                  let url = change.newValue ?? nil else { return }
            // 読み込み中の URL 変化はリダイレクト途中なので記録しません。
            guard !webView.isLoading else { return }
            let urlString = url.absoluteString
            let title = webView.title ?? ""
            Task { @MainActor [weak store = self.store, tabID = self.tabID] in
                store?.recordNavigationIfNeeded(
                    tabID: tabID, urlString: urlString, title: title)
            }
        }
        let titleObservation = webView.observe(\.title, options: [.new]) {
            [weak self] _, change in
            guard let self, let title = change.newValue ?? nil,
                  !title.isEmpty else { return }
            Task { @MainActor [weak store = self.store, tabID = self.tabID] in
                store?.handleTitleChanged(tabID: tabID, title: title)
            }
        }
        observations = [urlObservation, titleObservation]
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        Task { @MainActor [weak store, tabID = self.tabID] in
            store?.handleNavigationStarted(tabID: tabID)
        }
    }

    func webView(_ webView: WKWebView,
                 didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) {
        Task { @MainActor [weak store, tabID = self.tabID] in
            store?.handleServerRedirect(tabID: tabID)
        }
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard let urlString = webView.url?.absoluteString else { return }
        let title = webView.title ?? ""
        Task { @MainActor [weak store, tabID = self.tabID] in
            store?.recordNavigationIfNeeded(
                tabID: tabID, urlString: urlString, title: title)
        }
    }

    /// ログイン送信を検知して保存提案につなぎます（通常モードのみ）。
    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        guard message.name == "paradoxPasswordSave",
              let body = message.body as? [String: Any],
              let origin = body["origin"] as? String,
              let username = body["username"] as? String,
              let password = body["password"] as? String,
              !password.isEmpty else { return }
        Task { @MainActor [weak store, tabID = self.tabID] in
            guard let store,
                  let tab = store.tabs.first(where: { $0.id == tabID }),
                  tab.mode == .normal,
                  store.vaultStore.isUnlocked,
                  store.vaultStore.matching(origin: origin)
                      .allSatisfy({ $0.username != username
                          || $0.password != password })
            else { return }
            store.pendingCredential = (origin, username, password)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        // Google のパスキー画面では、WKWebView の制限で失敗する前に
        // 代替手段への案内を出します。本文は判定だけに使い、保存しません。
        if webView.url?.host?.lowercased() == "accounts.google.com" {
            let pageURL = webView.url
            let guidanceTabID = tabID
            // SPA の描画が遅れる場合に備え、少し待ってもう一度見ます。
            for delay in [0.0, 0.8] {
                DispatchQueue.main.asyncAfter(
                    deadline: .now() + delay) { [weak store, weak webView] in
                    guard let webView, webView.url == pageURL else { return }
                    webView.evaluateJavaScript(
                        "document.body ? document.body.innerText.slice(0, 4000) : ''"
                    ) { result, _ in
                        let text = result as? String ?? ""
                        Task { @MainActor [weak store] in
                            store?.updatePasskeyGuidance(
                                tabID: guidanceTabID, url: pageURL,
                                pageText: text)
                        }
                    }
                }
            }
        } else {
            Task { @MainActor [weak store, tabID] in
                store?.updatePasskeyGuidance(
                    tabID: tabID, url: webView.url, pageText: "")
            }
        }
        webView.evaluateJavaScript("""
        (()=>{if(window.__paradoxPwHook)return;window.__paradoxPwHook=1;
        document.addEventListener('submit',e=>{try{
        const p=e.target.querySelector('input[type=password]');
        if(!p||!p.value)return;
        const u=e.target.querySelector('input[type=email],input[name*=user i],input[name*=mail i],input[autocomplete=username]');
        window.webkit.messageHandlers.paradoxPasswordSave.postMessage(
        {origin:location.origin,username:u?u.value:'',password:p.value});
        }catch(_){}},true);})()
        """)
        // 拡張機能の content script（document_end）を注入します。
        if let url = webView.url {
            Task { @MainActor [weak store] in
                guard let store else { return }
                for injection in store.extensionStore
                    .contentScriptInjections(for: url, documentStart: false) {
                    webView.evaluateJavaScript(injection.javaScript)
                }
                for css in store.extensionStore
                    .contentStyles(for: url, documentStart: false) {
                    webView.evaluateJavaScript(
                        "(()=>{const s=document.createElement('style');"
                        + "s.textContent="
                        + ExtensionStore.jsStringLiteral(css) + ";"
                        + "(document.head||document.documentElement)"
                        + ".appendChild(s);})()")
                }
            }
        }
        guard let urlString = webView.url?.absoluteString else { return }
        let title = webView.title ?? ""
        Task { @MainActor [weak store, tabID = self.tabID] in
            store?.handleNavigationFinished(tabID: tabID, urlString: urlString, title: title)
            // タブ一覧カード用に、描画が落ち着いてから画面を撮ります。
            store?.captureSnapshot(tabID: tabID, after: 0.4)
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        reportFailure(webView: webView, error: error)
    }

    func webView(_ webView: WKWebView,
                 didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) {
        reportFailure(webView: webView, error: error)
    }

    private func reportFailure(webView: WKWebView, error: Error) {
        let nsError = error as NSError
        // 失敗した行き先は userInfo の URL を優先します（webView.url は
        // 前のページのままのことがあります）。
        let urlString = (nsError.userInfo[NSURLErrorFailingURLStringErrorKey] as? String)
            ?? webView.url?.absoluteString
        let code = nsError.code
        Task { @MainActor [weak store, tabID = self.tabID] in
            store?.handleNavigationFailed(
                tabID: tabID, urlString: urlString, errorCode: code)
        }
    }

    func webView(_ webView: WKWebView,
                 decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        let scheme = url.scheme?.lowercased() ?? ""
        if ["http", "https", "about", "data", "blob"].contains(scheme) {
            if navigationAction.targetFrame == nil {
                // target="_blank" などは同じセクションの新しいタブで開きます。
                let urlString = url.absoluteString
                Task { @MainActor [weak store, tabID = self.tabID] in
                    guard let store, let tab = store.tabs.first(where: { $0.id == tabID }) else { return }
                    store.newTab(mode: tab.mode, sectionID: tab.sectionID, urlString: urlString)
                }
                decisionHandler(.cancel)
            } else {
                if navigationAction.targetFrame?.isMainFrame == true {
                    if [.linkActivated, .formSubmitted, .formResubmitted]
                        .contains(navigationAction.navigationType) {
                        Task { @MainActor [weak store, tabID = self.tabID] in
                            store?.handleUserInitiatedNavigation(tabID: tabID)
                        }
                    } else if navigationAction.navigationType == .other {
                        // meta refresh / JS による遷移は、直前の記録の
                        // 連鎖内ならリダイレクトとして扱います。
                        Task { @MainActor [weak store, tabID = self.tabID] in
                            store?.handleClientRedirectCandidate(tabID: tabID)
                        }
                    }
                }
                decisionHandler(.allow)
            }
            return
        }
        // tel: / mailto: などは外部アプリへ渡します。
        UIApplication.shared.open(url)
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView,
                 decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        Task { @MainActor [weak store] in
            guard let store else {
                decisionHandler(.allow)
                return
            }
            decisionHandler(
                store.downloadManager.navigationResponsePolicy(
                    for: navigationResponse))
        }
    }

    func webView(_ webView: WKWebView,
                 navigationAction: WKNavigationAction,
                 didBecome download: WKDownload) {
        Task { @MainActor [weak store, tabID = self.tabID] in
            guard let store,
                  let tab = store.tabs.first(where: { $0.id == tabID })
            else { return }
            store.downloadManager.adopt(download, mode: tab.mode)
        }
    }

    func webView(_ webView: WKWebView,
                 navigationResponse: WKNavigationResponse,
                 didBecome download: WKDownload) {
        Task { @MainActor [weak store, tabID = self.tabID] in
            guard let store,
                  let tab = store.tabs.first(where: { $0.id == tabID })
            else { return }
            store.downloadManager.adopt(download, mode: tab.mode)
        }
    }

    // MARK: - サイトからの許可要求（カメラ／マイク／動き）

    /// getUserMedia の許可要求です。これに応答しないとサイトは
    /// カメラ／マイクを使えません。許可した記録はセクションごとに
    /// 覚え、シークレット／一時モードでは保存しません。
    func webView(_ webView: WKWebView,
                 requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo,
                 type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let kind: String
        let label: String
        switch type {
        case .camera:
            kind = "camera"; label = "カメラ"
        case .microphone:
            kind = "microphone"; label = "マイク"
        case .cameraAndMicrophone:
            kind = "cameraAndMicrophone"; label = "カメラとマイク"
        @unknown default:
            kind = "media"; label = "カメラとマイク"
        }
        askPermission(origin: origin, kind: kind, label: label) { granted in
            decisionHandler(granted ? .grant : .deny)
        }
    }

    /// 端末の向き・動き（deviceorientation 等）の許可要求です。
    func webView(_ webView: WKWebView,
                 requestDeviceOrientationAndMotionPermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        askPermission(origin: origin, kind: "motion",
                      label: "端末の向きと動き") { granted in
            decisionHandler(granted ? .grant : .deny)
        }
    }

    private func askPermission(origin: WKSecurityOrigin, kind: String,
                               label: String,
                               completion: @escaping (Bool) -> Void) {
        let originString = "\(origin.protocol)://\(origin.host)"
            + (origin.port == 0 ? "" : ":\(origin.port)")
        Task { @MainActor [weak store, tabID = self.tabID] in
            guard let store,
                  let tab = store.tabs.first(where: { $0.id == tabID })
            else {
                completion(false)
                return
            }
            if store.hasMediaPermission(sectionID: tab.sectionID,
                                        origin: originString, kind: kind) {
                completion(true)
                return
            }
            let alert = UIAlertController(
                title: "\(label)の使用を許可しますか？",
                message: "\(origin.host) が\(label)を使おうとしています。",
                preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "許可しない",
                                          style: .cancel) { _ in
                completion(false)
            })
            alert.addAction(UIAlertAction(title: "許可する",
                                          style: .default) { _ in
                Task { @MainActor in
                    store.rememberMediaPermission(
                        sectionID: tab.sectionID, origin: originString,
                        kind: kind, mode: tab.mode)
                }
                completion(true)
            })
            Self.present(alert)
        }
    }

    // MARK: - JavaScript のダイアログ

    /// alert() / confirm() / prompt() に応答します。
    /// 未実装だと何も表示されず、サイト側が止まってしまいます。
    func webView(_ webView: WKWebView,
                 runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(
            title: frame.request.url?.host, message: message,
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in
            completionHandler()
        })
        Self.present(alert) { completionHandler() }
    }

    func webView(_ webView: WKWebView,
                 runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(
            title: frame.request.url?.host, message: message,
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "キャンセル",
                                      style: .cancel) { _ in
            completionHandler(false)
        })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in
            completionHandler(true)
        })
        Self.present(alert) { completionHandler(false) }
    }

    func webView(_ webView: WKWebView,
                 runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (String?) -> Void) {
        let alert = UIAlertController(
            title: frame.request.url?.host, message: prompt,
            preferredStyle: .alert)
        alert.addTextField { $0.text = defaultText }
        alert.addAction(UIAlertAction(title: "キャンセル",
                                      style: .cancel) { _ in
            completionHandler(nil)
        })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in
            completionHandler(alert.textFields?.first?.text ?? "")
        })
        Self.present(alert) { completionHandler(nil) }
    }

    /// 最前面の画面へアラートを出します。出せない場合は
    /// onFailure を呼んで、サイト側を止めたままにしません。
    @MainActor
    private static func present(_ alert: UIAlertController,
                                onFailure: (() -> Void)? = nil) {
        let scenes = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
        let window = scenes.flatMap { $0.windows }
            .first { $0.isKeyWindow }
            ?? scenes.first?.windows.first
        guard var top = window?.rootViewController else {
            onFailure?()
            return
        }
        while let presented = top.presentedViewController {
            top = presented
        }
        // 別のアラートが出ている間は重ねず、少し待って出し直します。
        if top is UIAlertController {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                present(alert, onFailure: onFailure)
            }
            return
        }
        top.present(alert, animated: true)
    }

    func webView(_ webView: WKWebView,
                 createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let urlString = navigationAction.request.url?.absoluteString {
            Task { @MainActor [weak store, tabID = self.tabID] in
                guard let store, let tab = store.tabs.first(where: { $0.id == tabID }) else { return }
                store.newTab(mode: tab.mode, sectionID: tab.sectionID, urlString: urlString)
            }
        }
        return nil
    }
}
