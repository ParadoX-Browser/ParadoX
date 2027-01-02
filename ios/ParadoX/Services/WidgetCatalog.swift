import CryptoKit
import Foundation

// ホームウィジェットの内蔵定義と、Hub ウィジェット定義（宣言的 JSON）の
// 検証・保持です。種別・既定値・検証規則は Android 版
// （MainActivity.java のウィジェット部）に合わせます。
// 十語帳・千問帳はこの基盤の対象外とし、未知種別として扱います。

/// 内蔵ウィジェット 1 種の定義です。
struct BuiltinWidgetDefinition: Identifiable, Hashable, Sendable {
    var type: String
    var title: String
    var symbol: String
    var summary: String
    var defaultSize: String
    /// 追加時の既定設定です（Android 版 `makeWidget` と同じ）。
    var defaultFields: [String: JSONValue]

    var id: String { type }
}

/// Hub から取得した宣言的ウィジェット定義です。
struct HubWidgetDefinition: Codable, Hashable, Sendable {
    var format: String
    var widgetType: String
    var network: String
    var networkHosts: [String]
    var permissions: [String]
    var defaultSize: String
    /// 設定項目の宣言です。そのまま `hubSettings` として保持します。
    var settings: [JSONValue]
    /// 初期値です。禁止キーはウィジェット設定へ持ち込みません。
    var config: [String: JSONValue]
    var extra: [String: JSONValue]

    private static let knownKeys: Set<String> = [
        "format", "widgetType", "network", "networkHosts", "permissions",
        "defaultSize", "settings", "config"]

    init(from decoder: Decoder) throws {
        let all = try decoder.container(keyedBy: DynamicCodingKey.self)
        func string(_ key: String) -> String {
            (try? all.decodeIfPresent(
                String.self, forKey: DynamicCodingKey(key))) ?? ""
        }
        func strings(_ key: String) -> [String] {
            (try? all.decodeIfPresent(
                [String].self, forKey: DynamicCodingKey(key))) ?? []
        }
        format = string("format")
        widgetType = string("widgetType")
        network = string("network")
        networkHosts = strings("networkHosts")
        permissions = strings("permissions")
        defaultSize = string("defaultSize")
        settings = (try? all.decodeIfPresent(
            [JSONValue].self, forKey: DynamicCodingKey("settings"))) ?? []
        config = (try? all.decodeIfPresent(
            [String: JSONValue].self,
            forKey: DynamicCodingKey("config"))) ?? [:]
        var extra: [String: JSONValue] = [:]
        for key in all.allKeys
        where !HubWidgetDefinition.knownKeys.contains(key.stringValue) {
            extra[key.stringValue] = (try? all.decode(
                JSONValue.self, forKey: key)) ?? .null
        }
        self.extra = extra
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: DynamicCodingKey.self)
        for (key, value) in extra
        where !HubWidgetDefinition.knownKeys.contains(key) {
            try container.encode(value, forKey: DynamicCodingKey(key))
        }
        try container.encode(format, forKey: DynamicCodingKey("format"))
        try container.encode(widgetType, forKey: DynamicCodingKey("widgetType"))
        if !network.isEmpty {
            try container.encode(network, forKey: DynamicCodingKey("network"))
        }
        if !networkHosts.isEmpty {
            try container.encode(
                networkHosts, forKey: DynamicCodingKey("networkHosts"))
        }
        if !permissions.isEmpty {
            try container.encode(
                permissions, forKey: DynamicCodingKey("permissions"))
        }
        if !defaultSize.isEmpty {
            try container.encode(
                defaultSize, forKey: DynamicCodingKey("defaultSize"))
        }
        if !settings.isEmpty {
            try container.encode(settings, forKey: DynamicCodingKey("settings"))
        }
        if !config.isEmpty {
            try container.encode(config, forKey: DynamicCodingKey("config"))
        }
    }
}

/// Hub ウィジェット定義の検証エラーです。
enum WidgetCatalogError: Error, LocalizedError, Equatable {
    case blocked(String)
    case hashMismatch
    case invalidDefinition(String)

    var errorDescription: String? {
        switch self {
        case .blocked(let reason): return reason
        case .hashMismatch:
            return "定義のハッシュが一致しません。追加を中止しました"
        case .invalidDefinition(let reason): return reason
        }
    }
}

