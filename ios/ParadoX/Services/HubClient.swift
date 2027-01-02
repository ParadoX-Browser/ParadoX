import Foundation

// ParadoX Hub のレジストリ（registry.json）取得と判定です。
// 判定は Android 版（MainActivity.java の Hub 部と SyncClient.java）に
// 合わせ、対応 OS の判定だけ android から ios へ読み替えます。

/// Hub の分類です。未知の分類も落とさずに保持します。
enum HubCategory: Codable, Hashable, Sendable {
    case `extension`
    case widget
    case syncServer
    case unknown(String)

    var rawValue: String {
        switch self {
        case .extension: return "extension"
        case .widget: return "widget"
        case .syncServer: return "sync-server"
        case .unknown(let value): return value
        }
    }

    init(rawValue: String) {
        switch rawValue {
        case "extension": self = .extension
        case "widget": self = .widget
        case "sync-server": self = .syncServer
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
}

/// Hub レジストリの掲載 1 件分です。
/// 表面表示（写真・名前・概要）と詳細表示（作者・対応 OS・監査・権限など）
/// の両方に必要な項目を持ち、未知フィールドは `extra` に保持します。
struct HubEntry: Codable, Identifiable, Hashable, Sendable {
    var id: String
    var name: String
    var category: HubCategory
    /// `published` のものだけが一覧に出ます（Android 版と同じ）。
    var status: String
    var summary: String
    var description: String
    /// 写真（アイコン）の URL です。https のものだけ表示に使います。
    var icon: String
    var author: String
    var version: String
    /// 対応 OS です。投稿者が決めるもので、`ios` を含まないものは
    /// この端末では未対応として扱います（無理に動かしません）。
    var platforms: [String]
    /// 監査状態です。`verified` のときだけ監査済みとします。
    var audit: String
    /// ウィジェットの区分です。`official`／`community`。
    /// 旧レジストリでは空の場合があります。
    var origin: String
    /// 定義 JSON／zip の取得先です。
    var download: String
    var sha256: String
    var permissions: [String]
    /// 通信申告です。ウィジェットは既定で `none` とみなします。
    var network: String
    var networkHosts: [String]
    /// ウィジェットの種別です（分類が widget の場合）。
    var widgetType: String
    var sizes: [String]
    var defaultSize: String
    /// 同期サーバーの接続先候補です（分類が sync-server の場合）。
    var homepage: String
    var url: String
    var serverUrl: String
    /// 同期サーバーの容量申告です（重み付けに使います）。
    var capacity: String
    var capacityUsers: Double?
    var maxUsers: Double?
    var users: Double?
    var extra: [String: JSONValue]

    /// 概要です。`summary` が無ければ `description` に落とします
    /// （Android 版 `hubEntrySummary` と同じ）。
    var summaryText: String {
        let trimmed = summary.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { return trimmed }
        return description.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// 写真 URL です。https でないものは表示しません。
    var iconURL: URL? {
        let trimmed = icon.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("https://") else { return nil }
        return URL(string: trimmed)
    }

    /// 写真が無い場合の頭文字プレースホルダ用です。
    var placeholderInitial: String {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? "?" : String(trimmed.prefix(1))
    }

    func supports(platform: String) -> Bool {
        platforms.contains { $0.lowercased() == platform.lowercased() }
    }

    /// 対応 OS に iOS が含まれるかどうかです
    /// （Android 版 `hubEntrySupportsAndroid` の読み替え）。
    var supportsIOS: Bool { supports(platform: "ios") }

    /// 監査済みかどうかです（`audit` が `verified` のときだけ true）。
    var auditVerified: Bool { audit == "verified" }

    var auditLabel: String { auditVerified ? "監査済み" : "未監査" }

    /// ウィジェットの公式／コミュニティ判定です。
    /// `origin` が無い旧レジストリでは、標準ウィジェットに対応する
    /// 掲載だけ公式として扱います（Android 版 `hubWidgetOfficial` と同じ）。
    var isOfficialWidget: Bool {
        if origin == "official" { return true }
        if origin == "community" { return false }
        switch id {
        case "widget-clock", "widget-calendar", "widget-memo",
             "widget-todo", "widget-stopwatch", "widget-timer",
             "widget-calculator", "widget-links", "widget-search",
             "widget-jugochou", "widget-senmoncho":
            return true
        default:
            return false
        }
    }

    var originLabel: String { isOfficialWidget ? "公式" : "コミュニティ" }

    /// 一覧表示用の「a / b」形式です。空なら「なし」です
    /// （Android 版 `jsonListText` と同じ）。
    static func listText(_ values: [String]) -> String {
        values.isEmpty ? "なし" : values.joined(separator: " / ")
    }

    var platformsText: String { HubEntry.listText(platforms) }
    var permissionsText: String { HubEntry.listText(permissions) }

    /// 名前・概要・説明のどれかに当たれば表示します（空白区切りは AND）。
    /// ウィジェットは区分（公式／コミュニティ）も検索対象です
    /// （Android 版 `hubEntryMatches` と同じ）。
    func matches(query: String) -> Bool {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return true }
        var fields = [name, summary, description]
        if category == .widget { fields.append(originLabel) }
        let haystack = fields.joined(separator: "\n").lowercased()
        return trimmed.lowercased()
            .split(whereSeparator: { $0.isWhitespace })
            .allSatisfy { haystack.contains($0) }
    }

    private static let knownKeys: Set<String> = [
        "id", "name", "category", "status", "summary", "description",
        "icon", "author", "version", "platforms", "audit", "origin",
        "download", "sha256", "permissions", "network", "networkHosts",
        "widgetType", "sizes", "defaultSize", "homepage", "url",
        "serverUrl", "capacity", "capacityUsers", "maxUsers", "users"]

    init(from decoder: Decoder) throws {
        let all = try decoder.container(keyedBy: DynamicCodingKey.self)
        func string(_ key: String, default fallback: String = "") throws -> String {
            guard all.contains(DynamicCodingKey(key)) else { return fallback }
            if let value = try? all.decodeIfPresent(
                String.self, forKey: DynamicCodingKey(key)) {
                return value ?? fallback
            }
            // 版番号などが数値で書かれている場合も文字列として受けます。
            let decodedNumber = try? all.decodeIfPresent(
                Double.self, forKey: DynamicCodingKey(key))
            if let number = decodedNumber ?? nil {
                return number == number.rounded()
                    ? String(Int64(number)) : String(number)
            }
            return fallback
        }
        func strings(_ key: String) throws -> [String] {
            guard all.contains(DynamicCodingKey(key)) else { return [] }
            return (try? all.decodeIfPresent(
                [String].self, forKey: DynamicCodingKey(key))) ?? []
        }
        func number(_ key: String) -> Double? {
            guard all.contains(DynamicCodingKey(key)) else { return nil }
            return (try? all.decodeIfPresent(
                Double.self, forKey: DynamicCodingKey(key))) ?? nil
        }
        id = try string("id")
        name = try string("name")
        category = HubCategory(rawValue: try string("category"))
        status = try string("status")
        summary = try string("summary")
        description = try string("description")
        icon = try string("icon")
        author = try string("author")
        version = try string("version")
        platforms = try strings("platforms")
        audit = try string("audit")
        origin = try string("origin")
        download = try string("download")
        sha256 = try string("sha256")
        permissions = try strings("permissions")
        network = try string("network")
        networkHosts = try strings("networkHosts")
        widgetType = try string("widgetType")
        sizes = try strings("sizes")
        defaultSize = try string("defaultSize")
        homepage = try string("homepage")
        url = try string("url")
        serverUrl = try string("serverUrl")
        capacity = try string("capacity")
        capacityUsers = number("capacityUsers")
        maxUsers = number("maxUsers")
        users = number("users")
        var extra: [String: JSONValue] = [:]
        for key in all.allKeys where !HubEntry.knownKeys.contains(key.stringValue) {
            extra[key.stringValue] = (try? all.decode(
                JSONValue.self, forKey: key)) ?? .null
        }
        self.extra = extra
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: DynamicCodingKey.self)
        for (key, value) in extra where !HubEntry.knownKeys.contains(key) {
            try container.encode(value, forKey: DynamicCodingKey(key))
        }
        func put(_ key: String, _ value: String) throws {
            if !value.isEmpty {
                try container.encode(value, forKey: DynamicCodingKey(key))
            }
        }
        try put("id", id)
        try put("name", name)
        try put("category", category.rawValue)
        try put("status", status)
        try put("summary", summary)
        try put("description", description)
        try put("icon", icon)
        try put("author", author)
        try put("version", version)
        if !platforms.isEmpty {
            try container.encode(platforms, forKey: DynamicCodingKey("platforms"))
        }
        try put("audit", audit)
        try put("origin", origin)
        try put("download", download)
        try put("sha256", sha256)
        if !permissions.isEmpty {
            try container.encode(
                permissions, forKey: DynamicCodingKey("permissions"))
        }
        try put("network", network)
        if !networkHosts.isEmpty {
            try container.encode(
                networkHosts, forKey: DynamicCodingKey("networkHosts"))
        }
        try put("widgetType", widgetType)
        if !sizes.isEmpty {
            try container.encode(sizes, forKey: DynamicCodingKey("sizes"))
        }
        try put("defaultSize", defaultSize)
        try put("homepage", homepage)
        try put("url", url)
        try put("serverUrl", serverUrl)
        try put("capacity", capacity)
        try container.encodeIfPresent(
            capacityUsers, forKey: DynamicCodingKey("capacityUsers"))
        try container.encodeIfPresent(
            maxUsers, forKey: DynamicCodingKey("maxUsers"))
        try container.encodeIfPresent(users, forKey: DynamicCodingKey("users"))
    }
}

/// Hub レジストリ全体です。
struct HubRegistry: Codable, Sendable {
    var entries: [HubEntry]

