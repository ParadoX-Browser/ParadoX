import Foundation
import WebKit

/// セクションごとの `WKWebsiteDataStore` を払い出す場所です。
///
/// - 通常／一時: iOS 17 以降の `WKWebsiteDataStore(forIdentifier:)` で、
///   セクションの Cookie 共有枠（`cookieGroupID`）ごとに永続ストアを分けます。
///   同じ枠のセクション同士だけ Cookie・ログイン状態を共有します。
/// - シークレット: `WKWebsiteDataStore.nonPersistent()` を枠ごとに持ち、
///   アプリ終了で消える保存領域にします。
/// - 一時モードのストアは、最後のタブが期限切れで消えた時点や
///   セクション削除時に `removeStore(for:)` で明示的に消去します。
@MainActor
final class DataStoreProvider {
    private var cache: [String: WKWebsiteDataStore] = [:]

    func dataStore(for section: BrowserSection) -> WKWebsiteDataStore {
        let key = "\(section.mode.rawValue)-\(section.cookieGroupID.uuidString)"
        if let cached = cache[key] { return cached }
        let store: WKWebsiteDataStore
        switch section.mode {
        case .secret:
            store = .nonPersistent()
        case .normal, .temporary:
            store = WKWebsiteDataStore(forIdentifier: section.cookieGroupID)
        }
        cache[key] = store
        return store
    }

    /// 保存領域を消去します。利用中の WebView を閉じてから呼んでください。
    func removeStore(for section: BrowserSection) async {
        let key = "\(section.mode.rawValue)-\(section.cookieGroupID.uuidString)"
        cache.removeValue(forKey: key)
        guard section.mode != .secret else { return }
        await withCheckedContinuation { continuation in
            WKWebsiteDataStore.remove(forIdentifier: section.cookieGroupID) { _ in
                continuation.resume()
            }
        }
    }
}