/// ウィジェットのカタログです。内蔵 9 種の定義と、
/// Hub 定義の検証・ウィジェット設定の生成を行います。
enum WidgetCatalog {
    /// 内蔵 9 種です（Android 版 `WIDGET_TYPES` のうち
    /// 十語帳・千問帳を除いたもの。並びも同じです）。
    static let builtinDefinitions: [BuiltinWidgetDefinition] = [
        BuiltinWidgetDefinition(
            type: "clock", title: "時計", symbol: "◷",
            summary: "時刻と日付。地域とアナログ表示を選べます",
            defaultSize: "1x1",
            defaultFields: [
                "tz": .string("local"), "analog": .bool(false),
                "seconds": .bool(false), "hour12": .bool(false),
                "dial": .string("ticks"), "secondHand": .bool(true),
                "showDate": .bool(true)]),
        BuiltinWidgetDefinition(
            type: "calendar", title: "カレンダー", symbol: "▦",
            summary: "今月のカレンダー", defaultSize: "1x1",
            defaultFields: ["weekStart": .number(0)]),
        BuiltinWidgetDefinition(
            type: "memo", title: "メモ", symbol: "✎",
            summary: "自由に書けるメモ", defaultSize: "1x1",
            defaultFields: ["text": .string("")]),
        BuiltinWidgetDefinition(
            type: "todo", title: "今日の予定", symbol: "☑",
            summary: "チェックリスト形式の予定", defaultSize: "2x2",
            defaultFields: ["items": .array([])]),
        BuiltinWidgetDefinition(
            type: "stopwatch", title: "ストップウォッチ", symbol: "◔",
            summary: "開始・停止・リセット", defaultSize: "1x1",
            defaultFields: ["elapsed": .number(0), "runningSince": .null]),
        BuiltinWidgetDefinition(
            type: "timer", title: "タイマー", symbol: "◑",
            summary: "分を指定してカウントダウン", defaultSize: "1x1",
            defaultFields: [
                "minutes": .number(5), "endsAt": .null,
                "remaining": .null, "done": .bool(false)]),
        BuiltinWidgetDefinition(
            type: "calculator", title: "計算機", symbol: "＋−",
            summary: "四則演算と括弧", defaultSize: "1x2",
            defaultFields: ["expr": .string("")]),
        BuiltinWidgetDefinition(
            type: "links", title: "リンク集", symbol: "↗",
            summary: "よく使うサイトへのリンク", defaultSize: "2x1",
            defaultFields: ["links": .array([
                .object(["title": .string("Wikipedia"),
                         "url": .string("https://ja.wikipedia.org/")]),
                .object(["title": .string("YouTube"),
                         "url": .string("https://www.youtube.com/")])])]),
        BuiltinWidgetDefinition(
            type: "search", title: "検索ボックス", symbol: "⌕",
            summary: "そのまま検索・移動", defaultSize: "2x1",
            defaultFields: ["engine": .string("default")]),
    ]

    /// 時計ウィジェットの地域候補です（Android 版と同じ）。
    static let clockTimezones: [(id: String, title: String)] = [
        ("local", "この端末の地域"), ("Asia/Tokyo", "東京"),
        ("Asia/Seoul", "ソウル"), ("Asia/Shanghai", "上海"),
        ("Asia/Kolkata", "インド"), ("Europe/London", "ロンドン"),
        ("Europe/Paris", "パリ"), ("America/New_York", "ニューヨーク"),
        ("America/Chicago", "シカゴ"), ("America/Denver", "デンバー"),
        ("America/Los_Angeles", "ロサンゼルス"),
        ("Pacific/Auckland", "オークランド"), ("UTC", "UTC"),
    ]

    static func definition(type: String) -> BuiltinWidgetDefinition? {
        builtinDefinitions.first { $0.type == type }
    }

    /// この端末で扱える種別かどうかです。
    /// 十語帳・千問帳と未知種別は false です。
    static func isKnownType(_ type: String) -> Bool {
        definition(type: type) != nil
    }

    static func label(type: String) -> String {
        definition(type: type)?.title ?? type
    }

    /// 表示名です。Hub 由来の名前があればそれを使います
    /// （Android 版 `widgetDisplayName` と同じ）。
    static func displayName(_ widget: WidgetConfiguration) -> String {
        if let hubName = widget.hubName, !hubName.isEmpty { return hubName }
        return label(type: widget.type)
    }