    init(entries: [HubEntry] = []) {
        self.entries = entries
    }

    private enum CodingKeys: String, CodingKey { case entries }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        entries = try container.decodeIfPresent(
            [HubEntry].self, forKey: .entries) ?? []
    }
}

/// Hub の同期サーバー候補です（Android 版 `SyncClient.Server` 相当）。
struct HubSyncServer: Codable, Identifiable, Hashable, Sendable {
    var id: String
    var name: String
    var url: String
    /// 容量に応じた重みです。不明な場合は 0 です。
    var weight: Double
}

/// Hub 取得まわりのエラーです。
enum HubClientError: Error, LocalizedError, Equatable {
    case notHTTPS
    case httpStatus(Int)
    case redirectedToNonHTTPS
    case tooLarge(maxBytes: Int)
    case invalidRegistry
    case invalidURL

    var errorDescription: String? {
        switch self {
        case .notHTTPS:
            return "httpsでないURLは取得しません"
        case .httpStatus(let status):
            return "HTTP \(status)"
        case .redirectedToNonHTTPS:
            return "httpsでない場所へ転送されました"
        case .tooLarge:
            return "ファイルが大きすぎます"
        case .invalidRegistry:
            return "Hub一覧の形式が不正です"
        case .invalidURL:
            return "URLが不正です"
        }
    }
}

