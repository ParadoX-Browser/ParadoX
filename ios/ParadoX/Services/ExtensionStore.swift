import Compression
import CryptoKit
import Foundation
import WebKit

// 軽量な ParadoX 向け拡張機能の基盤です。Chrome 拡張の完全互換は
// 目指さず、popup／options ページの表示（window.paradox 橋＋
// chrome.storage.local は ExtensionBridge.swift）と content script
// 相当（対象サイトへの JS／CSS 注入）が成立する範囲を扱います。
// document_start は WKUserScript（atDocumentStart、ページ文脈＝
// MAIN ワールド相当）で、document_end／document_idle は
// didFinish での evaluateJavaScript で注入します。
// background／service worker、通信遮断（declarativeNetRequest 等）、
// chrome.storage.local 以外の chrome.* API は未対応で、確認画面用の
// 警告として明示します。判定と上限は Android 版に合わせます。
// インストール済み拡張とその保存データは端末内のみで、同期しません。

/// 拡張機能まわりのエラーです。未対応範囲はここで正直に返します。
enum ExtensionStoreError: Error, LocalizedError, Equatable {
    case blocked(String)
    case hashMismatch
    case invalidExtensionID
    case invalidManifest(String)
    case unsupportedZip(String)
    case unsafePath(String)
    case tooLarge(String)
    case notInstalled(String)
    case disabled(String)
    case noPage(String)

    var errorDescription: String? {
        switch self {
        case .blocked(let reason): return reason
        case .hashMismatch:
            return "zipのハッシュが一致しません。中止しました"
        case .invalidExtensionID: return "拡張機能IDが不正です"
        case .invalidManifest(let reason): return reason
        case .unsupportedZip(let reason): return reason
        case .unsafePath: return "不正なファイル名を含みます"
        case .tooLarge(let reason): return reason
        case .notInstalled: return "インストールされていません"
        case .disabled: return "無効になっている拡張機能です"
        case .noPage: return "表示できるページがありません"
        }
    }
}

/// zip アーカイブの読み取りです。外部依存なしで、無圧縮（stored）と
/// DEFLATE（方式 8、Apple 標準の Compression フレームワーク）だけを
/// 扱います。zip64、暗号化、その他の圧縮方式は未対応として返します。
struct ZipArchive {
    struct Entry: Hashable, Sendable {
        var name: String
        var method: UInt16
        var compressedSize: Int
        var uncompressedSize: Int
        var localHeaderOffset: Int
        var isDirectory: Bool { name.hasSuffix("/") }
    }

    let entries: [Entry]
    private let data: Data

    /// Android 版と同じ上限です。
    static let maxEntryCount = 2000
    static let maxTotalUncompressedBytes = 64 * 1024 * 1024

    init(data: Data) throws {
        self.data = data
        self.entries = try ZipArchive.readCentralDirectory(data: data)
    }

    private static func readCentralDirectory(data: Data) throws -> [Entry] {
        let bytes = [UInt8](data)
        guard bytes.count >= 22 else {
            throw ExtensionStoreError.unsupportedZip("zipの形式ではありません")
        }
        // 終端レコード（EOCD）を末尾から探します。コメントは最大 64KB です。
        var eocdOffset: Int?
        let searchStart = max(0, bytes.count - 22 - 65536)
        var offset = bytes.count - 22
        while offset >= searchStart {
            if bytes[offset] == 0x50, bytes[offset + 1] == 0x4B,
               bytes[offset + 2] == 0x05, bytes[offset + 3] == 0x06 {
                eocdOffset = offset
                break
            }
            offset -= 1
        }
        guard let eocd = eocdOffset else {
            throw ExtensionStoreError.unsupportedZip("zipの形式ではありません")
        }
        func u16(_ at: Int) throws -> Int {
            guard at + 2 <= bytes.count else {
                throw ExtensionStoreError.unsupportedZip("zipが壊れています")
            }
            return Int(bytes[at]) | (Int(bytes[at + 1]) << 8)
        }
        func u32(_ at: Int) throws -> Int {
            guard at + 4 <= bytes.count else {
                throw ExtensionStoreError.unsupportedZip("zipが壊れています")
            }
            return Int(bytes[at]) | (Int(bytes[at + 1]) << 8)
                | (Int(bytes[at + 2]) << 16) | (Int(bytes[at + 3]) << 24)
        }
        let count = try u16(eocd + 10)
        let directoryOffset = try u32(eocd + 16)
        if count == 0xFFFF || directoryOffset == 0xFFFF_FFFF {
            throw ExtensionStoreError.unsupportedZip(
                "zip64形式は未対応です")
        }
        guard count <= maxEntryCount else {
            throw ExtensionStoreError.tooLarge("ファイル数が多すぎます")
        }
        var entries: [Entry] = []
        var cursor = directoryOffset
        var totalUncompressed = 0
        for _ in 0..<count {
            guard try u32(cursor) == 0x0201_4B50 else {
                throw ExtensionStoreError.unsupportedZip("zipが壊れています")
            }
            let flags = try u16(cursor + 8)
            if flags & 0x0001 != 0 {
                throw ExtensionStoreError.unsupportedZip(
                    "暗号化されたzipは未対応です")
            }
            let method = UInt16(try u16(cursor + 10))
            let compressedSize = try u32(cursor + 20)
            let uncompressedSize = try u32(cursor + 24)
            let nameLength = try u16(cursor + 28)
            let extraLength = try u16(cursor + 30)
            let commentLength = try u16(cursor + 32)
            let localHeaderOffset = try u32(cursor + 42)
            if compressedSize == 0xFFFF_FFFF
                || uncompressedSize == 0xFFFF_FFFF
                || localHeaderOffset == 0xFFFF_FFFF {
                throw ExtensionStoreError.unsupportedZip(
                    "zip64形式は未対応です")
            }
            let nameStart = cursor + 46
            guard nameStart + nameLength <= bytes.count else {
                throw ExtensionStoreError.unsupportedZip("zipが壊れています")
            }
            let name = String(
                decoding: bytes[nameStart..<(nameStart + nameLength)],
                as: UTF8.self).replacingOccurrences(of: "\\", with: "/")
            totalUncompressed += uncompressedSize
            guard totalUncompressed <= maxTotalUncompressedBytes else {
                throw ExtensionStoreError.tooLarge("展開後が大きすぎます")
            }
            entries.append(Entry(
                name: name, method: method,
                compressedSize: compressedSize,
                uncompressedSize: uncompressedSize,
                localHeaderOffset: localHeaderOffset))
            cursor = nameStart + nameLength + extraLength + commentLength
        }
        return entries
    }