    /// 今日の日付キーです（Android 版 `todayKey` と同じ `年-月-日`、
    /// 月・日はゼロ埋めしません）。
    static func todayKey(date: Date = Date(),
                         calendar: Calendar = .current) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return "\(parts.year ?? 0)-\(parts.month ?? 0)-\(parts.day ?? 0)"
    }

    /// 内蔵種別のウィジェット設定を既定値で作ります。
    /// 未知種別（十語帳・千問帳を含む）では nil を返します。
    static func makeWidget(type: String) -> WidgetConfiguration? {
        guard let definition = definition(type: type) else { return nil }
        var fields = definition.defaultFields
        if type == "todo" {
            fields["date"] = .string(todayKey())
        }
        return WidgetConfiguration(
            type: type, size: definition.defaultSize, fields: fields)
    }

    // MARK: - Hub ウィジェットの検証

    /// Hub 定義がウィジェット設定へ持ち込んではいけないキーです。
    /// 秘密・通信先・入力先の差し替えを防ぎます（Android 版と同じ）。
    static let forbiddenKeys: Set<String> = [
        "id", "type", "size",
        "token", "password", "pass", "secret",
        "dataKey", "key", "wraps", "user",
        "username", "apiUrl", "apiURL", "url",
        "endpoint", "host", "network",
        "networkHosts", "permissions", "hubSettings",
        "hubId", "hubVersion", "hubName",
    ]

    /// 通信申告が正しいかどうかです。内蔵種は `network: none` のみで、
    /// 通信先の申告とアカウント同期権限は許しません
    /// （Android 版 `hubWidgetNetworkBlockReason` の内蔵種側と同じ。
    /// 十語帳・千問帳は対象外のため、宣言制はすべて弾きます）。
    static func networkBlockReason(network: String,
                                   networkHosts: [String],
                                   permissions: [String]) -> String? {
        let declared = network.isEmpty ? "none" : network
        if declared != "none" {
            return "通信する定義（network: \(declared)）のため追加できません"
        }
        if !networkHosts.isEmpty {
            return "通信先を申告する定義のため追加できません"
        }
        if permissions.contains("account-sync") {
            return "アカウント同期権限を申告する定義のため追加できません"
        }
        return nil
    }

    static func permissionLabel(_ permission: String) -> String {
        if permission == "account-sync" {
            return "アカウント同期（ユーザー名・パスワード入力、ポイント書き戻し）"
        }
        return permission
    }

    static func permissionsText(_ permissions: [String]) -> String {
        permissions.isEmpty
            ? "なし"
            : permissions.map(permissionLabel).joined(separator: " / ")
    }

    /// 追加できない理由です。追加できる場合は nil です
    /// （Android 版 `hubWidgetBlockReason` の iOS 読み替え）。
    static func blockReason(entry: HubEntry) -> String? {
        if !isKnownType(entry.widgetType) {
            return "この端末では未対応の種別「\(entry.widgetType)」のため追加できません"
        }
        if let reason = networkBlockReason(
            network: entry.network, networkHosts: entry.networkHosts,
            permissions: entry.permissions) {
            return reason
        }
        if !entry.supportsIOS {
            return "対応OSにiOSが含まれていないため、この端末では未対応です"
        }
        if !entry.download.hasPrefix("https://") || entry.sha256.isEmpty {
            return "取得先またはハッシュが無いため追加できません"
        }
        return nil
    }

    /// 取得した定義 JSON を検証します。レジストリ側と定義側の
    /// 両方で種別と通信申告を照合します（Android 版 `addHubWidget` と同じ）。
    static func validateDefinition(data: Data,
                                   entry: HubEntry) throws -> HubWidgetDefinition {
        if let reason = blockReason(entry: entry) {
            throw WidgetCatalogError.blocked(reason)
        }
        let definition: HubWidgetDefinition
        do {
            definition = try JSONDecoder().decode(
                HubWidgetDefinition.self, from: data)
        } catch {
            throw WidgetCatalogError.invalidDefinition(
                "ウィジェット定義の形式ではありません")
        }
        guard definition.format == "paradox-widget" else {
            throw WidgetCatalogError.invalidDefinition(
                "ウィジェット定義の形式ではありません")
        }
        guard definition.widgetType == entry.widgetType,
              isKnownType(definition.widgetType) else {
            throw WidgetCatalogError.invalidDefinition(
                "未対応の種別のため追加できません")
        }
        if let reason = networkBlockReason(
            network: definition.network,
            networkHosts: definition.networkHosts,
            permissions: definition.permissions) {
            throw WidgetCatalogError.blocked(reason)
        }
        return definition
    }

    /// 検証済み定義からウィジェット設定を作ります。
    /// settings の既定値→config 初期値の順に反映し、禁止キーは
    /// 上書きさせません（Android 版と同じ）。
    static func makeWidget(entry: HubEntry,
                           definition: HubWidgetDefinition) -> WidgetConfiguration {
        // 呼び出し側で検証済みの前提ですが、未知種別でも
        // 設定自体は落とさずに作れる形にしておきます。
        var widget = makeWidget(type: definition.widgetType)
            ?? WidgetConfiguration(type: definition.widgetType)
        let size = definition.defaultSize.isEmpty
            ? entry.defaultSize : definition.defaultSize
        if WidgetSize(string: size) != nil {
            widget.size = size
        }
        for setting in definition.settings {
            guard let object = setting.objectValue,
                  let key = object["key"]?.stringValue,
                  !key.isEmpty, !forbiddenKeys.contains(key),
                  let defaultValue = object["default"] else { continue }
            widget.fields[key] = defaultValue
        }
        if !definition.settings.isEmpty {
            widget.fields["hubSettings"] = .array(definition.settings)
        }
        for (key, value) in definition.config
        where !forbiddenKeys.contains(key) {
            widget.fields[key] = value
        }
        widget.hubId = entry.id
        widget.hubVersion = entry.version
        widget.hubName = entry.name
        return widget
    }

    /// Hub から定義を取得し、SHA-256 を検証してウィジェット設定を作ります。
    /// 定義の取得上限は Android 版と同じ 256KB です。
    static func fetchWidget(entry: HubEntry,
                            client: HubClient = HubClient())
        async throws -> WidgetConfiguration {
        if let reason = blockReason(entry: entry) {
            throw WidgetCatalogError.blocked(reason)
        }
        let data = try await client.fetchHTTPSData(
            urlString: entry.download, maxBytes: 256 * 1024)
        let digest = SHA256.hash(data: data)
            .map { String(format: "%02x", $0) }.joined()
        guard digest.lowercased() == entry.sha256.lowercased() else {
            throw WidgetCatalogError.hashMismatch
        }
        let definition = try validateDefinition(data: data, entry: entry)
        return makeWidget(entry: entry, definition: definition)
    }

    /// すでに追加済み（同じ Hub 掲載 id）かどうかです
    /// （Android 版 `hubWidgetAlreadyAdded` と同じ）。
    static func isAlreadyAdded(entry: HubEntry,
                               widgets: [WidgetConfiguration]) -> Bool {
        widgets.contains { $0.hubId == entry.id }
    }
}

