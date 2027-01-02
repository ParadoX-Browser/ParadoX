import Foundation

// 書庫・ダウンロード・ウィジェット・拡張機能の基盤モデルです。
// フィールド名と値は、原則として Android 版（MainActivity.java）と
// PC 版の同期形式に合わせてあります。未知のフィールドや種別は
// 落とさずに保持し、他端末から受け取ったデータを壊さないようにします。

/// 任意の JSON 値を保持するための型です。
/// ウィジェット設定や同期データの未知フィールドをそのまま運ぶために使います。
enum JSONValue: Codable, Hashable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Double.self) {
            self = .number(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
        } else if let value = try? container.decode([String: JSONValue].self) {
            self = .object(value)
        } else {
            throw DecodingError.dataCorruptedError(
                in: container, debugDescription: "JSON値として読めません")
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null: try container.encodeNil()
        case .bool(let value): try container.encode(value)
        case .number(let value): try container.encode(value)
        case .string(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        }
    }

    var stringValue: String? {
        if case .string(let value) = self { return value }
        return nil
    }

    var boolValue: Bool? {
        if case .bool(let value) = self { return value }
        return nil
    }

    var numberValue: Double? {
        if case .number(let value) = self { return value }
        return nil
    }

    var arrayValue: [JSONValue]? {
        if case .array(let value) = self { return value }
        return nil
    }

    var objectValue: [String: JSONValue]? {
        if case .object(let value) = self { return value }
        return nil
    }

    /// 文字列の配列として読める場合だけ返します（権限一覧などに使います）。
    var stringArrayValue: [String]? {
        guard let array = arrayValue else { return nil }
        var out: [String] = []
        for item in array {
            guard let string = item.stringValue else { return nil }
            out.append(string)
        }
        return out
    }
}

/// 書庫の項目 1 件分です。Android 版・PC 版の同期形式
/// `{id, title, url, memo, description, sectionPath, savedAt}` に合わせます。
///
/// - `id` は同期マージ用の文字列で、Android 版と同じく `lib-` ＋ UUID です。
/// - `savedAt` はミリ秒単位の Unix 時刻です（Android 版の `savedAt` と同じ）。
/// - 上記以外の未知フィールドは `extra` に保持して、書き戻しで落としません。
struct LibraryItem: Codable, Identifiable, Hashable, Sendable {
    var id: String
    var title: String
    var url: String
    var memo: String
    var description: String
    var sectionPath: String
    /// 保存時刻（ミリ秒）。不明な場合は 0 です。
    var savedAt: Int64
    /// 同期形式の未知フィールドです。符号化時は最上位へ展開します。
    var extra: [String: JSONValue]

    init(id: String = "lib-" + UUID().uuidString.lowercased(),
         title: String, url: String, memo: String = "",
         description: String = "", sectionPath: String = "",
         savedAt: Int64 = Int64(Date().timeIntervalSince1970 * 1000),
         extra: [String: JSONValue] = [:]) {
        self.id = id
        self.title = title
        self.url = url
        self.memo = memo
        self.description = description
        self.sectionPath = sectionPath
        self.savedAt = savedAt
        self.extra = extra
    }

    var savedAtDate: Date? {
        savedAt > 0 ? Date(timeIntervalSince1970: Double(savedAt) / 1000) : nil
    }

    var host: String {
        URL(string: url)?.host ?? url
    }