    func entry(named name: String) -> Entry? {
        entries.first { $0.name == name }
    }

    /// 1 ファイル分を展開して返します。
    func data(for entry: Entry) throws -> Data {
        let bytes = [UInt8](data)
        let offset = entry.localHeaderOffset
        guard offset + 30 <= bytes.count,
              bytes[offset] == 0x50, bytes[offset + 1] == 0x4B,
              bytes[offset + 2] == 0x03, bytes[offset + 3] == 0x04 else {
            throw ExtensionStoreError.unsupportedZip("zipが壊れています")
        }
        let nameLength = Int(bytes[offset + 26])
            | (Int(bytes[offset + 27]) << 8)
        let extraLength = Int(bytes[offset + 28])
            | (Int(bytes[offset + 29]) << 8)
        let start = offset + 30 + nameLength + extraLength
        let end = start + entry.compressedSize
        guard start >= 0, end <= bytes.count else {
            throw ExtensionStoreError.unsupportedZip("zipが壊れています")
        }
        let compressed = Data(bytes[start..<end])
        switch entry.method {
        case 0:
            guard compressed.count == entry.uncompressedSize else {
                throw ExtensionStoreError.unsupportedZip("zipが壊れています")
            }
            return compressed
        case 8:
            return try ZipArchive.inflate(
                compressed, expectedSize: entry.uncompressedSize)
        default:
            throw ExtensionStoreError.unsupportedZip(
                "未対応の圧縮方式です（方式 \(entry.method)）")
        }
    }

    /// DEFLATE を展開します。Apple 標準の Compression の
    /// `COMPRESSION_ZLIB` は生の DEFLATE ストリームを扱います。
    private static func inflate(_ compressed: Data,
                                expectedSize: Int) throws -> Data {
        if expectedSize == 0 { return Data() }
        guard !compressed.isEmpty else {
            throw ExtensionStoreError.unsupportedZip(
                "zipの展開に失敗しました")
        }
        var output = Data(count: expectedSize)
        let written = output.withUnsafeMutableBytes { destination in
            compressed.withUnsafeBytes { source in
                compression_decode_buffer(
                    destination.baseAddress!.assumingMemoryBound(
                        to: UInt8.self),
                    expectedSize,
                    source.baseAddress!.assumingMemoryBound(to: UInt8.self),
                    compressed.count, nil, COMPRESSION_ZLIB)
            }
        }
        guard written == expectedSize else {
            throw ExtensionStoreError.unsupportedZip(
                "zipの展開に失敗しました")
        }
        return output
    }
}

/// manifest.json の要約です。確認画面とインストールの両方で使います。
struct ExtensionManifest: Hashable, Sendable {
    var name: String
    var version: String
    var description: String
    var manifestVersion: Int
    var permissions: [String]
    var optionalPermissions: [String]
    var hostPermissions: [String]
    var optionalHostPermissions: [String]
    var contentScripts: [ExtensionContentScript]
    /// `paradox.library_tags` 宣言です。無ければ nil です。
    var libraryTags: ExtensionLibraryTags?
    var popup: String
    var options: String
    /// ロゴ画像の相対パスです（icons／default_icon の最大サイズ）。
    var icon: String
    var hasBackground: Bool
    /// manifest 全体です。未知項目も保持します。
    var raw: [String: JSONValue]