/// ウィジェット設定一覧の保持です。Application Support 配下の
/// JSON ファイルへ保存します。既存の `BrowserStore.homeWidgets` と
/// どちらを正本にするかは統合側で決めてください。
@MainActor
final class WidgetConfigurationStore: ObservableObject {
    @Published private(set) var widgets: [WidgetConfiguration] = []

    private let fileURL: URL

    init(fileURL: URL? = nil) {
        if let fileURL {
            self.fileURL = fileURL
        } else {
            let base = FileManager.default.urls(
                for: .applicationSupportDirectory, in: .userDomainMask)[0]
            self.fileURL = base
                .appendingPathComponent("ParadoX", isDirectory: true)
                .appendingPathComponent("widgets.json")
        }
        load()
    }

    func load() {
        guard let data = try? Data(contentsOf: fileURL),
              let decoded = try? JSONDecoder().decode(
                [WidgetConfiguration].self, from: data) else {
            widgets = []
            return
        }
        widgets = decoded
    }

    private func save() {
        do {
            try FileManager.default.createDirectory(
                at: fileURL.deletingLastPathComponent(),
                withIntermediateDirectories: true)
            let data = try JSONEncoder().encode(widgets)
            try data.write(to: fileURL, options: [.atomic])
        } catch {
            // 保存に失敗しても画面上の状態は保ちます。
            // 失敗の通知が必要な場合は統合側で扱ってください。
        }
    }

    func widget(id: String) -> WidgetConfiguration? {
        widgets.first { $0.id == id }
    }

    @discardableResult
    func add(_ widget: WidgetConfiguration) -> WidgetConfiguration {
        widgets.append(widget)
        save()
        return widget
    }

    /// 内蔵種別を追加します。未知種別では nil を返します。
    @discardableResult
    func addBuiltin(type: String) -> WidgetConfiguration? {
        guard let widget = WidgetCatalog.makeWidget(type: type) else {
            return nil
        }
        return add(widget)
    }

    func update(_ widget: WidgetConfiguration) {
        if let index = widgets.firstIndex(where: { $0.id == widget.id }) {
            widgets[index] = widget
        } else {
            widgets.append(widget)
        }
        save()
    }

    func remove(id: String) {
        widgets.removeAll { $0.id == id }
        save()
    }

    func resize(id: String, size: String) {
        guard WidgetSize(string: size) != nil,
              let index = widgets.firstIndex(where: { $0.id == id })
        else { return }
        widgets[index].size = size
        save()
    }
}
