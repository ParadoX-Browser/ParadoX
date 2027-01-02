import Combine
import Foundation

/// 同期サーバーの候補です。Hub レジストリの sync-server 項目から作ります。
public struct SyncServer: Equatable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var url: String
    /// 容量（利用者数）による重みです。不明なら 0 です。
    public var weight: Double
    public var author: String
    public var description: String
    public var capacity: String

    public init(id: String = "", name: String = "", url: String,
                weight: Double = 0, author: String = "",
                description: String = "", capacity: String = "")
    {
        self.id = id
        self.name = name
        self.url = url
        self.weight = weight
        self.author = author
        self.description = description
        self.capacity = capacity
    }
}

/// 登録時にサーバーが出す計算問題です。自動では解きません。
/// 利用者が答えた文字列をそのまま登録へ渡してください。
public struct SyncChallenge: Equatable, Sendable {
    public var challengeId: String
    public var question: String

    public init(challengeId: String, question: String) {
        self.challengeId = challengeId
        self.question = question
    }
}

/// 同期設定です。トークンとパスフレーズを含むため、保存先は
/// Keychain のみです。ログへ出さないでください。
public struct SyncSettings: Equatable, Sendable {
    public var serverURL: String
    public var serverName: String
    public var accountName: String
    public var token: String?
    public var passphrase: String?

    public init(serverURL: String = "", serverName: String = "",
                accountName: String = "", token: String? = nil,
                passphrase: String? = nil)
    {
        self.serverURL = serverURL
        self.serverName = serverName
        self.accountName = accountName
        self.token = token
        self.passphrase = passphrase
    }

    /// 同期を実行できる状態かどうかです。
    public var isConfigured: Bool {
        !serverURL.isEmpty && !(token ?? "").isEmpty
            && !(passphrase ?? "").isEmpty
    }
}

/// 同期まわりの失敗です。文言は Android 版・PC 版に合わせています。
public enum SyncEngineError: Error, LocalizedError {
    case invalidServerURL
    case invalidAccountName
    case invalidRegistry
    case registryFetchFailed(status: Int)
    case cannotConnect
    case serverError(message: String, status: Int)
    case tokenRejected
    case tokenNotReceived
    case challengeUnavailable
    case challengeAnswerRequired
    /// 自動登録の途中で計算問題が出ました。利用者に答えてもらい、
    /// `register(server:challenge:answer:passphrase:)` を呼んでください。
    case challengeRequired(server: SyncServer, challenge: SyncChallenge)
    case notConfigured
    case weakPassphrase(reason: String)
    case decryptFailed
    case conflictUnresolved
    case responseTooLarge
    case keychainFailed
    case alreadySyncing

    public var errorDescription: String? {
        switch self {
        case .invalidServerURL:
            return "サーバーURLが不正です"
        case .invalidAccountName:
            return "登録名が不正です"
        case .invalidRegistry:
            return "Hub一覧の形式が不正です"
        case .registryFetchFailed(let status):
            return "Hubの取得に失敗しました（\(status)）"
        case .cannotConnect:
            return "同期サーバーに接続できません"
        case .serverError(let message, let status):
            return message.isEmpty ? "サーバーエラー（\(status)）" : message
        case .tokenRejected:
            return "トークンが拒否されました"
        case .tokenNotReceived:
            return "トークンを受け取れませんでした"
        case .challengeUnavailable:
            return "登録の確認問題を取得できません"
        case .challengeAnswerRequired:
            return "確認の答えを入力してください"
        case .challengeRequired:
            return "登録の確認が必要です"
        case .notConfigured:
            return "同期が設定されていません"
        case .weakPassphrase(let reason):
            return reason
        case .decryptFailed:
            return "同期データを復号できません（パスフレーズが違う可能性）"
        case .conflictUnresolved:
            return "競合が続いて同期できませんでした"
        case .responseTooLarge:
            return "データが大きすぎます"
        case .keychainFailed:
            return "同期設定を安全に保存できませんでした"
        case .alreadySyncing:
            return "同期を実行中です"
        }
    }
}

/// 同期パスフレーズの強さ判定の結果です。
public struct SyncPassphraseAssessment: Equatable, Sendable {
    public var isAcceptable: Bool
    /// "weak" / "fair" / "strong" です。
    public var strength: String
    /// 弱い場合の理由です。問題なければ空です。
    public var reason: String
}

/// 同期ラウンドの結果です。`merged` をローカルへ適用してください。
public struct SyncRoundResult: Sendable {
    public var version: Int64
    public var merged: ParadoxJSONObject
    /// サーバーが返した場合の更新時刻（文字列のまま）です。
    public var serverUpdatedAt: String?
}

/// ParadoX 同期エンジンです。Android 版 SyncClient.java と PC 版
/// src/sync.js・src/hub.js・src/logic.js のマージに合わせています。
///
/// - Hub レジストリから同期サーバー一覧を取り、容量で重み付けした
///   順に登録を試します。取得に失敗したら既定サーバーへ寄せます。
/// - 登録は POST /register です。計算問題が返った場合だけ利用者が
///   答えます（自動では解きません）。
/// - ペイロードは scrypt + AES-256-GCM で端末側で暗号化し、
///   サーバーには暗号文 blob だけを置きます。パスフレーズは
///   送りません。トークンは認証専用で暗号には使いません。
/// - 設定（サーバー・トークン・パスフレーズ）は Keychain にだけ
///   保存します。平文ファイルや UserDefaults には置きません。
/// - マージは項目 id 単位の union で、未知のトップレベル項目と
///   保管庫の暗号文を消しません。履歴・開いているタブ・保管庫項目の
///   削除は墓標で伝播します。
@MainActor
public final class SyncEngine: ObservableObject {
    /// Hub レジストリの場所です。
    public nonisolated static let registryURL =
        "https://paradox-browser.github.io/ParadoX-Hub/registry.json"
    /// Hub が取れないときの受け皿です（Android 版・PC 版と同じ）。
    public nonisolated static let defaultServerURL =
        "https://pararel-paradox.tenemiyo.runs-on.dev"

    private nonisolated static let keychainAccount = "sync.settings"
    private nonisolated static let timeout: TimeInterval = 20
    private nonisolated static let registryMaxBytes = 1024 * 1024

    /// 履歴の上限件数です（Android 版と同じ）。
    public nonisolated static let historyMax = 500
    /// 墓標の上限件数と保持期間です（Android 版と同じ）。
    public nonisolated static let tombstoneMax = 1000
    public nonisolated static let tombstoneKeepMs: Int64 = 180 * 24 * 3600 * 1000