    /// manifest.json の中身から作ります。Android 版と同じ検証です
    /// （manifest_version は 2／3、name と version が必須）。
    init(data: Data) throws {
        guard data.count <= 256 * 1024 else {
            throw ExtensionStoreError.tooLarge(
                "manifest.jsonが大きすぎます")
        }
        var text = String(decoding: data, as: UTF8.self)
        text = text.replacingOccurrences(of: "\u{FEFF}", with: "")
        let object: [String: JSONValue]
        do {
            object = try JSONDecoder().decode(
                [String: JSONValue].self, from: Data(text.utf8))
        } catch {
            throw ExtensionStoreError.invalidManifest(
                "manifest.jsonを読めませんでした")
        }
        raw = object
        manifestVersion = Int(object["manifest_version"]?.numberValue ?? 0)
        guard manifestVersion == 2 || manifestVersion == 3 else {
            throw ExtensionStoreError.invalidManifest(
                "対応していないmanifest_versionです: \(manifestVersion)")
        }
        name = object["name"]?.stringValue ?? ""
        version = object["version"]?.stringValue ?? ""
        guard !name.isEmpty, !version.isEmpty else {
            throw ExtensionStoreError.invalidManifest(
                "manifest.jsonにname／versionがありません")
        }
        description = object["description"]?.stringValue ?? ""
        permissions = object["permissions"]?.stringArrayValue ?? []
        optionalPermissions =
            object["optional_permissions"]?.stringArrayValue ?? []
        hostPermissions = object["host_permissions"]?.stringArrayValue ?? []
        optionalHostPermissions =
            object["optional_host_permissions"]?.stringArrayValue ?? []
        if let scripts = object["content_scripts"]?.arrayValue {
            contentScripts = scripts.compactMap { value in
                guard let data = try? JSONEncoder().encode(value) else {
                    return nil
                }
                return try? JSONDecoder().decode(
                    ExtensionContentScript.self, from: data)
            }
        } else {
            contentScripts = []
        }
        if let tags = object["paradox"]?.objectValue?["library_tags"]?
            .objectValue {
            libraryTags = ExtensionLibraryTags(
                matches: tags["matches"]?.stringArrayValue ?? [],
                js: tags["js"]?.stringValue ?? "")
        } else {
            libraryTags = nil
        }
        let action = object["action"]?.objectValue
            ?? object["browser_action"]?.objectValue
        popup = action?["default_popup"]?.stringValue ?? ""
        var options = object["options_page"]?.stringValue ?? ""
        if options.isEmpty {
            options = object["options_ui"]?.objectValue?["page"]?
                .stringValue ?? ""
        }
        self.options = options
        icon = ExtensionManifest.pickIcon(object: object)
        hasBackground = object["background"] != nil
    }

    /// icons／action.default_icon から一番大きいロゴを選びます。
    /// 文字列 1 件の形も受けます。
    static func pickIcon(object: [String: JSONValue]) -> String {
        func pick(_ value: JSONValue?) -> String {
            if let path = value?.stringValue { return path }
            guard let sizes = value?.objectValue else { return "" }
            let best = sizes.max {
                (Int($0.key) ?? 0) < (Int($1.key) ?? 0)
            }
            return best?.value.stringValue ?? ""
        }
        let fromIcons = pick(object["icons"])
        if !fromIcons.isEmpty { return fromIcons }
        let action = object["action"]?.objectValue
            ?? object["browser_action"]?.objectValue
        return pick(action?["default_icon"])
    }
}

/// 追加前確認画面用の要約です（Android 版 `extManifestSummary` 相当）。
struct ExtensionPermissionSummary: Hashable, Sendable {
    /// 権限の表示ラベルです。
    var permissions: [String]
    /// 対象サイトです。
    var sites: [String]
    /// この端末では未対応の機能の警告です。
    var warnings: [String]
}

/// ダウンロードと検証を済ませ、確認待ちのインストールです。
/// 確認画面で許可されたら `ExtensionStore.install(prepared:)` へ渡します。
struct PreparedExtensionInstall: Sendable {
    var entry: HubEntry
    var manifest: ExtensionManifest
    var summary: ExtensionPermissionSummary
    /// registry のハッシュと照合できたかどうかです。
    /// ハッシュが無い掲載では false のまま進めます。
    var hashVerified: Bool
    var zipData: Data
}

/// popup／options ページを WKWebView で開くための情報です。
/// `webView.loadFileURL(fileURL, allowingReadAccessTo: readAccessURL)`
/// の形で使ってください。
struct ExtensionPage: Hashable, Sendable {
    var extensionID: String
    var relativePath: String
    var fileURL: URL
    /// 拡張機能フォルダです。相対参照の読み込み範囲になります。
    var readAccessURL: URL
}

/// content script 1 ファイル分の注入内容です。
struct ExtensionScriptInjection: Hashable, Sendable {
    var extensionID: String
    var relativePath: String
    /// そのまま `evaluateJavaScript` へ渡せる形です
    /// （Android 版と同じく即時関数で包みます）。
    var javaScript: String
}

/// 拡張機能の保存・インストール・参照を行います。
@MainActor
final class ExtensionStore: ObservableObject {
    @Published private(set) var installed: [InstalledExtension] = []

    /// インストール／削除／有効・無効が変わったときの通知です。
    /// BrowserStore が既存タブの WebView へ document_start 用
    /// ユーザースクリプトを貼り直すために使います（WebView 生成時に
    /// 固定したままだと古い拡張が残るため）。
    var onInstalledChanged: (@MainActor () -> Void)?

    /// 拡張機能フォルダの親です。配下に id ごとのフォルダと
    /// 一覧ファイル `extensions.json` を持ちます。
    let rootDirectory: URL
    private let hubClient: HubClient

    /// zip の取得上限です（Android 版と同じ 16MB）。
    static let maxZipBytes = 16 * 1024 * 1024
    /// content script 1 ファイルの上限です（Android 版と同じ 1MB）。
    static let maxContentScriptBytes = 1024 * 1024

    /// この端末では未対応の機能です。確認画面に明示してください。
    static let unsupportedFeatures: [String] = [
        "バックグラウンド実行（background／service worker）",
        "通信の遮断・書き換え（declarativeNetRequest等）",
        "chrome.* API（storage.local以外）",
    ]

