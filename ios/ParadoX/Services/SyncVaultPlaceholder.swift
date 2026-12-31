import Foundation

/// 同期とパスワード保管庫の置き場です。実通信・暗号処理はまだ実装しません。
///
/// 設計の前提（2026-12-30 決定、詳細は ANDROID-FOUNDATION.md 末尾）:
/// - 保管庫はファイル移行ではなく同期に含め、暗号化したまま同期します。
///   サーバーが保持するのは暗号文のみで、平文も PIN も送りません。
/// - 保管庫形式は PC 版と互換にし、携帯側は PIN か生体認証で解錠します。
///   生体認証用の鍵ラップは端末内（iOS Keychain）に閉じ、同期しません。
/// - Windows Hello 用の鍵ラップは PC 専用のため同期しません。
///
/// 未決定事項（勝手に確定しないこと）:
/// - 同期パスフレーズと保管庫 PIN の関係
/// - 保管庫の競合解決と削除の伝播
/// - 解錠セッションの長さ
/// - シークレット／一時モードで保管庫を使わない前提を維持するか
struct VaultSyncEnvelope: Codable {
    /// 保管庫本体の暗号文。平文はここへ入れません。
    var ciphertext: Data
    /// PIN 由来鍵で包んだ保管庫鍵。PIN 自体は含みません。
    var pinWrappedKey: Data?
    var updatedAt: Date
}

/// 同期の入口だけを先に切っておくためのプロトコルです。
protocol SyncService {
    var isConfigured: Bool { get }
    func syncNow() async throws
}

/// 未設定状態を表す仮実装です。同期設定 UI が入るまではこれを使います。
struct UnconfiguredSyncService: SyncService {
    var isConfigured: Bool { false }

    func syncNow() async throws {
        throw NSError(
            domain: "ParadoX.Sync", code: 1,
            userInfo: [NSLocalizedDescriptionKey: "同期はまだ設定されていません。"])
    }
}