    @Published public private(set) var serverURL: String = ""
    @Published public private(set) var serverName: String = ""
    @Published public private(set) var accountName: String = ""
    @Published public private(set) var hasToken: Bool = false
    @Published public private(set) var hasPassphrase: Bool = false
    @Published public private(set) var isSyncing: Bool = false
    @Published public private(set) var lastSyncedAt: Date?
    @Published public private(set) var lastVersion: Int64 = 0

    private let session: URLSession
    private var settings: SyncSettings

    public init(session: URLSession = .shared) {
        self.session = session
        self.settings = SyncEngine.loadSettingsFromKeychain() ?? SyncSettings()
        refreshPublishedState()
    }

    /// 同期を実行できる状態かどうかです。
    public var isConfigured: Bool { settings.isConfigured }

    private func refreshPublishedState() {
        serverURL = settings.serverURL
        serverName = settings.serverName
        accountName = settings.accountName
        hasToken = !(settings.token ?? "").isEmpty
        hasPassphrase = !(settings.passphrase ?? "").isEmpty
    }

    // MARK: - 設定（Keychain のみ）

    private static func loadSettingsFromKeychain() -> SyncSettings? {
        guard let data = try? ParadoxKeychain.get(account: keychainAccount),
            let value = try? ParadoxJSONValue.decode(from: data),
            let object = value.objectValue
        else { return nil }
        return SyncSettings(
            serverURL: object["serverURL"]?.stringValue ?? "",
            serverName: object["serverName"]?.stringValue ?? "",
            accountName: object["accountName"]?.stringValue ?? "",
            token: object["token"]?.stringValue,
            passphrase: object["passphrase"]?.stringValue)
    }

    /// 現在の設定を返します。秘密を含むため、表示やログには
    /// 使わないでください。
    public func loadSettings() -> SyncSettings {
        settings
    }

    /// 設定を保存します。新しいパスフレーズ（変更含む）は強さ判定を
    /// 通らないと保存しません。既に保存済みのものと同じ値なら
    /// 再判定しません（Android 版・PC 版と同じ扱いです）。
    public func saveSettings(_ newSettings: SyncSettings) throws {
        var next = newSettings
        if !next.serverURL.isEmpty {
            guard let normalized = SyncEngine.normalizeServerURL(next.serverURL)
            else { throw SyncEngineError.invalidServerURL }
            next.serverURL = normalized
        }
        if let passphrase = next.passphrase, !passphrase.isEmpty,
            passphrase != settings.passphrase
        {
            let assessment = SyncEngine.assessPassphrase(passphrase)
            guard assessment.isAcceptable else {
                throw SyncEngineError.weakPassphrase(reason: assessment.reason)
            }
        }
        let object: ParadoxJSONObject = [
            "serverURL": .string(next.serverURL),
            "serverName": .string(next.serverName),
            "accountName": .string(next.accountName),
            "token": next.token.map(ParadoxJSONValue.string) ?? .null,
            "passphrase": next.passphrase.map(ParadoxJSONValue.string) ?? .null,
        ]
        do {
            let data = try ParadoxJSONValue.object(object).jsonData()
            try ParadoxKeychain.set(data, account: SyncEngine.keychainAccount)
        } catch {
            throw SyncEngineError.keychainFailed
        }
        settings = next
        refreshPublishedState()
    }

    /// パスフレーズだけを設定・変更します。
    public func updatePassphrase(_ passphrase: String) throws {
        var next = settings
        next.passphrase = passphrase
        try saveSettings(next)
    }

    /// 同期設定をすべて消します（解除）。
    public func clearSettings() {
        ParadoxKeychain.delete(account: SyncEngine.keychainAccount)
        settings = SyncSettings()
        lastSyncedAt = nil
        lastVersion = 0
        refreshPublishedState()
    }

    // MARK: - URL

    /// サーバー URL を整えます。https 必須で、http は localhost 系だけ
    /// 許可します（Android 版と同じ。PC 版より厳しい側に寄せています）。
    public nonisolated static func normalizeServerURL(_ url: String) -> String? {
        var s = url.trimmingCharacters(in: .whitespacesAndNewlines)
        while s.hasSuffix("/") { s.removeLast() }
        guard !s.isEmpty,
            s.rangeOfCharacter(from: .whitespacesAndNewlines) == nil,
            let parsed = URL(string: s),
            let scheme = parsed.scheme?.lowercased(),
            let host = parsed.host, !host.isEmpty,
            parsed.user == nil, parsed.password == nil
        else { return nil }
        if scheme == "https" {
            return s
        }
        if scheme == "http", host == "localhost" || host == "127.0.0.1" {
            return s
        }
        return nil
    }

    private nonisolated static func isAllowedHubURL(_ value: String) -> Bool {
        normalizeServerURL(value) != nil
    }

    // MARK: - HTTP

    private struct HTTPResponse {
        var status: Int
        var body: Data
        var finalURL: URL?
    }

    private func request(
        url: String, method: String, jsonBody: ParadoxJSONValue? = nil,
        bearerToken: String? = nil, maxBytes: Int
    ) async throws -> HTTPResponse {
        guard let target = URL(string: url) else {
            throw SyncEngineError.invalidServerURL
        }
        var request = URLRequest(url: target)
        request.httpMethod = method
        request.timeoutInterval = SyncEngine.timeout
        if let bearerToken {
            request.setValue("Bearer \(bearerToken)",
                             forHTTPHeaderField: "Authorization")
        }
        if let jsonBody {
            request.setValue("application/json",
                             forHTTPHeaderField: "Content-Type")
            do {
                request.httpBody = try jsonBody.jsonData()
            } catch {
                throw SyncEngineError.serverError(
                    message: "同期データを作れません", status: 0)
            }
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw SyncEngineError.cannotConnect
        }
        guard let http = response as? HTTPURLResponse else {
            throw SyncEngineError.cannotConnect
        }
        // リダイレクト先が http へ落ちていないか確かめます。
        if let finalURL = http.url,
            SyncEngine.normalizeServerURL(finalURL.absoluteString) == nil
        {
            throw SyncEngineError.cannotConnect
        }
        guard data.count <= maxBytes else {
            throw SyncEngineError.responseTooLarge
        }
        return HTTPResponse(status: http.statusCode, body: data,
                            finalURL: http.url)
    }

    private nonisolated static func parseJSONObject(
        _ data: Data
    ) -> ParadoxJSONObject? {
        (try? ParadoxJSONValue.decode(from: data))?.objectValue
    }