    /// 権限の表示ラベルです（Android 版 `EXT_PERMISSION_LABELS` と同じ）。
    static let permissionLabels: [String: String] = [
        "paradoxRead": "ParadoXのツリー・タブ・セクションの読み取り",
        "paradoxWrite": "ParadoXのツリー移動・タブ・セクションの操作",
        "paradoxLibrary": "ParadoXの書庫の読み取り",
        "paradoxBookmarks": "ParadoXのブックマークの読み取り",
        "paradoxDownloads": "ParadoXのダウンロードの読み取り",
        "paradoxLibraryTags": "書庫保存時にタグをメモへ追記",
        "storage": "拡張機能のデータ保存",
        "activeTab": "現在のタブへのアクセス",
        "declarativeNetRequest": "通信の遮断・書き換え",
        "webRequestBlocking": "通信の遮断・書き換え",
        "webRequest": "通信の監視",
        "cookies": "Cookieの読み書き",
        "tabs": "タブ一覧・URLの読み取り",
        "history": "閲覧履歴の読み書き",
        "bookmarks": "ブックマークの読み書き",
        "downloads": "ダウンロードの管理",
        "notifications": "通知の表示",
        "scripting": "ページへのスクリプト注入",
        "alarms": "タイマー（alarms）",
        "background": "バックグラウンド実行",
    ]

    /// 未対応として警告する権限です（Android 版と同じ集合）。
    static let unsupportedPermissions: Set<String> = [
        "declarativeNetRequest", "declarativeNetRequestWithHostAccess",
        "declarativeNetRequestFeedback", "webRequestBlocking",
        "webRequest", "debugger", "nativeMessaging", "proxy",
        "vpnProvider", "pageCapture", "tabCapture",
        "desktopCapture", "browsingData", "history",
        "bookmarks", "downloads", "notifications", "cookies",
        "tabs", "scripting", "alarms", "contextMenus",
        "offscreen", "sidePanel", "identity", "management",
    ]

    init(rootDirectory: URL? = nil, hubClient: HubClient = HubClient()) {
        if let rootDirectory {
            self.rootDirectory = rootDirectory
        } else {
            let base = FileManager.default.urls(
                for: .applicationSupportDirectory, in: .userDomainMask)[0]
            self.rootDirectory = base
                .appendingPathComponent("ParadoX", isDirectory: true)
                .appendingPathComponent("Extensions", isDirectory: true)
        }
        self.hubClient = hubClient
        load()
    }

    private var indexFileURL: URL {
        rootDirectory.appendingPathComponent("extensions.json")
    }

    func load() {
        guard let data = try? Data(contentsOf: indexFileURL),
              let decoded = try? JSONDecoder().decode(
                [InstalledExtension].self, from: data) else {
            installed = []
            return
        }
        installed = decoded
    }

    private func save() throws {
        try FileManager.default.createDirectory(
            at: rootDirectory, withIntermediateDirectories: true)
        let data = try JSONEncoder().encode(installed)
        try data.write(to: indexFileURL, options: [.atomic])
    }

    func `extension`(id: String) -> InstalledExtension? {
        installed.first { $0.id == id }
    }

    func isInstalled(id: String) -> Bool {
        `extension`(id: id) != nil
    }

    /// 版数の比較です（PC 版 hub.js `compareVersions` と同じ）。
    nonisolated static func compareVersions(_ a: String, _ b: String) -> Int {
        func parts(_ value: String) -> [Int] {
            value.split(separator: ".").map {
                Int($0.prefix { $0.isNumber }) ?? 0
            }
        }
        let pa = parts(a), pb = parts(b)
        for index in 0..<max(pa.count, pb.count) {
            let diff = (index < pa.count ? pa[index] : 0)
                - (index < pb.count ? pb[index] : 0)
            if diff != 0 { return diff > 0 ? 1 : -1 }
        }
        return 0
    }

    /// Hub の版がインストール済みより新しい場合、その版数を返します
    /// （PC 版の state === 'update' 相当）。
    func availableUpdate(entry: HubEntry) -> String? {
        guard let current = `extension`(id: entry.id),
              !entry.version.isEmpty,
              ExtensionStore.compareVersions(
                entry.version, current.version) > 0 else { return nil }
        return entry.version
    }

    func extensionDirectory(id: String) -> URL {
        rootDirectory.appendingPathComponent(id, isDirectory: true)
    }

    /// 拡張機能の保存データ（chrome.storage.local 相当）の置き場所です。
    /// 削除時は一緒に消します（Android 版の `extStorage-<id>` 相当）。
    func storageFileURL(id: String) -> URL {
        rootDirectory
            .appendingPathComponent("Storage", isDirectory: true)
            .appendingPathComponent("\(id).json")
    }

    // MARK: - 確認画面用の要約

    static func isHostPattern(_ value: String) -> Bool {
        if value == "<all_urls>" { return true }
        return value.range(
            of: "^[a-zA-Z*][a-zA-Z0-9+.*-]*://.*",
            options: .regularExpression) != nil
    }

    static func permissionLabel(_ name: String) -> String {
        guard let label = permissionLabels[name] else { return name }
        return "\(label)（\(name)）"
    }

