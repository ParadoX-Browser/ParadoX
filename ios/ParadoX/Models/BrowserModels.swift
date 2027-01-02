import Foundation

/// ブラウザのモード。並び順は PC 版に合わせてシークレット／通常／一時です。
enum BrowserMode: String, Codable, CaseIterable, Identifiable {
    case secret
    case normal
    case temporary

    var id: String { rawValue }

    var title: String {
        switch self {
        case .secret: return "シークレット"
        case .normal: return "通常"
        case .temporary: return "一時"
        }
    }

    var symbolName: String {
        switch self {
        case .secret: return "eye.slash"
        case .normal: return "globe"
        case .temporary: return "clock"
        }
    }

    /// 履歴や favicon の永続キャッシュを残してよいモードかどうか。
    /// シークレット／一時では残しません（PC 版・Android 版と同じ方針）。
    var keepsPersistentTraces: Bool { self == .normal }
}

/// セクション。Cookie・ログイン状態の分離単位です。
///
/// `cookieGroupID` が同じセクション同士だけが保存領域を共有します。
/// 既定ではセクションごとに固有の値を割り当てて独立させ、
/// 共有したい場合だけ同じ値にそろえます（共有枠の編集 UI は今後追加します）。
/// この値は iOS 17 以降の `WKWebsiteDataStore(forIdentifier:)` に渡す
/// 永続ストア識別子としても使います。
struct BrowserSection: Codable, Identifiable, Hashable {
    var id: UUID
    var name: String
    var mode: BrowserMode
    var isMain: Bool
    var cookieGroupID: UUID

    init(id: UUID = UUID(), name: String, mode: BrowserMode, isMain: Bool = false,
         cookieGroupID: UUID = UUID()) {
        self.id = id
        self.name = name
        self.mode = mode
        self.isMain = isMain
        self.cookieGroupID = cookieGroupID
    }
}

/// ホームのタイルになるブックマークです。
struct Bookmark: Codable, Identifiable, Hashable {
    var id: UUID
    var title: String
    var urlString: String
    var createdAt: Date

    init(id: UUID = UUID(), title: String, urlString: String, createdAt: Date = Date()) {
        self.id = id
        self.title = title
        self.urlString = urlString
        self.createdAt = createdAt
    }

    var host: String {
        URL(string: urlString)?.host ?? urlString
    }
}

/// 履歴 1 件分です。通常モードで開いたページだけを記録します。
struct HistoryEntry: Codable, Identifiable, Hashable {
    var id: UUID
    var urlString: String
    var title: String
    var visitedAt: Date

    init(id: UUID = UUID(), urlString: String, title: String, visitedAt: Date = Date()) {
        self.id = id
        self.urlString = urlString
        self.title = title
        self.visitedAt = visitedAt
    }
}

/// カラーテーマ。PC 版・Android 版と同じ 5 種です。
enum ColorTheme: String, Codable, CaseIterable, Identifiable {
    case purpleBlue
    case blueCyan
    case greenBlue
    case warm
    case monochrome

    var id: String { rawValue }

    var title: String {
        switch self {
        case .purpleBlue: return "紫〜青"
        case .blueCyan: return "青〜水色"
        case .greenBlue: return "緑〜青"
        case .warm: return "暖色"
        case .monochrome: return "モノクロ"
        }
    }
}

/// ライト／ダークの選択です。カラーテーマとは独立に持ちます。
enum AppearanceChoice: String, Codable, CaseIterable, Identifiable {
    case system
    case light
    case dark

    var id: String { rawValue }

    var title: String {
        switch self {
        case .system: return "自動"
        case .light: return "ライト"
        case .dark: return "ダーク"
        }
    }
}

/// タブ 1 枚分です。世界線ツリーを内蔵します。
struct BrowserTab: Codable, Identifiable, Hashable {
    var id: UUID
    var sectionID: UUID
    var mode: BrowserMode
    var tree: WorldlineTree
    var createdAt: Date
    /// 最後に使った（選択した）時刻です。タブ一覧は最近使った順に
    /// 並べます。旧データには無いため任意項目にしています。
    var lastUsedAt: Date?
    /// 一時モードでの保持日数。0 は当日限りです。
    var retentionDays: Int
    /// 一時モードの期限切れ日時。通常／シークレットでは nil です。
    var expiresAt: Date?

    init(id: UUID = UUID(), sectionID: UUID, mode: BrowserMode,
         tree: WorldlineTree = WorldlineTree(), createdAt: Date = Date(),
         retentionDays: Int = 3) {
        self.id = id
        self.sectionID = sectionID
        self.mode = mode
        self.tree = tree
        self.createdAt = createdAt
        self.lastUsedAt = createdAt
        self.retentionDays = retentionDays
        self.expiresAt = mode == .temporary
            ? BrowserTab.expiryDate(from: createdAt, retentionDays: retentionDays)
            : nil
    }

    /// ホームを表示しているタブかどうか（まだページを開いていない）。
    var isHome: Bool { tree.currentNode == nil }

    var title: String {
        guard let node = tree.currentNode else { return "ホーム" }
        return node.title.isEmpty ? node.host : node.title
    }

    var currentURLString: String? { tree.currentNode?.urlString }

    func isExpired(now: Date = Date()) -> Bool {
        guard mode == .temporary, let expiresAt else { return false }
        return expiresAt <= now
    }

    /// 保持日数から期限を計算します。0 日は翌 0 時（当日限り）です。
    static func expiryDate(from date: Date, retentionDays: Int,
                           calendar: Calendar = .current) -> Date {
        if retentionDays <= 0 {
            let startOfDay = calendar.startOfDay(for: date)
            return calendar.date(byAdding: .day, value: 1, to: startOfDay) ?? date
        }
        return calendar.date(byAdding: .day, value: retentionDays, to: date) ?? date
    }

    mutating func setRetentionDays(_ days: Int, now: Date = Date()) {
        retentionDays = min(max(days, 0), 30)
        if mode == .temporary {
            expiresAt = BrowserTab.expiryDate(from: now, retentionDays: retentionDays)
        }
    }
}

/// 書庫の項目です。メタ情報とメモだけを持ちます。
struct ArchivedPage: Codable, Identifiable, Hashable {
    var id: UUID
    var title: String
    var urlString: String
    var memo: String
    var createdAt: Date
    var updatedAt: Date
    init(id: UUID = UUID(), title: String, urlString: String, memo: String = "",
         createdAt: Date = Date(), updatedAt: Date = Date()) {
        self.id = id; self.title = title; self.urlString = urlString
        self.memo = memo; self.createdAt = createdAt; self.updatedAt = updatedAt
    }
    var host: String { URL(string: urlString)?.host ?? urlString }
}

/// ホームのウィジェット設定です。未知の種別も落とさず保持します。
struct HomeWidget: Codable, Identifiable, Hashable {
    var id: UUID
    var type: String
    var size: String
    var config: [String: String]
    init(id: UUID = UUID(), type: String, size: String = "1x1",
         config: [String: String] = [:]) {
        self.id = id; self.type = type; self.size = size; self.config = config
    }
}
