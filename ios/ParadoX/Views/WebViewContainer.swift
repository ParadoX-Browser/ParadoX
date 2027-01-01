import SwiftUI
import WebKit

/// タブ専用の WKWebView を SwiftUI へ載せるための入れ物です。
/// WebView 自体は BrowserStore がタブごとに保持し、タブ切替で作り直しません。
/// 復元直後など WebView が空のタブは、表示のタイミングで現在ノードを
/// 読み込みます（ensureLoaded）。
struct WebViewContainer: UIViewRepresentable {
    @ObservedObject var store: BrowserStore
    let tab: BrowserTab

    func makeUIView(context: Context) -> WKWebView {
        let webView = store.webView(for: tab)
        store.ensureLoaded(tab: tab)
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {
        store.ensureLoaded(tab: tab)
    }
}