    /// manifest から確認画面用の要約を作ります
    /// （Android 版 `extManifestSummary` と同じ）。
    static func permissionSummary(
        manifest: ExtensionManifest) -> ExtensionPermissionSummary {
        var permissions: [String] = []
        var sites: [String] = []
        var warnings: [String] = []
        func collect(_ values: [String], optional: Bool) {
            for value in values where !value.isEmpty {
                if isHostPattern(value) {
                    let site = (value == "<all_urls>" || value == "*://*/*")
                        ? "すべてのサイト" : value
                    if !sites.contains(site) { sites.append(site) }
                } else {
                    let label = permissionLabel(value)
                        + (optional ? "（任意・許可されません）" : "")
                    if !permissions.contains(label) {
                        permissions.append(label)
                    }
                    if unsupportedPermissions.contains(value) {
                        let warning = permissionLabel(value)
                            + "はこの端末では未対応です"
                        if !warnings.contains(warning) {
                            warnings.append(warning)
                        }
                    }
                }
            }
        }
        collect(manifest.permissions, optional: false)
        collect(manifest.optionalPermissions, optional: true)
        collect(manifest.hostPermissions, optional: false)
        collect(manifest.optionalHostPermissions, optional: true)
        for script in manifest.contentScripts {
            collect(script.matches, optional: false)
        }
        if let libraryTags = manifest.libraryTags {
            collect(libraryTags.matches, optional: false)
        }
        if manifest.hasBackground {
            warnings.append(
                "バックグラウンド実行（background／service worker）"
                    + "はこの端末では未対応です")
        }
        return ExtensionPermissionSummary(
            permissions: permissions, sites: sites, warnings: warnings)
    }

    /// インストールできない理由です。できる場合は nil です。
    /// ハッシュが無い掲載は、照合なしとして確認画面で明示した上で
    /// 進められる形にしています（Android 版はハッシュ必須です）。
    static func blockReason(entry: HubEntry) -> String? {
        if !entry.supportsIOS {
            return "対応OSにiOSが含まれていないため、この端末では未対応です"
        }
        if !entry.download.hasPrefix("https://") {
            return "取得先が無いためインストールできません"
        }
        return nil
    }

    // MARK: - インストール

    /// zip を取得し、ハッシュ照合と manifest 解析まで行って
    /// 確認待ちの状態にします。まだ端末へは書き込みません。
    func prepareInstall(entry: HubEntry) async throws
        -> PreparedExtensionInstall {
        if let reason = ExtensionStore.blockReason(entry: entry) {
            throw ExtensionStoreError.blocked(reason)
        }
        let zipData = try await hubClient.fetchHTTPSData(
            urlString: entry.download, maxBytes: ExtensionStore.maxZipBytes)
        return try prepareInstall(entry: entry, zipData: zipData)
    }

    /// 取得済み zip から確認待ちの状態を作ります。
    func prepareInstall(entry: HubEntry, zipData: Data) throws
        -> PreparedExtensionInstall {
        var hashVerified = false
        if !entry.sha256.isEmpty {
            let digest = SHA256.hash(data: zipData)
                .map { String(format: "%02x", $0) }.joined()
            guard digest.lowercased() == entry.sha256.lowercased() else {
                throw ExtensionStoreError.hashMismatch
            }
            hashVerified = true
        }
        let archive = try ZipArchive(data: zipData)
        guard let manifestEntry = archive.entry(named: "manifest.json") else {
            throw ExtensionStoreError.invalidManifest(
                "manifest.jsonが見つかりません")
        }
        let manifest = try ExtensionManifest(
            data: archive.data(for: manifestEntry))
        return PreparedExtensionInstall(
            entry: entry, manifest: manifest,
            summary: ExtensionStore.permissionSummary(manifest: manifest),
            hashVerified: hashVerified, zipData: zipData)
    }

    /// 確認済みのインストールを実行します。展開は一時フォルダへ行い、
    /// 成功してから差し替えます（Android 版と同じ）。
    @discardableResult
    func install(prepared: PreparedExtensionInstall) throws
        -> InstalledExtension {
        let id = prepared.entry.id
        guard id.range(of: "^[a-z0-9][a-z0-9-]*$",
                       options: .regularExpression) != nil else {
            throw ExtensionStoreError.invalidExtensionID
        }
        let archive = try ZipArchive(data: prepared.zipData)
        let fileManager = FileManager.default
        try fileManager.createDirectory(
            at: rootDirectory, withIntermediateDirectories: true)
        let temporary = rootDirectory.appendingPathComponent(
            id + ".tmp", isDirectory: true)
        try? fileManager.removeItem(at: temporary)
        try fileManager.createDirectory(
            at: temporary, withIntermediateDirectories: true)
        do {
            for entry in archive.entries {
                let name = entry.name
                guard ExtensionStore.isSafeArchivePath(name) else {
                    throw ExtensionStoreError.unsafePath(name)
                }
                let destination = temporary.appendingPathComponent(name)
                if entry.isDirectory {
                    try fileManager.createDirectory(
                        at: destination, withIntermediateDirectories: true)
                    continue
                }
                try fileManager.createDirectory(
                    at: destination.deletingLastPathComponent(),
                    withIntermediateDirectories: true)
                try archive.data(for: entry).write(
                    to: destination, options: [.atomic])
            }
        } catch {
            try? fileManager.removeItem(at: temporary)
            throw error
        }
        let directory = extensionDirectory(id: id)
        try? fileManager.removeItem(at: directory)
        try fileManager.moveItem(at: temporary, to: directory)

        let manifest = prepared.manifest
        let ext = InstalledExtension(
            id: id, name: manifest.name, version: manifest.version,
            description: manifest.description,
            permissions: manifest.permissions,
            hostPermissions: manifest.hostPermissions,
            contentScripts: manifest.contentScripts,
            libraryTags: manifest.libraryTags.flatMap { tags in
                ExtensionStore.isSafeExtensionPath(tags.js) ? tags : nil
            },
            popup: ExtensionStore.isSafeExtensionPath(manifest.popup)
                ? manifest.popup : "",
            options: ExtensionStore.isSafeExtensionPath(manifest.options)
                ? manifest.options : "",
            icon: ExtensionStore.isSafeExtensionPath(manifest.icon)
                ? manifest.icon : "",
            // 更新時は有効・無効を引き継ぎます。保存データ
            // （chrome.storage.local 相当）も別置きなので残ります。
            enabled: `extension`(id: id)?.enabled ?? true,
            source: "hub",
            sha256: prepared.entry.sha256)
        installed.removeAll { $0.id == id }
        installed.append(ext)
        try save()
        onInstalledChanged?()
        return ext
    }

