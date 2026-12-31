import Foundation
import UIKit

/// タイル用の favicon 取得です。
///
/// 永続キャッシュは通常モードのときだけ使います。シークレット／一時では
/// サイトへ接続も保存もせず、頭文字タイルのままにします
/// （呼び出し側が `allowFetch` で制御します）。
final class FaviconLoader {
    static let shared = FaviconLoader()

    private let memoryCache = NSCache<NSString, NSData>()

    private init() {}

    func image(forHost host: String, allowFetch: Bool) async -> UIImage? {
        guard allowFetch, !host.isEmpty else { return nil }
        if let cached = memoryCache.object(forKey: host as NSString) {
            return UIImage(data: cached as Data)
        }
        if let diskData = try? Data(contentsOf: cacheFileURL(forHost: host)),
           let image = UIImage(data: diskData) {
            memoryCache.setObject(diskData as NSData, forKey: host as NSString)
            return image
        }
        guard let url = URL(string: "https://\(host)/favicon.ico") else { return nil }
        var request = URLRequest(url: url)
        request.timeoutInterval = 8
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let image = UIImage(data: data) else {
            return nil
        }
        memoryCache.setObject(data as NSData, forKey: host as NSString)
        try? FileManager.default.createDirectory(
            at: cacheDirectoryURL(), withIntermediateDirectories: true)
        try? data.write(to: cacheFileURL(forHost: host), options: .atomic)
        return image
    }

    private func cacheDirectoryURL() -> URL {
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        return caches.appendingPathComponent("Favicons", isDirectory: true)
    }

    private func cacheFileURL(forHost host: String) -> URL {
        // FNV-1a ハッシュでファイル名を安定させます。
        var hash: UInt64 = 0xcbf2_9ce4_8422_2325
        for byte in host.utf8 {
            hash ^= UInt64(byte)
            hash = hash &* 0x0000_0100_0000_01b3
        }
        return cacheDirectoryURL().appendingPathComponent(String(hash, radix: 16))
    }
}