    private enum CodingKeys: String, CodingKey {
        case id, title, url, memo, description, sectionPath, savedAt
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decodeIfPresent(String.self, forKey: .id)
            ?? "lib-" + UUID().uuidString.lowercased()
        url = try container.decodeIfPresent(String.self, forKey: .url) ?? ""
        title = try container.decodeIfPresent(String.self, forKey: .title)
            ?? (URL(string: url)?.host ?? url)
        memo = try container.decodeIfPresent(String.self, forKey: .memo) ?? ""
        description = try container.decodeIfPresent(
            String.self, forKey: .description) ?? ""
        sectionPath = try container.decodeIfPresent(
            String.self, forKey: .sectionPath) ?? ""
        savedAt = try container.decodeIfPresent(Int64.self, forKey: .savedAt) ?? 0
        let all = try decoder.container(keyedBy: DynamicCodingKey.self)
        var extra: [String: JSONValue] = [:]
        let known: Set<String> = ["id", "title", "url", "memo", "description",
                                  "sectionPath", "savedAt"]
        for key in all.allKeys where !known.contains(key.stringValue) {
            extra[key.stringValue] = try all.decode(
                JSONValue.self, forKey: key)
        }
        self.extra = extra
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: DynamicCodingKey.self)
        for (key, value) in extra {
            try container.encode(value, forKey: DynamicCodingKey(key))
        }
        try container.encode(id, forKey: DynamicCodingKey("id"))
        try container.encode(title, forKey: DynamicCodingKey("title"))
        try container.encode(url, forKey: DynamicCodingKey("url"))
        try container.encode(memo, forKey: DynamicCodingKey("memo"))
        try container.encode(description, forKey: DynamicCodingKey("description"))
        try container.encode(sectionPath, forKey: DynamicCodingKey("sectionPath"))
        if savedAt > 0 {
            try container.encode(savedAt, forKey: DynamicCodingKey("savedAt"))
        }
    }

    /// 既存の画面用モデル `ArchivedPage` から変換します。
    /// id は `lib-` ＋ UUID（小文字）として引き継ぎます。
    init(archivedPage page: ArchivedPage) {
        self.init(
            id: "lib-" + page.id.uuidString.lowercased(),
            title: page.title, url: page.urlString, memo: page.memo,
            savedAt: Int64(page.createdAt.timeIntervalSince1970 * 1000))
    }

    /// 既存の画面用モデル `ArchivedPage` へ変換します。
    /// id が UUID として読めない場合は新しい UUID を割り当てます
    /// （元の文字列 id はこの変換では保持できません）。
    var archivedPage: ArchivedPage {
        let uuid = UUID(uuidString: String(id.dropFirst(
            id.hasPrefix("lib-") ? 4 : 0))) ?? UUID()
        let date = savedAtDate ?? Date()
        return ArchivedPage(id: uuid, title: title, urlString: url,
                            memo: memo, createdAt: date, updatedAt: date)
    }
}

/// ダウンロードの状態です。Android 版の `status` 文字列に合わせます。
enum DownloadStatus: Codable, Hashable, Sendable {
    case downloading
    case done
    case failed
    case cancelled
    /// 未知の状態文字列は落とさずに保持します。
    case unknown(String)

    var rawValue: String {
        switch self {
        case .downloading: return "downloading"
        case .done: return "done"
        case .failed: return "failed"
        case .cancelled: return "cancelled"
        case .unknown(let value): return value
        }
    }

    init(rawValue: String) {
        switch rawValue {
        case "downloading": self = .downloading
        case "done": self = .done
        case "failed": self = .failed
        case "cancelled": self = .cancelled
        default: self = .unknown(rawValue)
        }
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        self.init(rawValue: try container.decode(String.self))
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }

    var isFinished: Bool {
        switch self {
        case .done, .failed, .cancelled: return true
        case .downloading, .unknown: return false
        }
    }
}

/// ダウンロード項目 1 件分です。Android 版 `DownloadEntry` の
/// フィールドに合わせます（`uri` は iOS では Documents からの相対パスです）。
struct DownloadItem: Codable, Identifiable, Hashable, Sendable {
    /// Android 版と同じく開始時刻（ミリ秒）を id に使います。
    var id: Int64
    var name: String
    var mime: String
    /// 保存先。iOS では Documents からの相対パス（例 `Downloads/a.pdf`）です。
    var uri: String
    var status: DownloadStatus
    var error: String
    /// 完了時のサイズ（バイト）。
    var size: Int64
    /// 合計サイズ（バイト）。不明な場合は -1 です。
    var total: Int64
    /// 受信済みバイト数です。
    var done: Int64
    /// 開始時刻（ミリ秒）。
    var time: Int64
    /// 開始したモードです。Android 版に合わせて
    /// `normal`／`secret`／`temp`（一時）で持ちます。
    var mode: String
    var sourceUrl: String
    /// シークレット／一時モード分は一覧を永続化しません（Android 版と同じ）。
    var ephemeral: Bool