    /// 確認を挟まずにインストールします。未監査の警告と権限確認は
    /// 呼び出し側で済ませてください。
    @discardableResult
    func install(entry: HubEntry) async throws -> InstalledExtension {
        try install(prepared: try await prepareInstall(entry: entry))
    }

    /// 拡張機能と保存データを削除します。
    func uninstall(id: String) throws {
        guard isInstalled(id: id) else {
            throw ExtensionStoreError.notInstalled(id)
        }
        try? FileManager.default.removeItem(
            at: extensionDirectory(id: id))
        try? FileManager.default.removeItem(at: storageFileURL(id: id))
        installed.removeAll { $0.id == id }
        try save()
        onInstalledChanged?()
    }

    func setEnabled(id: String, enabled: Bool) throws {
        guard let index = installed.firstIndex(where: { $0.id == id })
        else {
            throw ExtensionStoreError.notInstalled(id)
        }
        installed[index].enabled = enabled
        try save()
        onInstalledChanged?()
    }

    /// zip 内パスの安全性です。絶対パスと親参照を弾きます
    /// （Android 版の展開時判定と同じ）。
    static func isSafeArchivePath(_ path: String) -> Bool {
        !path.hasPrefix("/") && !path.contains("../") && path != ".."
            && !path.hasSuffix("/..")
    }

    /// popup／options／content script の相対パスの安全性です
    /// （Android 版 `isSafeExtPath` と同じ）。
    static func isSafeExtensionPath(_ path: String) -> Bool {
        !path.isEmpty && !path.hasPrefix("/") && !path.contains("..")
            && !path.contains(":")
    }

    // MARK: - ページと content script

    /// 拡張機能フォルダ内のファイル URL です。
    /// 安全でないパスや存在しないファイルでは nil を返します。
    func fileURL(id: String, relativePath: String) -> URL? {
        guard ExtensionStore.isSafeExtensionPath(relativePath) else {
            return nil
        }
        let url = extensionDirectory(id: id)
            .appendingPathComponent(relativePath)
        guard FileManager.default.fileExists(atPath: url.path) else {
            return nil
        }
        return url
    }

    /// popup ページです。無い場合や無効な場合はエラーを返します。
    func popupPage(id: String) throws -> ExtensionPage {
        try page(id: id, relativePath: `extension`(id: id)?.popup)
    }

    /// 設定ページです。無い場合や無効な場合はエラーを返します。
    func optionsPage(id: String) throws -> ExtensionPage {
        try page(id: id, relativePath: `extension`(id: id)?.options)
    }

    private func page(id: String, relativePath: String?) throws
        -> ExtensionPage {
        guard let ext = `extension`(id: id) else {
            throw ExtensionStoreError.notInstalled(id)
        }
        guard ext.enabled else {
            throw ExtensionStoreError.disabled(id)
        }
        guard let relativePath, !relativePath.isEmpty,
              let fileURL = fileURL(id: id, relativePath: relativePath)
        else {
            throw ExtensionStoreError.noPage(id)
        }
        return ExtensionPage(
            extensionID: id, relativePath: relativePath,
            fileURL: fileURL, readAccessURL: extensionDirectory(id: id))
    }

    /// 対象 URL に一致する content script の JS です。
    /// 無効な拡張機能は除きます。`documentStart` が true のときは
    /// `run_at: document_start` のものだけを返します
    /// （Android 版 `injectContentScripts` と同じ切り分けです）。
    /// ページ文脈で実行されるため、window.paradox や
    /// chrome.storage は渡さない前提です。
    func contentScriptInjections(for url: URL,
                                 documentStart: Bool)
        -> [ExtensionScriptInjection] {
        var out: [ExtensionScriptInjection] = []
        for ext in installed where ext.enabled {
            for script in ext.contentScripts {
                guard script.isDocumentStart == documentStart else {
                    continue
                }
                guard script.matches.contains(where: {
                    ExtensionStore.matchPatternMatches(
                        pattern: $0, url: url)
                }) else { continue }
                for path in script.js {
                    guard let fileURL = fileURL(
                        id: ext.id, relativePath: path),
                          let data = try? Data(contentsOf: fileURL),
                          data.count
                            <= ExtensionStore.maxContentScriptBytes,
                          let code = String(
                            data: data, encoding: .utf8)
                    else { continue }
                    out.append(ExtensionScriptInjection(
                        extensionID: ext.id, relativePath: path,
                        javaScript: "(function(){\n" + code + "\n})();"))
                }
            }
        }
        return out
    }

    /// 対象 URL に一致する content script の CSS です。
    /// document_end／document_idle 分は didFinish で style 要素を
    /// 作って注入し、document_start 分は WKUserScript 側で扱います。
    func contentStyles(for url: URL, documentStart: Bool) -> [String] {
        var out: [String] = []
        for ext in installed where ext.enabled {
            for script in ext.contentScripts {
                guard script.isDocumentStart == documentStart else {
                    continue
                }
                guard script.matches.contains(where: {
                    ExtensionStore.matchPatternMatches(
                        pattern: $0, url: url)
                }) else { continue }
                for path in script.css {
                    guard let fileURL = fileURL(
                        id: ext.id, relativePath: path),
                          let data = try? Data(contentsOf: fileURL),
                          data.count
                            <= ExtensionStore.maxContentScriptBytes,
                          let css = String(data: data, encoding: .utf8)
                    else { continue }
                    out.append(css)
                }
            }
        }
        return out
    }