    private nonisolated static func serverError(
        _ response: HTTPResponse
    ) -> SyncEngineError {
        if let object = parseJSONObject(response.body),
            let message = object["error"]?.stringValue, !message.isEmpty
        {
            // サーバーの文言は長さを切って表示します。
            return .serverError(
                message: String(message.prefix(200)), status: response.status)
        }
        return .serverError(message: "", status: response.status)
    }

    // MARK: - Hub: 同期サーバー一覧

    /// 容量表記から重みを取り出します（PC 版 hub.js と同じ）。
    public nonisolated static func syncServerWeight(
        _ raw: ParadoxJSONObject
    ) -> Double {
        for key in ["capacityUsers", "maxUsers", "users"] {
            if let n = raw[key]?.numberValue, n > 0, n.isFinite {
                return n
            }
        }
        var capacity = raw["capacity"]?.stringValue ?? ""
        if capacity.count > 200 { capacity = String(capacity.prefix(200)) }
        var best = 0.0
        // 「1人16MBまで、利用者200人まで」のような表記では
        // 一番大きい人数を採用します。
        let pattern = "(\\d[\\d,]*)\\s*(?:人|users?)"
        if let regex = try? NSRegularExpression(
            pattern: pattern, options: [.caseInsensitive])
        {
            let range = NSRange(capacity.startIndex..., in: capacity)
            for match in regex.matches(in: capacity, range: range) {
                guard match.numberOfRanges > 1,
                    let group = Range(match.range(at: 1), in: capacity)
                else { continue }
                let digits = capacity[group].replacingOccurrences(
                    of: ",", with: "")
                if let value = Double(digits) {
                    best = max(best, value)
                }
            }
        }
        return best
    }

