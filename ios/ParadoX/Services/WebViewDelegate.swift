import Foundation
import UIKit
import WebKit

/// タブごとの WKWebView の遷移通知を受けて、世界線への記録へつなぎます。
///
/// 制限: SPA の pushState など、読み込み完了を伴わない URL 変更は
/// この縦切りでは記録しません。今後の課題として README に残しています。
final class WebViewDelegate: NSObject, WKNavigationDelegate, WKUIDelegate {
    private weak var store: BrowserStore?
    private let tabID: UUID

    init(store: BrowserStore, tabID: UUID) {
        self.store = store
        self.tabID = tabID
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        Task { @MainActor [weak store, tabID = self.tabID] in
            store?.handleNavigationStarted(tabID: tabID)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let urlString = webView.url?.absoluteString else { return }
        let title = webView.title ?? ""
        Task { @MainActor [weak store, tabID = self.tabID] in
            store?.handleNavigationFinished(tabID: tabID, urlString: urlString, title: title)
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        Task { @MainActor [weak store, tabID = self.tabID] in
            store?.handleNavigationFailed(tabID: tabID)
        }
    }

    func webView(_ webView: WKWebView,
                 didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) {
        Task { @MainActor [weak store, tabID = self.tabID] in
            store?.handleNavigationFailed(tabID: tabID)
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
                decisionHandler(.allow)
            }
            return
        }
        // tel: / mailto: などは外部アプリへ渡します。
        UIApplication.shared.open(url)
        decisionHandler(.cancel)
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