    // MARK: - document_start 注入（WKUserScript）

    /// 文字列を JS の文字列リテラルにします（JSON 形式）。
    static func jsStringLiteral(_ value: String) -> String {
        guard let data = try? JSONSerialization.data(
            withJSONObject: [value]),
              let text = String(data: data, encoding: .utf8),
              text.count >= 2 else { return "\"\"" }
        return String(text.dropFirst().dropLast())
    }

    /// match pattern 1 件を、ページ側で評価する JS の真偽式にします。
    /// 判定は `matchPatternMatches` と同じ意味です（scheme／host／
    /// path のみ。クエリは見ません）。不正な pattern は `false` です。
    static func matchPatternJSCondition(pattern: String) -> String {
        if pattern == "<all_urls>" {
            return "(__pxScheme==='http'||__pxScheme==='https')"
        }
        let regex = "^([a-z*]+)://([^/]+)(/.*)$"
        guard let expression = try? NSRegularExpression(pattern: regex),
              let match = expression.firstMatch(
                in: pattern,
                range: NSRange(pattern.startIndex..., in: pattern)),
              match.numberOfRanges == 4,
              let schemeRange = Range(match.range(at: 1), in: pattern),
              let hostRange = Range(match.range(at: 2), in: pattern),
              let pathRange = Range(match.range(at: 3), in: pattern)
        else { return "false" }
        let schemePattern = String(pattern[schemeRange])
        let schemeCondition = schemePattern == "*"
            ? "(__pxScheme==='http'||__pxScheme==='https')"
            : "__pxScheme===\(jsStringLiteral(schemePattern))"
        let hostPattern = String(pattern[hostRange]).lowercased()
        let hostCondition: String
        if hostPattern == "*" {
            hostCondition = "true"
        } else if hostPattern.hasPrefix("*.") {
            let suffix = String(hostPattern.dropFirst(2))
            hostCondition = "(__pxHost===\(jsStringLiteral(suffix))"
                + "||__pxHost.endsWith(\(jsStringLiteral("." + suffix))))"
        } else {
            hostCondition = "__pxHost===\(jsStringLiteral(hostPattern))"
        }
        let pathPattern = String(pattern[pathRange])
        let pathRegex = "^" + NSRegularExpression.escapedPattern(
            for: pathPattern).replacingOccurrences(
                of: "\\*", with: ".*") + "$"
        let pathCondition = "new RegExp(\(jsStringLiteral(pathRegex)))"
            + ".test(__pxPath)"
        return "(\(schemeCondition)&&\(hostCondition)&&\(pathCondition))"
    }

    /// matches のいずれかに一致したら本体を実行するガードで包みます。
    /// WKUserScript は URL ごとに貼り分けられないため、判定は
    /// ページ側で行います。
    static func guardedScript(matches: [String], body: String) -> String {
        let conditions = matches.map {
            matchPatternJSCondition(pattern: $0)
        }
        let joined = conditions.isEmpty
            ? "false" : conditions.joined(separator: "||")
        return "(function(){"
            + "var __pxScheme=location.protocol.replace(/:$/,'');"
            + "var __pxHost=location.hostname;"
            + "var __pxPath=location.pathname||'/';"
            + "if(!(\(joined)))return;"
            + body
            + "})();"
    }

    /// 有効な拡張の document_start content script（JS／CSS）を
    /// WKUserScript 一覧にします。ページ文脈（`.page`＝MAIN
    /// ワールド相当）で実行されるため、`world: "MAIN"` 宣言の
    /// 拡張もそのまま成立します。逆に分離ワールドは無く、
    /// ページ側 JS から見える点は Android 版と同じです。
    func documentStartUserScripts() -> [WKUserScript] {
        var out: [WKUserScript] = []
        for ext in installed where ext.enabled {
            for script in ext.contentScripts where script.isDocumentStart {
                let allFrames = script.extra["all_frames"]?.boolValue
                    ?? false
                for path in script.js {
                    guard let code = scriptFileText(
                        id: ext.id, relativePath: path) else { continue }
                    let body = "(function(){\n" + code + "\n})();"
                    out.append(WKUserScript(
                        source: ExtensionStore.guardedScript(
                            matches: script.matches, body: body),
                        injectionTime: .atDocumentStart,
                        forMainFrameOnly: !allFrames,
                        in: .page))
                }
                for path in script.css {
                    guard let css = scriptFileText(
                        id: ext.id, relativePath: path) else { continue }
                    let body = "(function(){var css="
                        + ExtensionStore.jsStringLiteral(css) + ";"
                        + "function add(){var s=document.createElement"
                        + "('style');s.textContent=css;"
                        + "(document.head||document.documentElement)"
                        + ".appendChild(s);}"
                        + "if(document.documentElement)add();"
                        + "else document.addEventListener("
                        + "'DOMContentLoaded',add);})();"
                    out.append(WKUserScript(
                        source: ExtensionStore.guardedScript(
                            matches: script.matches, body: body),
                        injectionTime: .atDocumentStart,
                        forMainFrameOnly: !allFrames,
                        in: .page))
                }
            }
        }
        return out
    }