    /// Hub レジストリ JSON から公開中の同期サーバーを取り出します。
    /// 形式が壊れた項目は落とし、全体は失敗させません。
    public nonisolated static func parseSyncServers(
        registryData: Data
    ) throws -> [SyncServer] {
        guard let root = try? ParadoxJSONValue.decode(from: registryData)
        else { throw SyncEngineError.invalidRegistry }
        let entries: [ParadoxJSONValue]
        if let array = root.arrayValue {
            entries = array
        } else if let array = root.objectValue?["entries"]?.arrayValue {
            entries = array
        } else {
            throw SyncEngineError.invalidRegistry
        }
        var out: [SyncServer] = []
        var seen = Set<String>()
        for entry in entries {
            guard let raw = entry.objectValue,
                raw["category"]?.stringValue == "sync-server",
                raw["status"]?.stringValue == "published"
            else { continue }
            let id = raw["id"]?.stringValue ?? ""
            guard id.count <= 100, isValidHubID(id) else { continue }
            var url = raw["homepage"]?.stringValue ?? ""
            if url.isEmpty { url = raw["url"]?.stringValue ?? "" }
            if url.isEmpty { url = raw["serverUrl"]?.stringValue ?? "" }
            while url.hasSuffix("/") { url.removeLast() }
            guard url.count <= 1000, isAllowedHubURL(url) else { continue }
            let name = (raw["name"]?.stringValue ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            guard !name.isEmpty else { continue }
            guard seen.insert(url).inserted else { continue }
            out.append(SyncServer(
                id: id, name: String(name.prefix(200)), url: url,
                weight: syncServerWeight(raw),
                author: String((raw["author"]?.stringValue ?? "").prefix(200)),
                description: String(
                    (raw["description"]?.stringValue ?? "").prefix(1000)),
                capacity: String((raw["capacity"]?.stringValue ?? "").prefix(200))))
        }
        return out
    }

    private nonisolated static func isValidHubID(_ id: String) -> Bool {
        func isLowerOrDigit(_ c: Character) -> Bool {
            guard let v = c.asciiValue else { return false }
            return (97...122).contains(v) || (48...57).contains(v)
        }
        guard let first = id.first, isLowerOrDigit(first) else { return false }
        return id.allSatisfy { isLowerOrDigit($0) || $0 == "-" }
    }

    /// Hub レジストリを取得して同期サーバー一覧を返します。
    public func fetchSyncServers() async throws -> [SyncServer] {
        let response = try await request(
            url: SyncEngine.registryURL, method: "GET",
            maxBytes: SyncEngine.registryMaxBytes)
        guard response.status == 200 else {
            throw SyncEngineError.registryFetchFailed(status: response.status)
        }
        return try SyncEngine.parseSyncServers(registryData: response.body)
    }

    /// 容量に応じた重み付き抽選で候補順を作ります。容量不明の
    /// サーバーは既知の平均重みを分け合い、全部不明なら無作為順です。
    public nonisolated static func orderSyncServers(
        _ servers: [SyncServer],
        random: () -> Double = { Double.random(in: 0..<1) }
    ) -> [SyncServer] {
        let known = servers.map(\.weight).filter { $0 > 0 }
        let fallback = known.isEmpty
            ? 1 : known.reduce(0, +) / Double(known.count)
        var pool = servers.map {
            (server: $0, weight: $0.weight > 0 ? $0.weight : fallback)
        }
        var out: [SyncServer] = []
        while !pool.isEmpty {
            let total = pool.reduce(0) { $0 + $1.weight }
            var pick = random() * total
            var index = pool.count - 1
            for i in pool.indices {
                pick -= pool[i].weight
                if pick < 0 {
                    index = i
                    break
                }
            }
            out.append(pool.remove(at: index).server)
        }
        return out
    }

    /// 自動登録の候補です。既存設定のサーバーがあればそれだけを返し、
    /// 勝手に変えません。無ければ Hub 一覧を重み付き抽選し、既定
    /// サーバーを末尾の受け皿にします。Hub 取得に失敗したら既定
    /// サーバーだけです。
    public func registerCandidates() async -> [SyncServer] {
        if !settings.serverURL.isEmpty {
            return [SyncServer(name: settings.serverName,
                               url: settings.serverURL)]
        }
        var candidates: [SyncServer] = []
        if let servers = try? await fetchSyncServers() {
            candidates = SyncEngine.orderSyncServers(servers)
        }
        if !candidates.contains(where: { $0.url == SyncEngine.defaultServerURL }) {
            candidates.append(SyncServer(url: SyncEngine.defaultServerURL))
        }
        return candidates
    }

    // MARK: - 登録

    /// 登録名を生成します（"paradox-" ＋ 16桁 hex）。
    public nonisolated static func generateSyncName() -> String {
        let bytes = (try? ParadoxCrypto.randomBytes(count: 8)) ?? Data()
        return "paradox-" + ParadoxCrypto.hexString(bytes)
    }

    /// 登録名として使えるかどうかです。
    public nonisolated static func isValidSyncName(_ name: String) -> Bool {
        guard (1...64).contains(name.count) else { return false }
        return name.allSatisfy { c in
            guard let v = c.asciiValue else { return false }
            return (65...90).contains(v) || (97...122).contains(v)
                || (48...57).contains(v)
                || c == "." || c == "_" || c == "-"
        }
    }

    /// 計算問題があれば返し、無ければ nil です（ワンボタン登録できます）。
    public func fetchRegisterChallenge(
        serverURL: String
    ) async throws -> SyncChallenge? {
        guard let base = SyncEngine.normalizeServerURL(serverURL) else {
            throw SyncEngineError.invalidServerURL
        }
        let response = try await request(
            url: base + "/register/challenge", method: "GET",
            maxBytes: 64 * 1024)
        if response.status == 404 || response.status == 410 { return nil }
        guard (200..<300).contains(response.status) else {
            throw SyncEngine.serverError(response)
        }
        guard let json = SyncEngine.parseJSONObject(response.body) else {
            return nil
        }
        if json["challenge"] == .null
            || json["required"]?.boolValue == false
            || (json["challengeId"]?.stringValue == nil
                && json["question"]?.stringValue == nil)
        {
            return nil
        }
        guard let id = json["challengeId"]?.stringValue, !id.isEmpty,
            let question = json["question"]?.stringValue, !question.isEmpty
        else { throw SyncEngineError.challengeUnavailable }
        return SyncChallenge(challengeId: id, question: question)
    }

    /// POST /register を実行してトークンを返します。答えは数値として
    /// 送ります（Android 版・PC 版と同じ）。
    public func registerToken(
        serverURL: String, name: String,
        challengeId: String? = nil, answer: String? = nil
    ) async throws -> String {
        guard let base = SyncEngine.normalizeServerURL(serverURL) else {
            throw SyncEngineError.invalidServerURL
        }
        guard SyncEngine.isValidSyncName(name) else {
            throw SyncEngineError.invalidAccountName
        }
        var payload: ParadoxJSONObject = ["name": .string(name)]
        if let challengeId {
            let trimmed = (answer ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            guard let value = Double(trimmed), value.isFinite else {
                throw SyncEngineError.challengeAnswerRequired
            }
            payload["challengeId"] = .string(challengeId)
            payload["answer"] = .number(value)
        }
        let response = try await request(
            url: base + "/register", method: "POST",
            jsonBody: .object(payload), maxBytes: 64 * 1024)
        guard (200..<300).contains(response.status) else {
            throw SyncEngine.serverError(response)
        }
        guard let token = SyncEngine.parseJSONObject(response.body)?["token"]?
            .stringValue, !token.isEmpty
        else { throw SyncEngineError.tokenNotReceived }
        return token
    }

    /// 指定サーバーへ登録し、設定を Keychain へ保存します。
    /// passphrase を渡すと一緒に保存します（強さ判定あり）。
    /// 渡さない場合は既存のパスフレーズを残します。
    @discardableResult
    public func register(
        server: SyncServer, challenge: SyncChallenge? = nil,
        answer: String? = nil, passphrase: String? = nil
    ) async throws -> SyncSettings {
        // 弱いパスフレーズなら、登録する前に弾きます。
        if let passphrase, !passphrase.isEmpty,
            passphrase != settings.passphrase
        {
            let assessment = SyncEngine.assessPassphrase(passphrase)
            guard assessment.isAcceptable else {
                throw SyncEngineError.weakPassphrase(reason: assessment.reason)
            }
        }
        let name = SyncEngine.generateSyncName()
        let token = try await registerToken(
            serverURL: server.url, name: name,
            challengeId: challenge?.challengeId, answer: answer)
        var next = SyncSettings(
            serverURL: server.url, serverName: server.name,
            accountName: name, token: token,
            passphrase: passphrase ?? settings.passphrase)
        next.serverURL = SyncEngine.normalizeServerURL(server.url) ?? server.url
        try saveSettings(next)
        return next
    }

    /// 候補を順に試して自動登録します。計算問題が出た候補で止まり、
    /// `SyncEngineError.challengeRequired` を投げます。利用者の答えを
    /// 受け取ってから `register(server:challenge:answer:passphrase:)`
    /// を呼んでください。
    @discardableResult
    public func autoRegister(
        passphrase: String? = nil
    ) async throws -> SyncSettings {
        var lastError: Error = SyncEngineError.cannotConnect
        for candidate in await registerCandidates() {
            do {
                if let challenge = try await fetchRegisterChallenge(
                    serverURL: candidate.url)
                {
                    throw SyncEngineError.challengeRequired(
                        server: candidate, challenge: challenge)
                }
                return try await register(
                    server: candidate, passphrase: passphrase)
            } catch let error as SyncEngineError {
                if case .challengeRequired = error { throw error }
                lastError = error
            } catch {
                lastError = error
            }
        }
        throw lastError
    }

    // MARK: - 同期ラウンド

    /// 保存済み設定で同期します。結果の `merged` をローカルへ
    /// 適用してください。
    public func syncNow(
        localPayload: ParadoxJSONObject
    ) async throws -> SyncRoundResult {
        guard settings.isConfigured,
            let token = settings.token, let passphrase = settings.passphrase
        else { throw SyncEngineError.notConfigured }
        guard !isSyncing else { throw SyncEngineError.alreadySyncing }
        isSyncing = true
        defer { isSyncing = false }
        let result = try await syncRound(
            serverURL: settings.serverURL, token: token,
            passphrase: passphrase, localPayload: localPayload)
        lastSyncedAt = Date()
        lastVersion = result.version
        return result
    }

    /// pull → merge → push の1ラウンドです。409 競合時は最新と
    /// 再マージして再試行します（最大3回）。
    public func syncRound(
        serverURL: String, token: String, passphrase: String,
        localPayload: ParadoxJSONObject
    ) async throws -> SyncRoundResult {
        guard let base = SyncEngine.normalizeServerURL(serverURL) else {
            throw SyncEngineError.invalidServerURL
        }
        guard !token.isEmpty, !passphrase.isEmpty else {
            throw SyncEngineError.notConfigured
        }
        var local = localPayload
        for _ in 0..<3 {
            let got = try await request(
                url: base + "/v1/blob", method: "GET", bearerToken: token,
                maxBytes: 32 * 1024 * 1024)
            var remote: ParadoxJSONObject?
            var version: Int64 = 0
            if got.status == 200 {
                if let json = SyncEngine.parseJSONObject(got.body) {
                    version = json["version"]?.int64Value ?? 0
                    if let blobValue = json["blob"],
                        let blob = SyncEngine.syncBlob(from: blobValue)
                    {
                        // 復号（scrypt）は画面を止めないよう外で実行します。
                        let capturedBlob = blob
                        let capturedPassphrase = passphrase
                        do {
                            remote = try await Task.detached(priority: .userInitiated) {
                                try ParadoxCrypto.decryptSyncPayload(
                                    capturedBlob,
                                    passphrase: capturedPassphrase)
                            }.value
                        } catch {
                            throw SyncEngineError.decryptFailed
                        }
                    } else {
                        throw SyncEngineError.decryptFailed
                    }
                }
            } else if got.status == 401 {
                throw SyncEngineError.tokenRejected
            } else if got.status != 404 {
                throw SyncEngine.serverError(got)
            }
            let merged = remote.map {
                SyncEngine.mergePayloads(local: local, remote: $0)
            } ?? local
            let capturedMerged = merged
            let capturedPassphrase = passphrase
            let blob = try await Task.detached(priority: .userInitiated) {
                try ParadoxCrypto.encryptSyncPayload(
                    capturedMerged, passphrase: capturedPassphrase)
            }.value
            let putBody: ParadoxJSONValue = .object([
                "baseVersion": .int(version),
                "blob": SyncEngine.jsonValue(of: blob),
            ])
            let put = try await request(
                url: base + "/v1/blob", method: "PUT", jsonBody: putBody,
                bearerToken: token, maxBytes: 1024 * 1024)
            if put.status == 200 {
                let json = SyncEngine.parseJSONObject(put.body)
                return SyncRoundResult(
                    version: json?["version"]?.int64Value ?? version,
                    merged: merged,
                    serverUpdatedAt: json?["updatedAt"]?.stringValue)
            }
            if put.status == 401 {
                throw SyncEngineError.tokenRejected
            }
            if put.status == 409 {
                local = merged
                continue
            }
            throw SyncEngine.serverError(put)
        }
        throw SyncEngineError.conflictUnresolved
    }

    private nonisolated static func syncBlob(
        from value: ParadoxJSONValue
    ) -> ParadoxSyncBlob? {
        guard let object = value.objectValue,
            let v = object["v"]?.int64Value,
            let salt = object["salt"]?.stringValue,
            let iv = object["iv"]?.stringValue,
            let data = object["data"]?.stringValue
        else { return nil }
        return ParadoxSyncBlob(
            v: Int(v),
            kdf: object["kdf"]?.stringValue ?? "scrypt",
            cipher: object["cipher"]?.stringValue ?? "aes-256-gcm",
            salt: salt, iv: iv, data: data)
    }

    private nonisolated static func jsonValue(
        of blob: ParadoxSyncBlob
    ) -> ParadoxJSONValue {
        .object([
            "v": .int(Int64(blob.v)),
            "kdf": .string(blob.kdf),
            "cipher": .string(blob.cipher),
            "salt": .string(blob.salt),
            "iv": .string(blob.iv),
            "data": .string(blob.data),
        ])
    }

    // MARK: - マージ

    /// 同期してはいけないトップレベル項目です（PC 版 logic.js の
    /// SYNC_NEVER_FIELDS と同じ）。混ざっていたら落とします。
    private nonisolated static let neverSyncFields: Set<String> = [
        "tabs", "cookies", "favicons", "secret", "mode", "activeTabId",
        "activeTabByMode", "studyWidgets", "studyWidgetSecrets",
        "studySecrets", "jugochouSecrets", "senmonchoSecrets",
    ]

    /// id 単位の union です。同 id は新しい側が勝ち、並びは新しい側の
    /// 順を優先します（Android 版 mergeItems / PC 版 mergeSyncItems）。
    public nonisolated static func mergeItems(
        local: [ParadoxJSONValue]?, remote: [ParadoxJSONValue]?,
        localNewer: Bool
    ) -> [ParadoxJSONValue] {
        var byID: [String: ParadoxJSONValue] = [:]
        var order: [String] = []
        func put(_ items: [ParadoxJSONValue]?, overwrite: Bool) {
            for item in items ?? [] {
                guard let id = item.objectValue?["id"]?.stringValue,
                    !id.isEmpty
                else { continue }
                if byID[id] == nil { order.append(id) }
                if overwrite || byID[id] == nil { byID[id] = item }
            }
        }
        put(localNewer ? remote : local, overwrite: false)
        put(localNewer ? local : remote, overwrite: true)
        let newer = localNewer ? local : remote
        var out: [ParadoxJSONValue] = []
        var emitted = Set<String>()
        for item in newer ?? [] {
            guard let id = item.objectValue?["id"]?.stringValue,
                let value = byID[id], emitted.insert(id).inserted
            else { continue }
            out.append(value)
        }
        for id in order where emitted.insert(id).inserted {
            if let value = byID[id] { out.append(value) }
        }
        return out
    }

    /// キー単位のマージです。新しい側が同キーを上書きし、相手の
    /// キーは消しません（Android 版 mergeObjects）。
    public nonisolated static func mergeObjects(
        older: ParadoxJSONObject?, newer: ParadoxJSONObject?
    ) -> ParadoxJSONObject {
        var out = older ?? [:]
        for (key, value) in newer ?? [:] { out[key] = value }
        return out
    }

    /// 墓標の union です。同じ id は deletedAt が新しい方を残し、
    /// 180日・最大1000件まで保持します（Android 版 mergeTombstones）。
    public nonisolated static func mergeTombstones(
        _ a: [ParadoxJSONValue]?, _ b: [ParadoxJSONValue]?,
        nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
    ) -> [ParadoxJSONValue] {
        var byID: [String: ParadoxJSONValue] = [:]
        for list in [a, b] {
            for item in list ?? [] {
                guard let object = item.objectValue,
                    let id = object["id"]?.stringValue, !id.isEmpty
                else { continue }
                let deletedAt = object["deletedAt"]?.int64Value ?? 0
                if let previous = byID[id],
                    deletedAt < (previous.objectValue?["deletedAt"]?
                        .int64Value ?? 0)
                {
                    continue
                }
                byID[id] = item
            }
        }
        let cutoff = nowMs - tombstoneKeepMs
        let kept = byID.values.filter {
            ($0.objectValue?["deletedAt"]?.int64Value ?? 0) >= cutoff
        }.sorted {
            ($0.objectValue?["deletedAt"]?.int64Value ?? 0)
                > ($1.objectValue?["deletedAt"]?.int64Value ?? 0)
        }
        return Array(kept.prefix(tombstoneMax))
    }

    private nonisolated static func tombstoneTimes(
        _ list: [ParadoxJSONValue]?
    ) -> [String: Int64] {
        var out: [String: Int64] = [:]
        for item in list ?? [] {
            guard let object = item.objectValue,
                let id = object["id"]?.stringValue, !id.isEmpty
            else { continue }
            let deletedAt = object["deletedAt"]?.int64Value ?? 0
            out[id] = max(out[id] ?? Int64.min, deletedAt)
        }
        return out
    }

    /// 履歴の union です。URL ごとに visitedAt が新しい方を残し、
    /// 墓標と全消去時刻より古い訪問は落とします。再訪すれば
    /// 復活します。新しい順に上限500件です。
    public nonisolated static func mergeHistory(
        _ a: [ParadoxJSONValue]?, _ b: [ParadoxJSONValue]?,
        tombstones: [ParadoxJSONValue]?, clearedAt: Int64
    ) -> [ParadoxJSONValue] {
        let dead = tombstoneTimes(tombstones)
        var byURL: [String: ParadoxJSONValue] = [:]
        for list in [a, b] {
            for item in list ?? [] {
                guard let object = item.objectValue,
                    let url = object["url"]?.stringValue, !url.isEmpty
                else { continue }
                let visitedAt = object["visitedAt"]?.int64Value ?? 0
                if visitedAt <= clearedAt { continue }
                if let id = object["id"]?.stringValue,
                    let deletedAt = dead[id], deletedAt >= visitedAt
                {
                    continue
                }
                if let previous = byURL[url],
                    visitedAt < (previous.objectValue?["visitedAt"]?
                        .int64Value ?? 0)
                {
                    continue
                }
                byURL[url] = item
            }
        }
        let sorted = byURL.values.sorted {
            ($0.objectValue?["visitedAt"]?.int64Value ?? 0)
                > ($1.objectValue?["visitedAt"]?.int64Value ?? 0)
        }
        return Array(sorted.prefix(historyMax))
    }

    /// 開いているタブの union です。タブ id ごとに updatedAt が
    /// 新しい側が丸ごと勝ち、墓標より古いタブは落とします。
    /// シークレット／一時タブは同期対象外として落とします。
    public nonisolated static func mergeOpenTabs(
        _ a: [ParadoxJSONValue]?, _ b: [ParadoxJSONValue]?,
        tombstones: [ParadoxJSONValue]?
    ) -> [ParadoxJSONValue] {
        let dead = tombstoneTimes(tombstones)
        var byID: [String: ParadoxJSONValue] = [:]
        for list in [a, b] {
            for item in list ?? [] {
                guard let object = item.objectValue,
                    let id = object["id"]?.stringValue, !id.isEmpty
                else { continue }
                let mode = object["mode"]?.stringValue ?? "normal"
                guard mode == "normal" else { continue }
                let updatedAt = object["updatedAt"]?.int64Value ?? 0
                // 同時刻は先に読んだ側（local）を優先します。
                if let previous = byID[id],
                    updatedAt <= (previous.objectValue?["updatedAt"]?
                        .int64Value ?? 0)
                {
                    continue
                }
                byID[id] = item
            }
        }
        let kept = byID.values.filter { item in
            guard let object = item.objectValue,
                let id = object["id"]?.stringValue,
                let deletedAt = dead[id]
            else { return true }
            return deletedAt < (object["updatedAt"]?.int64Value ?? 0)
        }
        return kept.sorted { lhs, rhs in
            let l = lhs.objectValue ?? [:]
            let r = rhs.objectValue ?? [:]
            let lOrder = l["order"]?.int64Value ?? 0
            let rOrder = r["order"]?.int64Value ?? 0
            if lOrder != rOrder { return lOrder < rOrder }
            let lCreated = l["createdAt"]?.int64Value ?? 0
            let rCreated = r["createdAt"]?.int64Value ?? 0
            if lCreated != rCreated { return lCreated < rCreated }
            return (l["id"]?.stringValue ?? "") < (r["id"]?.stringValue ?? "")
        }
    }

    /// 十語帳・千問帳ウィジェットから端末内だけの情報を落とします
    /// （PC 版 logic.js の sanitizeWidgetForSync と同じ）。
    private nonisolated static func sanitizeWidgetsForSync(
        _ widgets: [ParadoxJSONValue]
    ) -> [ParadoxJSONValue] {
        widgets.map { widget in
            guard let object = widget.objectValue,
                let type = object["type"]?.stringValue
            else { return widget }
            switch type {
            case "jugochou":
                return .object([
                    "id": object["id"] ?? .null,
                    "type": .string("jugochou"),
                    "size": object["size"] ?? .string("2x2"),
                    "direction": .string(
                        object["direction"]?.stringValue == "ja-en"
                            ? "ja-en" : "en-ja"),
                ])
            case "senmoncho":
                return .object([
                    "id": object["id"] ?? .null,
                    "type": .string("senmoncho"),
                    "size": object["size"] ?? .string("2x2"),
                    "setId": .string(object["setId"]?.stringValue ?? ""),
                    "setName": .string(object["setName"]?.stringValue ?? ""),
                ])
            default:
                return widget
            }
        }
    }

    /// ローカルとサーバー上のペイロードをマージします
    /// （Android 版 SyncClient.mergeData が基本で、PC 版の
    /// 「同期してはいけない項目」とウィジェット整形も合わせます）。
    ///
    /// - bookmarks / library / widgets は id 単位 union
    /// - history は URL 単位 union（墓標・全消去時刻で削除が伝播）
    /// - openTabs はタブ id 単位で新しい側が勝ち（墓標で消去が伝播）
    /// - sections は normal / temp を id 単位 union し、main を保証
    /// - settings / android はキー単位（android.zoomPercent は落とす）
    /// - passwordVault は非 null を必ず残し、helloWrap は外す。
    ///   削除の墓標もマージします
    /// - それ以外の未知トップレベル項目も保持します（新しい側優先）
    /// - ブックマーク・書庫等の削除は伝播しません
    public nonisolated static func mergePayloads(
        local: ParadoxJSONObject, remote: ParadoxJSONObject,
        nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
    ) -> ParadoxJSONObject {
        let localNewer = (local["updatedAt"]?.int64Value ?? 0)
            >= (remote["updatedAt"]?.int64Value ?? 0)
        let newer = localNewer ? local : remote
        let older = localNewer ? remote : local

        // 未知項目を先に保持します（古い側→新しい側）。
        var merged = mergeObjects(older: older, newer: newer)
        for field in neverSyncFields { merged.removeValue(forKey: field) }

        merged["syncVersion"] = .int(1)
        merged["updatedAt"] = .int(max(
            local["updatedAt"]?.int64Value ?? 0,
            remote["updatedAt"]?.int64Value ?? 0))
        merged["bookmarks"] = .array(mergeItems(
            local: local["bookmarks"]?.arrayValue,
            remote: remote["bookmarks"]?.arrayValue, localNewer: localNewer))
        merged["library"] = .array(mergeItems(
            local: local["library"]?.arrayValue,
            remote: remote["library"]?.arrayValue, localNewer: localNewer))
        merged["widgets"] = .array(sanitizeWidgetsForSync(mergeItems(
            local: local["widgets"]?.arrayValue,
            remote: remote["widgets"]?.arrayValue, localNewer: localNewer)))

        let historyTombstones = mergeTombstones(
            local["historyTombstones"]?.arrayValue,
            remote["historyTombstones"]?.arrayValue, nowMs: nowMs)
        let historyClearedAt = max(
            local["historyClearedAt"]?.int64Value ?? 0,
            remote["historyClearedAt"]?.int64Value ?? 0)
        merged["historyTombstones"] = .array(historyTombstones)
        merged["historyClearedAt"] = .int(historyClearedAt)
        merged["history"] = .array(mergeHistory(
            local["history"]?.arrayValue, remote["history"]?.arrayValue,
            tombstones: historyTombstones, clearedAt: historyClearedAt))

        let openTabTombstones = mergeTombstones(
            local["openTabTombstones"]?.arrayValue,
            remote["openTabTombstones"]?.arrayValue, nowMs: nowMs)
        merged["openTabTombstones"] = .array(openTabTombstones)
        merged["openTabs"] = .array(mergeOpenTabs(
            local["openTabs"]?.arrayValue, remote["openTabs"]?.arrayValue,
            tombstones: openTabTombstones))

        let localSections = local["sections"]?.objectValue
        let remoteSections = remote["sections"]?.objectValue
        var sections = mergeObjects(
            older: localNewer ? remoteSections : localSections,
            newer: localNewer ? localSections : remoteSections)
        for mode in ["normal", "temp"] {
            var list = mergeItems(
                local: localSections?[mode]?.arrayValue,
                remote: remoteSections?[mode]?.arrayValue,
                localNewer: localNewer)
            let hasMain = list.contains {
                $0.objectValue?["id"]?.stringValue == "main"
            }
            if !hasMain {
                list.insert(
                    .object(["id": .string("main"),
                             "name": .string("メイン")]), at: 0)
            }
            sections[mode] = .array(list)
        }
        merged["sections"] = .object(sections)

        merged["settings"] = .object(mergeObjects(
            older: older["settings"]?.objectValue,
            newer: newer["settings"]?.objectValue))
        if older["android"] != nil || newer["android"] != nil {
            var android = mergeObjects(
                older: older["android"]?.objectValue,
                newer: newer["android"]?.objectValue)
            // ズームは端末ごとの表示設定です。旧データに残っていても落とします。
            android.removeValue(forKey: "zoomPercent")
            merged["android"] = .object(android)
        }

        // 保管庫です。片方でも非 null なら必ず残します。両方あれば
        // passwordVaultUpdatedAt が新しい側（無ければペイロード全体の
        // 新旧）です。helloWrap は PC 専用なので同期データには載せません。
        let localVault = local["passwordVault"]
        let remoteVault = remote["passwordVault"]
        let localHas = localVault != nil && localVault != .null
        let remoteHas = remoteVault != nil && remoteVault != .null
        let localVaultAt = local["passwordVaultUpdatedAt"]?.int64Value ?? 0
        let remoteVaultAt = remote["passwordVaultUpdatedAt"]?.int64Value ?? 0
        let localVaultNewer = localVaultAt != remoteVaultAt
            ? localVaultAt > remoteVaultAt : localNewer
        var chosenVault: ParadoxJSONValue = .null
        var chosenVaultAt: Int64 = 0
        if localHas && remoteHas {
            chosenVault = (localVaultNewer ? localVault : remoteVault) ?? .null
            chosenVaultAt = max(localVaultAt, remoteVaultAt)
        } else if localHas {
            chosenVault = localVault ?? .null
            chosenVaultAt = localVaultAt
        } else if remoteHas {
            chosenVault = remoteVault ?? .null
            chosenVaultAt = remoteVaultAt
        }
        if var vaultObject = chosenVault.objectValue {
            vaultObject.removeValue(forKey: "helloWrap")
            chosenVault = .object(vaultObject)
        }
        merged["passwordVault"] = chosenVault
        merged["passwordVaultUpdatedAt"] = .int(chosenVaultAt)
        merged["passwordVaultTombstones"] = .array(mergeTombstones(
            local["passwordVaultTombstones"]?.arrayValue,
            remote["passwordVaultTombstones"]?.arrayValue, nowMs: nowMs))

        merged["seededWebApps"] = .bool(
            (local["seededWebApps"]?.boolValue ?? false)
                || (remote["seededWebApps"]?.boolValue ?? false))
        return merged
    }

    // MARK: - パスフレーズの強さ判定

    /// 同期パスフレーズの強さ判定です。Android 版 Passphrase.java と
    /// PC 版 logic.js の assessSyncPassphrase と同じ基準です。
    /// 新規設定・変更時にだけ使い、既存のものは再判定しません。
    public nonisolated static func assessPassphrase(
        _ passphrase: String
    ) -> SyncPassphraseAssessment {
        func weak(_ reason: String) -> SyncPassphraseAssessment {
            SyncPassphraseAssessment(
                isAcceptable: false, strength: "weak", reason: reason)
        }
        let value = passphrase
        let charCount = value.unicodeScalars.count
        if value.isEmpty {
            return weak("パスフレーズを入力してください")
        }
        if charCount < 12 {
            return weak("パスフレーズは12文字以上にしてください")
        }

        let weakWords: Set<String> = [
            "password", "passphrase", "qwerty", "qwertyuiop", "asdfghjkl",
            "zxcvbnm", "letmein", "admin", "administrator", "welcome",
            "monkey", "dragon", "football", "baseball", "iloveyou",
            "sunshine", "princess", "superman", "batman", "computer",
            "internet", "shadow", "master", "freedom", "whatever",
            "trustnoone", "starwars", "pokemon", "naruto", "paradox",
            "pararel", "browser", "secret", "changeme", "default",
            "guest", "login", "helloworld", "japan", "tokyo", "sakura",
            "abcd1234", "abc123", "123456", "12345678", "123456789",
            "1234567890", "111111", "000000",
        ]
        func nfkcLower(_ text: String) -> String {
            (text as NSString).precomposedStringWithCompatibilityMapping
                .lowercased(with: Locale(identifier: "en_US_POSIX"))
        }
        func compactAlphanumeric(_ text: String) -> String {
            String(String.UnicodeScalarView(text.unicodeScalars.filter {
                (97...122).contains($0.value) || (48...57).contains($0.value)
            }))
        }
        var folded = nfkcLower(value)
        for (from, to) in [("@", "a"), ("4", "a"), ("0", "o"),
                           ("1", "i"), ("!", "i"), ("|", "i"),
                           ("3", "e"), ("5", "s"), ("$", "s"), ("7", "t")]
        {
            folded = folded.replacingOccurrences(of: from, with: to)
        }
        for compact in [compactAlphanumeric(nfkcLower(value)),
                        compactAlphanumeric(folded)]
        {
            var core = compact
            while let last = core.last, last.isNumber { core.removeLast() }
            for common in weakWords {
                if compact == common || core == common
                    || (compact.count <= common.count + 4
                        && (compact.hasPrefix(common)
                            || compact.hasSuffix(common)))
                {
                    return weak("よく使われるパスフレーズは使えません")
                }
            }
        }

        let lower = nfkcLower(value)
        let scalars = Array(lower.unicodeScalars)
        let unique = Set(scalars)
        var longestRun = 1
        var run = 1
        if scalars.count > 1 {
            for i in 1..<scalars.count {
                run = scalars[i] == scalars[i - 1] ? run + 1 : 1
                longestRun = max(longestRun, run)
            }
        }
        var repeated = unique.count <= 2 || longestRun >= 8
        if !repeated {
            for period in 1...4 where !repeated {
                var matches = 0
                if scalars.count > period {
                    for i in period..<scalars.count
                    where scalars[i] == scalars[i - period] {
                        matches += 1
                    }
                }
                if scalars.count >= period * 3,
                    Double(matches) / Double(scalars.count - period) >= 0.85
                {
                    repeated = true
                }
            }
        }
        let words = value.split(whereSeparator: { $0.isWhitespace })
            .map(String.init)
        if words.count >= 3,
            Set(words.map {
                $0.lowercased(with: Locale(identifier: "en_US_POSIX"))
            }).count == 1
        {
            repeated = true
        }
        if repeated {
            return weak("同じ文字や単語の繰り返しは使えません")
        }

        let rows = [
            "01234567890", "abcdefghijklmnopqrstuvwxyz", "qwertyuiop",
            "asdfghjkl", "zxcvbnm", "azertyuiop",
        ]
        let compactLower = compactAlphanumeric(lower)
        var longestSequence = 1
        for row in rows {
            for sequence in [row, String(row.reversed())] {
                let sequenceChars = Array(sequence)
                let compactChars = Array(compactLower)
                var current = 0
                if let first = compactChars.first,
                    sequenceChars.contains(first)
                {
                    current = 1
                }
                if compactChars.count > 1 {
                    for i in 1..<compactChars.count {
                        let prev = sequenceChars.firstIndex(
                            of: compactChars[i - 1])
                        let next = sequenceChars.firstIndex(
                            of: compactChars[i])
                        if let prev, let next, next == prev + 1 {
                            current += 1
                        } else {
                            current = 1
                        }
                        longestSequence = max(longestSequence, current)
                    }
                }
            }
        }
        if longestSequence >= 10
            || (longestSequence >= 8
                && Double(longestSequence)
                    / Double(max(1, compactLower.count)) >= 0.65)
        {
            return weak("連続した文字や数字は使えません")
        }

        var classes = 0
        let valueScalars = Array(value.unicodeScalars)
        if valueScalars.contains(where: { (97...122).contains($0.value) }) {
            classes += 1
        }
        if valueScalars.contains(where: { (65...90).contains($0.value) }) {
            classes += 1
        }
        if valueScalars.contains(where: { (48...57).contains($0.value) }) {
            classes += 1
        }
        if valueScalars.contains(where: {
            CharacterSet.whitespacesAndNewlines.contains($0)
        }) {
            classes += 1
        }
        func isLetter(_ scalar: Unicode.Scalar) -> Bool {
            switch scalar.properties.generalCategory {
            case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter,
                 .modifierLetter, .otherLetter:
                return true
            default:
                return false
            }
        }
        func isNumber(_ scalar: Unicode.Scalar) -> Bool {
            switch scalar.properties.generalCategory {
            case .decimalNumber, .letterNumber, .otherNumber:
                return true
            default:
                return false
            }
        }
        if valueScalars.contains(where: {
            !isLetter($0) && !isNumber($0)
                && !CharacterSet.whitespacesAndNewlines.contains($0)
        }) {
            classes += 1
        }
        if valueScalars.contains(where: { $0.value > 0x7f }) {
            classes += 1
        }

        if valueScalars.allSatisfy({ (48...57).contains($0.value) }),
            charCount < 16
        {
            return weak("数字だけの場合は16文字以上にしてください")
        }
        if valueScalars.allSatisfy({
            (97...122).contains($0.value) || (65...90).contains($0.value)
        }), charCount < 16 {
            return weak("英字だけの場合は16文字以上にしてください")
        }
        if valueScalars.allSatisfy({
            isLetter($0)
                || CharacterSet.whitespacesAndNewlines.contains($0)
        }), words.count < 3, charCount < 16 {
            return weak("単語を3つ以上つなぐか、16文字以上にしてください")
        }
        if classes < 2, charCount < 16 {
            return weak("文字の種類を増やすか、16文字以上にしてください")
        }

        let strong = charCount >= 20 || words.count >= 4
            || (charCount >= 16 && classes >= 3)
        return SyncPassphraseAssessment(
            isAcceptable: true, strength: strong ? "strong" : "fair",
            reason: "")
    }
}