    init(id: Int64 = Int64(Date().timeIntervalSince1970 * 1000),
         name: String = "", mime: String = "", uri: String = "",
         status: DownloadStatus = .downloading, error: String = "",
         size: Int64 = 0, total: Int64 = -1, done: Int64 = 0,
         time: Int64? = nil, mode: String = "normal",
         sourceUrl: String = "", ephemeral: Bool = false) {
        self.id = id
        self.name = name
        self.mime = mime
        self.uri = uri
        self.status = status
        self.error = error
        self.size = size
        self.total = total
        self.done = done
        self.time = time ?? id
        self.mode = mode
        self.sourceUrl = sourceUrl
        self.ephemeral = ephemeral
    }

    /// 進捗（0〜1）。合計が不明な場合は nil です。
    var fractionCompleted: Double? {
        guard total > 0 else { return nil }
        return min(max(Double(done) / Double(total), 0), 1)
    }
}

/// ウィジェットの大きさです。Android 版・PC 版と同じ `1x1` 形式
/// （横×縦、各 1〜2）で持ちます。
struct WidgetSize: Codable, Hashable, Sendable, CustomStringConvertible {
    var columns: Int
    var rows: Int

    init(columns: Int, rows: Int) {
        self.columns = min(max(columns, 1), 2)
        self.rows = min(max(rows, 1), 2)
    }

    /// `1x1` 形式の文字列から作ります。読めない場合は nil です。
    init?(string: String) {
        let parts = string.split(separator: "x")
        guard parts.count == 2, let columns = Int(parts[0]),
              let rows = Int(parts[1]),
              (1...2).contains(columns), (1...2).contains(rows) else {
            return nil
        }
        self.init(columns: columns, rows: rows)
    }

    var description: String { "\(columns)x\(rows)" }

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let string = try container.decode(String.self)
        guard let size = WidgetSize(string: string) else {
            throw DecodingError.dataCorruptedError(
                in: container, debugDescription: "ウィジェットの大きさが不正です")
        }
        self = size
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(description)
    }
}

/// ホームウィジェット 1 個分の設定です。Android 版・PC 版と同じ
/// `{id, type, size, ...}` 形式で、種別ごとの設定（`tz`、`text`、
/// `items` など）は `fields` に保持して最上位へ展開します。
/// 未知の `type` も落とさずに保持します（表示側でプレースホルダにします）。
struct WidgetConfiguration: Codable, Identifiable, Hashable, Sendable {
    /// `widget-` ＋ UUID です（Android 版と同じ）。
    var id: String
    /// 種別です。未知の種別もそのまま保持します。
    var type: String
    var size: String
    /// Hub から追加した場合は掲載 id／版／表示名が入ります。
    var hubId: String?
    var hubVersion: String?
    var hubName: String?
    /// 種別ごとの設定と未知フィールドです。符号化時は最上位へ展開します。
    var fields: [String: JSONValue]

    init(id: String = "widget-" + UUID().uuidString.lowercased(),
         type: String, size: String = "1x1",
         hubId: String? = nil, hubVersion: String? = nil,
         hubName: String? = nil, fields: [String: JSONValue] = [:]) {
        self.id = id
        self.type = type
        self.size = WidgetSize(string: size)?.description ?? "1x1"
        self.hubId = hubId
        self.hubVersion = hubVersion
        self.hubName = hubName
        self.fields = fields
    }

    var widgetSize: WidgetSize {
        WidgetSize(string: size) ?? WidgetSize(columns: 1, rows: 1)
    }

    private static let knownKeys: Set<String> = [
        "id", "type", "size", "hubId", "hubVersion", "hubName"]

