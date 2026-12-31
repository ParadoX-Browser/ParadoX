import SwiftUI
import WebKit

/// タブ専用の WKWebView を SwiftUI へ載せるための入れ物です。
/// WebView 自体は BrowserStore がタブごとに保持し、タブ切替で作り直しません。
struct WebViewContainer: UIViewRepresentable {
    @ObservedObject var store: BrowserStore
    let tab: BrowserTab

    func makeUIView(context: Context) -> WKWebView {
        store.webView(for: tab)
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {
        // 読み込み指示は BrowserStore 側から直接行うため、ここでは何もしません。
    }
}