/// Hub レジストリの取得と絞り込みを行います。
/// 通信は https のみで、サイズ上限を付けます（Android 版と同じ上限です）。
struct HubClient: Sendable {
    static let registryURLString =
        "https://paradox-browser.github.io/ParadoX-Hub/registry.json"
    /// レジストリの取得上限です（Android 版と同じ 1MB）。
    static let registryMaxBytes = 1024 * 1024

    var session: URLSession
    var registryURL: URL

    init(session: URLSession = .shared,
         registryURL: URL = URL(string: HubClient.registryURLString)!) {
        self.session = session
        self.registryURL = registryURL
    }

    /// https の URL から上限付きで取得します。
    /// 転送先が https でなくなった場合も失敗にします。
    func fetchHTTPSData(urlString: String, maxBytes: Int) async throws -> Data {
        guard urlString.hasPrefix("https://"),
              let url = URL(string: urlString) else {
            throw HubClientError.notHTTPS
        }
        return try await fetchHTTPSData(url: url, maxBytes: maxBytes)
    }

    func fetchHTTPSData(url: URL, maxBytes: Int) async throws -> Data {
        guard url.scheme?.lowercased() == "https" else {
            throw HubClientError.notHTTPS
        }
        var request = URLRequest(url: url)
        request.timeoutInterval = 20
        request.setValue("ParadoX iOS I1.0.0", forHTTPHeaderField: "User-Agent")
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw HubClientError.invalidRegistry
        }
        guard http.statusCode == 200 else {
            throw HubClientError.httpStatus(http.statusCode)
        }
        if let finalURL = http.url,
           finalURL.scheme?.lowercased() != "https" {
            throw HubClientError.redirectedToNonHTTPS
        }
        guard data.count <= maxBytes else {
            throw HubClientError.tooLarge(maxBytes: maxBytes)
        }
        return data
    }

    /// レジストリ全体を取得します。
    func fetchRegistry() async throws -> HubRegistry {
        let data = try await fetchHTTPSData(
            url: registryURL, maxBytes: HubClient.registryMaxBytes)
        return try HubClient.parseRegistry(data: data)
    }

    static func parseRegistry(data: Data) throws -> HubRegistry {
        do {
            return try JSONDecoder().decode(HubRegistry.self, from: data)
        } catch {
            throw HubClientError.invalidRegistry
        }
    }

    /// 指定分類の公開済み（`published`）掲載だけを取得します
    /// （Android 版 `fetchHubEntries` と同じ）。
    func fetchEntries(category: HubCategory) async throws -> [HubEntry] {
        let registry = try await fetchRegistry()
        return HubClient.publishedEntries(in: registry, category: category)
    }

    static func publishedEntries(in registry: HubRegistry,
                                 category: HubCategory) -> [HubEntry] {
        registry.entries.filter {
            $0.category == category && $0.status == "published"
        }
    }

    /// 検索語と対応 OS で絞り込みます。
    static func filter(_ entries: [HubEntry], query: String = "",
                       onlyIOSSupported: Bool = false) -> [HubEntry] {
        entries.filter {
            (!onlyIOSSupported || $0.supportsIOS) && $0.matches(query: query)
        }
    }

    /// ウィジェットの並びです。公式→コミュニティの順に分け、
    /// それぞれの中で名前順にします（Android 版 `sortHubWidgets` と同じ）。
    static func sortedWidgets(_ entries: [HubEntry]) -> [HubEntry] {
        entries.sorted { a, b in
            if a.isOfficialWidget != b.isOfficialWidget {
                return a.isOfficialWidget && !b.isOfficialWidget
            }
            let byName = a.name.compare(
                b.name, options: [], range: nil,
                locale: Locale(identifier: "ja_JP"))
            if byName != .orderedSame { return byName == .orderedAscending }
            return a.id < b.id
        }
    }

    /// 拡張機能の並びです。対応 OS に iOS を含むものを先に表示します
    /// （Android 版の並びの読み替え。同順位は元の順序を保ちます）。
    static func sortedExtensions(_ entries: [HubEntry]) -> [HubEntry] {
        entries.enumerated().sorted { a, b in
            if a.element.supportsIOS != b.element.supportsIOS {
                return a.element.supportsIOS && !b.element.supportsIOS
            }
            return a.offset < b.offset
        }.map(\.element)
    }

    // MARK: - 同期サーバー

    /// レジストリから同期サーバー候補を取り出します
    /// （Android 版 `SyncClient.parseSyncServers` と同じ判定です）。
    static func syncServers(in registry: HubRegistry) -> [HubSyncServer] {
        var out: [HubSyncServer] = []
        var seenURLs: Set<String> = []
        for entry in registry.entries {
            guard entry.category == .syncServer,
                  entry.status == "published" else { continue }
            guard entry.id.count <= 100,
                  entry.id.range(
                    of: "^[a-z0-9][a-z0-9-]*$",
                    options: .regularExpression) != nil else { continue }
            var rawURL = entry.homepage
            if rawURL.isEmpty { rawURL = entry.url }
            if rawURL.isEmpty { rawURL = entry.serverUrl }
            while rawURL.hasSuffix("/") { rawURL.removeLast() }
            guard let url = normalizedServerURL(rawURL) else { continue }
            var name = entry.name.trimmingCharacters(
                in: .whitespacesAndNewlines)
            if name.isEmpty { continue }
            if name.count > 200 { name = String(name.prefix(200)) }
            guard seenURLs.insert(url).inserted else { continue }
            out.append(HubSyncServer(
                id: entry.id, name: name, url: url,
                weight: syncServerWeight(entry)))
        }
        return out
    }

    func fetchSyncServers() async throws -> [HubSyncServer] {
        HubClient.syncServers(in: try await fetchRegistry())
    }

    /// 同期サーバー URL の正規化です。https 必須で、http は
    /// localhost 系だけ許します（Android 版と同じ）。
    static func normalizedServerURL(_ value: String) -> String? {
        var string = value.trimmingCharacters(in: .whitespacesAndNewlines)
        while string.hasSuffix("/") { string.removeLast() }
        guard let url = URL(string: string),
              let scheme = url.scheme?.lowercased(),
              let host = url.host, !host.isEmpty,
              url.user == nil, url.password == nil else { return nil }
        if scheme == "http" {
            guard host == "localhost" || host == "127.0.0.1" else {
                return nil
            }
        } else if scheme != "https" {
            return nil
        }
        return string
    }

    /// 容量申告から重みを取り出します（Android 版 `syncServerWeight` と同じ）。
    static func syncServerWeight(_ entry: HubEntry) -> Double {
        for value in [entry.capacityUsers, entry.maxUsers, entry.users] {
            if let value, value > 0, !value.isNaN { return value }
        }
        var capacity = entry.capacity
        if capacity.count > 200 { capacity = String(capacity.prefix(200)) }
        var best = 0.0
        let pattern = "(\\d[\\d,]*)\\s*(?:人|users?)"
        guard let regex = try? NSRegularExpression(
            pattern: pattern, options: [.caseInsensitive]) else { return 0 }
        let range = NSRange(capacity.startIndex..., in: capacity)
        for match in regex.matches(in: capacity, range: range) {
            guard match.numberOfRanges > 1,
                  let matchRange = Range(match.range(at: 1), in: capacity)
            else { continue }
            let digits = capacity[matchRange]
                .replacingOccurrences(of: ",", with: "")
            if let value = Double(digits) { best = max(best, value) }
        }
        return best
    }

    /// 容量に応じた重み付き抽選で候補順を作ります
    /// （Android 版 `orderSyncServers` と同じ）。
    static func orderedSyncServers(
        _ servers: [HubSyncServer],
        random: () -> Double = { Double.random(in: 0..<1) }
    ) -> [HubSyncServer] {
        var pool = servers
        let known = pool.map(\.weight).filter { $0 > 0 }
        let fallback = known.isEmpty
            ? 1 : known.reduce(0, +) / Double(known.count)
        var out: [HubSyncServer] = []
        while !pool.isEmpty {
            let total = pool.reduce(0) { $0 + ($1.weight > 0 ? $1.weight : fallback) }
            var pick = random() * total
            var index = pool.count - 1
            for (i, server) in pool.enumerated() {
                pick -= server.weight > 0 ? server.weight : fallback
                if pick < 0 {
                    index = i
                    break
                }
            }
            out.append(pool.remove(at: index))
        }
        return out
    }
}