    /// タブの WebView へ document_start 用ユーザースクリプトを
    /// 貼り直します。WKUserContentController は個別削除ができない
    /// ため全消ししてから入れ直します。このコントローラの
    /// ユーザースクリプトは拡張機能専用として扱ってください
    /// （他用途で addUserScript するとここで消えます）。
    /// 既に読み込み済みのページには遡って効かず、次の読み込みから
    /// 反映されます。
    func refreshUserScripts(on webView: WKWebView) {
        let controller = webView.configuration.userContentController
        controller.removeAllUserScripts()
        for script in documentStartUserScripts() {
            controller.addUserScript(script)
        }
    }

    private func scriptFileText(id: String,
                                relativePath: String) -> String? {
        guard let fileURL = fileURL(id: id, relativePath: relativePath),
              let data = try? Data(contentsOf: fileURL),
              data.count <= ExtensionStore.maxContentScriptBytes
        else { return nil }
        return String(data: data, encoding: .utf8)
    }

    // MARK: - 書庫タグ（paradox.library_tags）

    /// 書庫保存時に実行するタグ取得スクリプトです。権限
    /// `paradoxLibraryTags` を持ち、matches が対象 URL に一致する
    /// 有効な拡張だけが対象です。`javaScript` は契約どおり
    /// `(function(){ <内容> })()` 形式で、返り値がタグ配列です。
    func libraryTagScripts(for url: URL) -> [ExtensionScriptInjection] {
        var out: [ExtensionScriptInjection] = []
        for ext in installed where ext.enabled {
            guard ext.hasPermission("paradoxLibraryTags"),
                  let tags = ext.libraryTags,
                  tags.matches.contains(where: {
                      ExtensionStore.matchPatternMatches(
                          pattern: $0, url: url)
                  }),
                  let code = scriptFileText(
                      id: ext.id, relativePath: tags.js)
            else { continue }
            out.append(ExtensionScriptInjection(
                extensionID: ext.id, relativePath: tags.js,
                javaScript: "(function(){\n" + code + "\n})()"))
        }
        return out
    }

    /// タグ配列の整形です（契約どおり: 文字列のみ・trim・先頭の
    /// `#` 除去・重複除去・最大 30 件）。配列でなければ空です。
    static func normalizeLibraryTags(_ value: Any?) -> [String] {
        guard let array = value as? [Any] else { return [] }
        var out: [String] = []
        for item in array {
            guard let raw = item as? String else { continue }
            var tag = raw.trimmingCharacters(
                in: .whitespacesAndNewlines)
            while tag.hasPrefix("#") { tag.removeFirst() }
            tag = tag.trimmingCharacters(in: .whitespacesAndNewlines)
            if tag.isEmpty || out.contains(tag) { continue }
            out.append(tag)
            if out.count >= 30 { break }
        }
        return out
    }

    /// 複数拡張分のタグを順序を保って統合します（上限 30 件）。
    static func mergeLibraryTags(_ groups: [[String]]) -> [String] {
        var out: [String] = []
        for group in groups {
            for tag in group where !out.contains(tag) {
                out.append(tag)
                if out.count >= 30 { return out }
            }
        }
        return out
    }

    // MARK: - chrome.storage.local 相当の保存

    /// 拡張ごとの保存データ（JSON オブジェクト）です。
    func storageObject(id: String) -> [String: JSONValue] {
        guard let data = try? Data(contentsOf: storageFileURL(id: id)),
              let decoded = try? JSONDecoder().decode(
                [String: JSONValue].self, from: data) else {
            return [:]
        }
        return decoded
    }

    func saveStorageObject(id: String, _ object: [String: JSONValue]) {
        let url = storageFileURL(id: id)
        try? FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(),
            withIntermediateDirectories: true)
        if let data = try? JSONEncoder().encode(object) {
            try? data.write(to: url, options: [.atomic])
        }
    }

    /// match pattern の判定です（Android 版 `matchPatternMatches` と同じ）。
    static func matchPatternMatches(pattern: String, url: URL) -> Bool {
        let urlString = url.absoluteString
        if pattern == "<all_urls>" {
            return urlString.hasPrefix("http://")
                || urlString.hasPrefix("https://")
        }
        let regex = "^([a-z*]+)://([^/]+)(/.*)$"
        guard let expression = try? NSRegularExpression(pattern: regex),
              let match = expression.firstMatch(
                in: pattern,
                range: NSRange(pattern.startIndex..., in: pattern)),
              match.numberOfRanges == 4,
              let schemeRange = Range(match.range(at: 1), in: pattern),
              let hostRange = Range(match.range(at: 2), in: pattern),
              let pathRange = Range(match.range(at: 3), in: pattern)
        else { return false }
        let schemePattern = String(pattern[schemeRange])
        let scheme = url.scheme ?? ""
        if schemePattern != "*", schemePattern != scheme { return false }
        if schemePattern == "*", scheme != "http", scheme != "https" {
            return false
        }
        let hostPattern = String(pattern[hostRange])
        let host = url.host ?? ""
        if hostPattern.hasPrefix("*.") {
            let suffix = String(hostPattern.dropFirst(2))
            if host != suffix, !host.hasSuffix("." + suffix) {
                return false
            }
        } else if hostPattern != "*",
                  hostPattern.lowercased() != host.lowercased() {
            return false
        }
        let pathPattern = String(pattern[pathRange])
        let path = url.path.isEmpty ? "/" : url.path
        let pathRegex = "^" + NSRegularExpression.escapedPattern(
            for: pathPattern).replacingOccurrences(
                of: "\\*", with: ".*") + "$"
        return path.range(
            of: pathRegex, options: .regularExpression) != nil
    }
}