    init(from decoder: Decoder) throws {
        let all = try decoder.container(keyedBy: DynamicCodingKey.self)
        func string(_ key: String) throws -> String? {
            guard all.contains(DynamicCodingKey(key)) else { return nil }
            return try all.decodeIfPresent(
                String.self, forKey: DynamicCodingKey(key))
        }
        id = try string("id") ?? "widget-" + UUID().uuidString.lowercased()
        type = try string("type") ?? ""
        size = try string("size") ?? "1x1"
        hubId = try string("hubId")
        hubVersion = try string("hubVersion")
        hubName = try string("hubName")
        var fields: [String: JSONValue] = [:]
        for key in all.allKeys
        where !WidgetConfiguration.knownKeys.contains(key.stringValue) {
            fields[key.stringValue] = try all.decode(
                JSONValue.self, forKey: key)
        }
        self.fields = fields
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: DynamicCodingKey.self)
        for (key, value) in fields
        where !WidgetConfiguration.knownKeys.contains(key) {
            try container.encode(value, forKey: DynamicCodingKey(key))
        }
        try container.encode(id, forKey: DynamicCodingKey("id"))
        try container.encode(type, forKey: DynamicCodingKey("type"))
        try container.encode(size, forKey: DynamicCodingKey("size"))
        try container.encodeIfPresent(hubId, forKey: DynamicCodingKey("hubId"))
        try container.encodeIfPresent(
            hubVersion, forKey: DynamicCodingKey("hubVersion"))
        try container.encodeIfPresent(
            hubName, forKey: DynamicCodingKey("hubName"))
    }

    /// 既存の画面用モデル `HomeWidget` から変換します。
    /// 文字列設定はそのまま `fields` へ移します。
    init(homeWidget widget: HomeWidget) {
        self.init(
            id: "widget-" + widget.id.uuidString.lowercased(),
            type: widget.type, size: widget.size,
            fields: widget.config.mapValues { .string($0) })
    }

    /// 既存の画面用モデル `HomeWidget` へ変換します。
    /// 文字列でない設定と Hub 由来の情報はこの変換では保持できません。
    var homeWidget: HomeWidget {
        let uuid = UUID(uuidString: String(id.dropFirst(
            id.hasPrefix("widget-") ? 7 : 0))) ?? UUID()
        var config: [String: String] = [:]
        for (key, value) in fields {
            if let string = value.stringValue { config[key] = string }
        }
        return HomeWidget(id: uuid, type: type, size: size, config: config)
    }
}

/// 拡張機能の content script 1 件分です。
/// manifest の `content_scripts` 形式（`run_at` など）に合わせ、
/// 未知フィールドは `extra` に保持します。
struct ExtensionContentScript: Codable, Hashable, Sendable {
    var matches: [String]
    var js: [String]
    var css: [String]
    /// `document_start`／`document_end`／`document_idle`（既定）です。
    var runAt: String
    var extra: [String: JSONValue]

    init(matches: [String] = [], js: [String] = [], css: [String] = [],
         runAt: String = "document_idle", extra: [String: JSONValue] = [:]) {
        self.matches = matches
        self.js = js
        self.css = css
        self.runAt = runAt
        self.extra = extra
    }

    /// `document_start` で注入するかどうかです。
    var isDocumentStart: Bool { runAt == "document_start" }

    private static let knownKeys: Set<String> = ["matches", "js", "css", "run_at"]

    init(from decoder: Decoder) throws {
        let all = try decoder.container(keyedBy: DynamicCodingKey.self)
        func strings(_ key: String) throws -> [String] {
            guard all.contains(DynamicCodingKey(key)) else { return [] }
            return try all.decodeIfPresent(
                [String].self, forKey: DynamicCodingKey(key)) ?? []
        }
        matches = try strings("matches")
        js = try strings("js")
        css = try strings("css")
        runAt = try all.decodeIfPresent(
            String.self, forKey: DynamicCodingKey("run_at")) ?? "document_idle"
        var extra: [String: JSONValue] = [:]
        for key in all.allKeys
        where !ExtensionContentScript.knownKeys.contains(key.stringValue) {
            extra[key.stringValue] = try all.decode(
                JSONValue.self, forKey: key)
        }
        self.extra = extra
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: DynamicCodingKey.self)
        for (key, value) in extra
        where !ExtensionContentScript.knownKeys.contains(key) {
            try container.encode(value, forKey: DynamicCodingKey(key))
        }
        try container.encode(matches, forKey: DynamicCodingKey("matches"))
        try container.encode(js, forKey: DynamicCodingKey("js"))
        if !css.isEmpty {
            try container.encode(css, forKey: DynamicCodingKey("css"))
        }
        try container.encode(runAt, forKey: DynamicCodingKey("run_at"))
    }
}

/// manifest の `paradox.library_tags` 宣言です（OtaPix 契約）。
/// 書庫保存時に、権限 `paradoxLibraryTags` を持ち `matches` が
/// 対象ページに一致する拡張の `js` をページ文脈で実行し、返った
/// タグ配列をメモ末尾へ追記します。
struct ExtensionLibraryTags: Codable, Hashable, Sendable {
    var matches: [String]
    var js: String

    init(matches: [String] = [], js: String = "") {
        self.matches = matches
        self.js = js
    }
}

/// インストール済み拡張機能 1 件分です。Android 版の保存形式
/// （`extensions` 一覧の各項目）に合わせます。
/// 拡張機能とその保存データは端末内のみで、同期しません（Android 版と同じ）。
struct InstalledExtension: Codable, Identifiable, Hashable, Sendable {
    /// Hub の掲載 id です（`[a-z0-9][a-z0-9-]*`）。
    var id: String
    var name: String
    var version: String
    var description: String
    var permissions: [String]
    var hostPermissions: [String]
    var contentScripts: [ExtensionContentScript]
    /// `paradox.library_tags` 宣言です。無ければ nil です。
    var libraryTags: ExtensionLibraryTags?
    /// popup ページの相対パスです。無ければ空文字列です。
    var popup: String
    /// 設定ページの相対パスです。無ければ空文字列です。
    var options: String
    /// ロゴ画像の相対パスです（manifest の icons）。無ければ空文字列です。
    var icon: String
    var enabled: Bool
    /// 入手元です。Hub から入れたものは `hub` です。
    var source: String
    /// 取得した zip の SHA-256（16 進）です。無ければ空文字列です。
    var sha256: String

    init(id: String, name: String, version: String, description: String = "",
         permissions: [String] = [], hostPermissions: [String] = [],
         contentScripts: [ExtensionContentScript] = [],
         libraryTags: ExtensionLibraryTags? = nil,
         popup: String = "", options: String = "", icon: String = "",
         enabled: Bool = true,
         source: String = "hub", sha256: String = "") {
        self.id = id
        self.name = name
        self.version = version
        self.description = description
        self.permissions = permissions
        self.hostPermissions = hostPermissions
        self.contentScripts = contentScripts
        self.libraryTags = libraryTags
        self.popup = popup
        self.options = options
        self.icon = icon
        self.enabled = enabled
        self.source = source
        self.sha256 = sha256
    }

    func hasPermission(_ permission: String) -> Bool {
        permissions.contains(permission)
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, version, description, permissions, hostPermissions
        case contentScripts, libraryTags, popup, options, icon, enabled
        case source
        case sha256
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decodeIfPresent(String.self, forKey: .id) ?? ""
        name = try container.decodeIfPresent(String.self, forKey: .name) ?? ""
        version = try container.decodeIfPresent(
            String.self, forKey: .version) ?? ""
        description = try container.decodeIfPresent(
            String.self, forKey: .description) ?? ""
        permissions = try container.decodeIfPresent(
            [String].self, forKey: .permissions) ?? []
        hostPermissions = try container.decodeIfPresent(
            [String].self, forKey: .hostPermissions) ?? []
        contentScripts = try container.decodeIfPresent(
            [ExtensionContentScript].self, forKey: .contentScripts) ?? []
        libraryTags = try container.decodeIfPresent(
            ExtensionLibraryTags.self, forKey: .libraryTags)
        popup = try container.decodeIfPresent(String.self, forKey: .popup) ?? ""
        options = try container.decodeIfPresent(
            String.self, forKey: .options) ?? ""
        icon = try container.decodeIfPresent(
            String.self, forKey: .icon) ?? ""
        enabled = try container.decodeIfPresent(
            Bool.self, forKey: .enabled) ?? true
        source = try container.decodeIfPresent(
            String.self, forKey: .source) ?? "hub"
        sha256 = try container.decodeIfPresent(
            String.self, forKey: .sha256) ?? ""
    }
}

/// 未知フィールドを保持するための動的キーです。
struct DynamicCodingKey: CodingKey, Hashable {
    var stringValue: String
    var intValue: Int? { nil }

    init(_ stringValue: String) {
        self.stringValue = stringValue
    }

    init?(stringValue: String) {
        self.stringValue = stringValue
    }

    init?(intValue: Int) {
        return nil
    }
}
