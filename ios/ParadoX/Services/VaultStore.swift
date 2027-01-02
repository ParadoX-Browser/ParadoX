import Combine
import Foundation
import LocalAuthentication

/// 保管庫の項目です。実形式は Android 版 VaultStore.Entry と
/// PC 版 src/passwords.js に合わせ、id・origin・username・password・
/// updatedAt です（site や note という項目はありません）。
/// 他の端末が付けた未知の項目は `extra` に保持し、保存時に戻します。
public struct VaultEntry: Equatable, Sendable, Identifiable {
    public var id: String
    /// "https://example.com" のようなオリジンです。
    public var origin: String
    public var username: String
    public var password: String
    /// ミリ秒の更新時刻です。
    public var updatedAt: Int64
    /// 未知の項目です。失わないようそのまま保持します。
    public var extra: ParadoxJSONObject

    public init(id: String, origin: String, username: String,
                password: String, updatedAt: Int64,
                extra: ParadoxJSONObject = [:])
    {
        self.id = id
        self.origin = origin
        self.username = username
        self.password = password
        self.updatedAt = updatedAt
        self.extra = extra
    }
}

/// パスワードを含まない項目の要約です。一覧表示に使ってください。
public struct VaultEntrySummary: Equatable, Sendable, Identifiable {
    public var id: String
    public var origin: String
    public var username: String
    public var updatedAt: Int64
}

/// 保管庫まわりの失敗です。コードは Android 版・PC 版の
/// エラー文字列に対応させています。
public enum VaultError: Error, LocalizedError, Equatable {
    case alreadyConfigured
    case pinFormat
    case notConfigured
    case noPIN
    case wrongPIN
    case rateLimited(retryAfterSeconds: Int)
    case locked
    case invalidOrigin
    case invalidEntry
    case entryNotFound
    case biometricUnavailable
    case biometricNotEnrolled
    case biometricFailed
    case storageFailed
    case invalidVault

    public var errorDescription: String? {
        switch self {
        case .alreadyConfigured:
            return "保管庫は既に作成されています"
        case .pinFormat:
            return "PINは4〜12桁の数字にしてください"
        case .notConfigured:
            return "保管庫がまだ作成されていません"
        case .noPIN:
            return "この保管庫にはPINが設定されていません"
        case .wrongPIN:
            return "PINが違います"
        case .rateLimited(let seconds):
            return "試行回数が多いため、\(seconds)秒待ってください"
        case .locked:
            return "保管庫がロックされています"
        case .invalidOrigin:
            return "サイトのURLが不正です"
        case .invalidEntry:
            return "入力内容が不正です"
        case .entryNotFound:
            return "項目が見つかりません"
        case .biometricUnavailable:
            return "生体認証を使えません"
        case .biometricNotEnrolled:
            return "生体認証が登録されていません"
        case .biometricFailed:
            return "生体認証で開けませんでした。PINで開いてください"
        case .storageFailed:
            return "保管庫を保存できませんでした"
        case .invalidVault:
            return "保管庫の形式が不正です"
        }
    }
}

/// 使える生体認証の種類です。
public enum VaultBiometricKind: Equatable, Sendable {
    case none
    case faceID
    case touchID
    case opticID
}

/// パスワード保管庫です。Android 版 VaultStore.java と PC 版
/// src/passwords.js と互換形式です。
///
/// - 項目はランダムな保管庫鍵で AES-256-GCM 暗号化します。
/// - 保管庫鍵は PIN 由来鍵（scrypt N=16384、r=8、p=1）で包みます
///   （v2 の pinWrap）。PIN 自体も平文も保存しません。PIN は
///   保管庫に1つだけです。v1（PIN 由来鍵で直接暗号化）も開けます。
/// - Windows Hello ラップ（helloWrap）は保持だけして使いません。
///   同期へ出すときは外し、取り込むときは端末側のものを残します。
/// - 解錠セッションは24時間（固定期限、延長なし）です。保管庫鍵は
///   期限付きで Keychain（この端末のみ）に保存し、期限切れ・手動
///   ロックで消します。平文の項目はメモリ内だけに持ちます。
/// - Face ID / Touch ID は任意です。生体認証必須の Keychain 項目に
///   保管庫鍵を入れ、端末内だけに閉じます（同期しません）。
///   失敗しても PIN で開けます。
/// - 同期パスフレーズとは別物です。同期の暗号文の中に保管庫の
///   暗号文が入る二重暗号化になります。
@MainActor
public final class VaultStore: ObservableObject {
    /// 解錠セッションの長さです（24時間）。
    public nonisolated static let autoLockInterval: TimeInterval =
        24 * 60 * 60

    private nonisolated static let sessionAccount = "vault.session"
    private nonisolated static let biometricAccount = "vault.biometric"

    @Published public private(set) var isConfigured: Bool = false
    @Published public private(set) var isUnlocked: Bool = false
    @Published public private(set) var hasPIN: Bool = false
    @Published public private(set) var unlockExpiresAt: Date?
    @Published public private(set) var isBiometricEnrolled: Bool = false

    private let directory: URL
    private var vaultKey: Data?
    private var entries: [VaultEntry]?
    private var failedAttempts = 0
    private var lockedUntil: Date?
    private var autoLockTask: Task<Void, Never>?

    /// directory を省略すると Application Support 配下を使います。
    /// 保管庫ファイル名は Android 版と同じ paradox-passwords.json です。
    public init(directory: URL? = nil) {
        if let directory {
            self.directory = directory
        } else {
            let base = FileManager.default.urls(
                for: .applicationSupportDirectory, in: .userDomainMask
            ).first ?? FileManager.default.temporaryDirectory
            self.directory = base.appendingPathComponent(
                "ParadoX", isDirectory: true)
        }
        restoreSession()
        refreshState()
    }

    private var vaultFileURL: URL {
        directory.appendingPathComponent("paradox-passwords.json")
    }

    private var metaFileURL: URL {
        directory.appendingPathComponent("paradox-passwords-meta.json")
    }

    // MARK: - 状態

    /// 解錠中の項目数です。ロック中は nil です。
    public var entryCount: Int? {
        checkExpiry()
        return entries?.count
    }

    /// 保管庫の最終更新時刻（ミリ秒）です。同期の新旧判定に使います。
    public var vaultUpdatedAt: Int64 {
        readMeta().updatedAt
    }

    /// 表示用に状態を読み直します。
    public func refreshState() {
        checkExpiry()
        let vault = readVault()
        isConfigured = vault != nil
        hasPIN = VaultStore.vaultHasPIN(vault)
        isUnlocked = vaultKey != nil
        isBiometricEnrolled = ParadoxKeychain.exists(
            account: VaultStore.biometricAccount)
        if vaultKey == nil {
            unlockExpiresAt = nil
        }
    }

    private nonisolated static func vaultHasPIN(
        _ vault: ParadoxJSONObject?
    ) -> Bool {
        guard let vault else { return false }
        if vault["version"]?.int64Value == 1 { return true }
        return vault["pinWrap"] != nil && vault["pinWrap"] != .null
    }

    private func checkExpiry() {
        if vaultKey != nil, let unlockExpiresAt, Date() >= unlockExpiresAt {
            lock()
        }
    }

    // MARK: - ファイル入出力

    private func readVault() -> ParadoxJSONObject? {
        guard let data = try? Data(contentsOf: vaultFileURL),
            let value = try? ParadoxJSONValue.decode(from: data)
        else { return nil }
        return value.objectValue
    }

    private struct Meta {
        var updatedAt: Int64 = 0
        var tombstones: [ParadoxJSONValue] = []
        var raw: ParadoxJSONObject = [:]
    }

    private func readMeta() -> Meta {
        var meta = Meta()
        if let data = try? Data(contentsOf: metaFileURL),
            let object = (try? ParadoxJSONValue.decode(from: data))?
                .objectValue
        {
            meta.raw = object
            meta.updatedAt = object["updatedAt"]?.int64Value ?? 0
            meta.tombstones = object["tombstones"]?.arrayValue ?? []
            return meta
        }
        if let attributes = try? FileManager.default.attributesOfItem(
            atPath: vaultFileURL.path),
            let modified = attributes[.modificationDate] as? Date
        {
            meta.updatedAt = Int64(modified.timeIntervalSince1970 * 1000)
        }
        return meta
    }

    private func writeMeta(updatedAt: Int64? = nil,
                           tombstones: [ParadoxJSONValue]? = nil)
    {
        var meta = readMeta()
        if let updatedAt { meta.updatedAt = updatedAt }
        if let tombstones { meta.tombstones = tombstones }
        var raw = meta.raw
        raw["updatedAt"] = .int(meta.updatedAt)
        raw["tombstones"] = .array(meta.tombstones)
        guard let data = try? ParadoxJSONValue.object(raw).jsonData()
        else { return }
        try? FileManager.default.createDirectory(
            at: directory, withIntermediateDirectories: true)
        try? data.write(
            to: metaFileURL,
            options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    /// 保管庫を書きます。updatedAtOverride を渡すと、メタの更新時刻を
    /// その値にします（同期取り込みで相手の時刻を保つためです）。
    private func writeVault(
        _ vault: ParadoxJSONObject, updatedAtOverride: Int64? = nil
    ) throws {
        do {
            try FileManager.default.createDirectory(
                at: directory, withIntermediateDirectories: true)
            let data = try ParadoxJSONValue.object(vault).jsonData()
            try data.write(
                to: vaultFileURL,
                options: [
                    .atomic,
                    .completeFileProtectionUntilFirstUserAuthentication,
                ])
        } catch {
            throw VaultError.storageFailed
        }
        writeMeta(
            updatedAt: updatedAtOverride
                ?? Int64(Date().timeIntervalSince1970 * 1000))
        refreshState()
    }

    // MARK: - PIN

    /// PIN の形式（4〜12桁の数字）かどうかです。
    public nonisolated static func isValidPIN(_ pin: String) -> Bool {
        (4...12).contains(pin.count)
            && pin.allSatisfy { $0.isASCII && $0.isNumber }
    }

    /// 新規作成します（v2、PIN ラップ付き）。作成直後は解錠状態です。
    public func setup(pin: String) async throws {
        guard readVault() == nil else { throw VaultError.alreadyConfigured }
        guard VaultStore.isValidPIN(pin) else { throw VaultError.pinFormat }
        let key = try ParadoxCrypto.randomBytes(count: 32)
        let pinWrap = try await Task.detached(priority: .userInitiated) {
            try VaultStore.makePinWrap(pin: pin, vaultKey: key)
        }.value
        let vault: ParadoxJSONObject = [
            "version": .int(2),
            "verifier": .string(ParadoxCrypto.verifierHex(forKey: key)),
            "blob": ParadoxCrypto.jsonValue(
                of: try VaultStore.encryptEntries(key: key, entries: [])),
            "pinWrap": .object(pinWrap),
        ]
        try writeVault(vault)
        adoptOpened(key: key, entries: [])
    }

    /// PIN で解錠します。5回失敗すると60秒待たされます。
    public func unlock(pin: String) async throws {
        if let lockedUntil, Date() < lockedUntil {
            throw VaultError.rateLimited(
                retryAfterSeconds: max(
                    1, Int(ceil(lockedUntil.timeIntervalSinceNow))))
        }
        guard let vault = readVault() else { throw VaultError.notConfigured }
        guard VaultStore.vaultHasPIN(vault) else { throw VaultError.noPIN }
        let opened = await Task.detached(priority: .userInitiated) {
            VaultStore.openWithPIN(pin: pin, vault: vault)
        }.value
        guard let opened else {
            failedAttempts += 1
            if failedAttempts >= 5 {
                lockedUntil = Date().addingTimeInterval(60)
                failedAttempts = 0
            }
            throw VaultError.wrongPIN
        }
        adoptOpened(key: opened.key, entries: opened.entries)
    }

    /// PIN を設定・変更します。解錠中だけ使えます。v1 保管庫は
    /// このときに v2 へ移行します（鍵そのものは変えません）。
    public func setPIN(_ pin: String) async throws {
        checkExpiry()
        guard let key = vaultKey else { throw VaultError.locked }
        guard VaultStore.isValidPIN(pin) else { throw VaultError.pinFormat }
        guard var vault = readVault() else { throw VaultError.notConfigured }
        let pinWrap = try await Task.detached(priority: .userInitiated) {
            try VaultStore.makePinWrap(pin: pin, vaultKey: key)
        }.value
        vault["version"] = .int(2)
        vault.removeValue(forKey: "salt")
        vault["pinWrap"] = .object(pinWrap)
        try writeVault(vault)
    }

    /// ロックします。セッションも消します。生体認証の登録は残ります。
    public func lock() {
        vaultKey = nil
        entries = nil
        unlockExpiresAt = nil
        autoLockTask?.cancel()
        autoLockTask = nil
        ParadoxKeychain.delete(account: VaultStore.sessionAccount)
        refreshState()
    }

    private func adoptOpened(key: Data, entries: [VaultEntry]) {
        failedAttempts = 0
        lockedUntil = nil
        vaultKey = key
        self.entries = entries
        unlockExpiresAt = Date().addingTimeInterval(
            VaultStore.autoLockInterval)
        writeSession()
        armAutoLock()
        refreshState()
    }

    private func armAutoLock() {
        autoLockTask?.cancel()
        guard let unlockExpiresAt else { return }
        let delay = max(0, unlockExpiresAt.timeIntervalSinceNow)
        autoLockTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.lock()
        }
    }

    // MARK: - セッション（24時間、Keychain）

    private func writeSession() {
        guard let vaultKey, let unlockExpiresAt else { return }
        let object: ParadoxJSONObject = [
            "expiresAt": .int(
                Int64(unlockExpiresAt.timeIntervalSince1970 * 1000)),
            "key": .string(vaultKey.base64EncodedString()),
        ]
        // Keychain 自体が端末に閉じた保管場所です。平文ファイルには
        // 置きません。失敗しても解錠自体は続けます（best-effort）。
        if let data = try? ParadoxJSONValue.object(object).jsonData() {
            try? ParadoxKeychain.set(
                data, account: VaultStore.sessionAccount)
        }
    }

    private func restoreSession() {
        guard let data = try? ParadoxKeychain.get(
                account: VaultStore.sessionAccount),
            let object = (try? ParadoxJSONValue.decode(from: data))?
                .objectValue,
            let expiresAtMs = object["expiresAt"]?.int64Value,
            let keyText = object["key"]?.stringValue,
            let key = Data(base64Encoded: keyText), key.count == 32
        else { return }
        let expiresAt = Date(
            timeIntervalSince1970: Double(expiresAtMs) / 1000)
        guard expiresAt > Date(), let vault = readVault(),
            let verifier = vault["verifier"]?.stringValue,
            ParadoxCrypto.verifierMatches(key: key, verifierHex: verifier),
            let blob = ParadoxCrypto.vaultBlob(from: vault["blob"]),
            let opened = try? VaultStore.decryptEntries(key: key, blob: blob)
        else {
            ParadoxKeychain.delete(account: VaultStore.sessionAccount)
            return
        }
        vaultKey = key
        entries = opened
        unlockExpiresAt = expiresAt
        armAutoLock()
    }

    // MARK: - 生体認証（任意、端末内のみ）

    /// 使える生体認証の種類です。
    public func biometricKind() -> VaultBiometricKind {
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(
            .deviceOwnerAuthenticationWithBiometrics, error: &error)
        else { return .none }
        switch context.biometryType {
        case .faceID: return .faceID
        case .touchID: return .touchID
        case .opticID: return .opticID
        default: return .none
        }
    }

    /// 解錠中に呼んでください。生体認証で開けるよう保管庫鍵を
    /// 生体認証必須の Keychain 項目へ入れます。登録前に一度
    /// 生体認証で本人の意思を確認します。
    public func enrollBiometrics() async throws {
        checkExpiry()
        guard let key = vaultKey else { throw VaultError.locked }
        guard biometricKind() != .none else {
            throw VaultError.biometricUnavailable
        }
        let context = LAContext()
        context.localizedReason = "パスワード保管庫を生体認証で開けるようにします"
        do {
            try await context.evaluatePolicy(
                .deviceOwnerAuthenticationWithBiometrics,
                localizedReason: context.localizedReason)
        } catch {
            throw VaultError.biometricFailed
        }
        do {
            let control = try ParadoxKeychain.makeBiometricAccessControl()
            try ParadoxKeychain.set(
                key, account: VaultStore.biometricAccount,
                accessControl: control)
        } catch {
            throw VaultError.biometricUnavailable
        }
        refreshState()
    }

    /// 生体認証で解錠します。失敗したら PIN で開いてください。
    public func unlockWithBiometrics(
        reason: String = "パスワード保管庫を開きます"
    ) async throws {
        guard isBiometricEnrolled else {
            throw VaultError.biometricNotEnrolled
        }
        guard biometricKind() != .none else {
            throw VaultError.biometricUnavailable
        }
        guard let vault = readVault() else { throw VaultError.notConfigured }
        // Keychain の読み取り自体が生体認証画面を出し、呼び出し元を
        // 待たせるため、画面のスレッドでは実行しません。
        let key: Data?
        do {
            key = try await Task.detached(priority: .userInitiated) {
                let context = LAContext()
                context.localizedReason = reason
                return try ParadoxKeychain.get(
                    account: VaultStore.biometricAccount, context: context)
            }.value
        } catch {
            throw VaultError.biometricFailed
        }
        guard let key, key.count == 32,
            let verifier = vault["verifier"]?.stringValue,
            ParadoxCrypto.verifierMatches(key: key, verifierHex: verifier),
            let blob = ParadoxCrypto.vaultBlob(from: vault["blob"]),
            let opened = try? VaultStore.decryptEntries(key: key, blob: blob)
        else { throw VaultError.biometricFailed }
        adoptOpened(key: key, entries: opened)
    }

    /// 生体認証の登録を消します。
    public func clearBiometrics() {
        ParadoxKeychain.delete(account: VaultStore.biometricAccount)
        refreshState()
    }

    // MARK: - 項目操作

    /// 解錠中の全項目です。ロック中は nil です。
    public func listEntries() -> [VaultEntry]? {
        checkExpiry()
        return entries
    }

    /// パスワードを含まない一覧です。ロック中は nil です。
    public func entrySummaries() -> [VaultEntrySummary]? {
        listEntries()?.map {
            VaultEntrySummary(id: $0.id, origin: $0.origin,
                              username: $0.username,
                              updatedAt: $0.updatedAt)
        }
    }

    /// URL からオリジンを取り出します。http / https 以外は nil です。
    /// 既定ポートは落とします（Android 版 originOf と同じ）。
    public nonisolated static func origin(of urlString: String) -> String? {
        guard let url = URL(string: urlString),
            let scheme = url.scheme?.lowercased(),
            scheme == "https" || scheme == "http",
            var host = url.host, !host.isEmpty
        else { return nil }
        host = host.lowercased()
        if host.contains(":") { host = "[\(host)]" }
        if let port = url.port,
            !(scheme == "https" && port == 443),
            !(scheme == "http" && port == 80)
        {
            return "\(scheme)://\(host):\(port)"
        }
        return "\(scheme)://\(host)"
    }

    /// 追加または上書きです（同じ origin + username）。
    @discardableResult
    public func save(
        origin: String, username: String, password: String
    ) throws -> VaultEntry {
        checkExpiry()
        guard var current = entries else { throw VaultError.locked }
        guard let clean = VaultStore.origin(of: origin) else {
            throw VaultError.invalidOrigin
        }
        guard !password.isEmpty else { throw VaultError.invalidEntry }
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        if let index = current.firstIndex(where: {
            $0.origin == clean && $0.username == username
        }) {
            current[index].password = password
            current[index].updatedAt = now
            try persist(current)
            entries = current
            return current[index]
        }
        let idBytes = try ParadoxCrypto.randomBytes(count: 8)
        let entry = VaultEntry(
            id: "pw-" + ParadoxCrypto.hexString(idBytes),
            origin: clean, username: username, password: password,
            updatedAt: now)
        current.append(entry)
        try persist(current)
        entries = current
        return entry
    }

    /// id 指定で項目を書き換えます。
    @discardableResult
    public func update(
        id: String, origin: String, username: String, password: String
    ) throws -> VaultEntry {
        checkExpiry()
        guard var current = entries else { throw VaultError.locked }
        guard let clean = VaultStore.origin(of: origin) else {
            throw VaultError.invalidOrigin
        }
        guard !password.isEmpty else { throw VaultError.invalidEntry }
        guard let index = current.firstIndex(where: { $0.id == id }) else {
            throw VaultError.entryNotFound
        }
        current[index].origin = clean
        current[index].username = username
        current[index].password = password
        current[index].updatedAt = Int64(Date().timeIntervalSince1970 * 1000)
        try persist(current)
        entries = current
        return current[index]
    }

    /// 項目を消します。削除が同期で伝わるよう墓標を残します。
    @discardableResult
    public func remove(id: String) throws -> Bool {
        checkExpiry()
        guard var current = entries else { throw VaultError.locked }
        let before = current.count
        current.removeAll { $0.id == id }
        guard current.count != before else { return false }
        try persist(current)
        entries = current
        let tombstone: ParadoxJSONValue = .object([
            "id": .string(id),
            "deletedAt": .int(Int64(Date().timeIntervalSince1970 * 1000)),
        ])
        writeMeta(tombstones: SyncEngine.mergeTombstones(
            readMeta().tombstones, [tombstone]))
        return true
    }

    /// オリジンに合う項目です。ロック中は空です。
    public func matching(origin: String) -> [VaultEntry] {
        checkExpiry()
        guard let entries, let clean = VaultStore.origin(of: origin)
        else { return [] }
        return entries.filter { $0.origin == clean }
    }

    /// 自動入力用に1件取り出します。オリジンが合わない項目は
    /// 返しません（PC 版 credential と同じ）。
    public func credential(id: String?, origin: String) -> VaultEntry? {
        checkExpiry()
        guard let entries, let clean = VaultStore.origin(of: origin)
        else { return nil }
        let entry = id.flatMap { wanted in
            entries.first { $0.id == wanted }
        } ?? entries.first { $0.origin == clean }
        guard let entry, entry.origin == clean else { return nil }
        return entry
    }

    private func persist(_ newEntries: [VaultEntry]) throws {
        checkExpiry()
        guard var vault = readVault(), let key = vaultKey
        else { throw VaultError.locked }
        vault["blob"] = ParadoxCrypto.jsonValue(
            of: try VaultStore.encryptEntries(key: key, entries: newEntries))
        try writeVault(vault)
    }

    // MARK: - 同期への出し入れ

    /// 同期へ出す形です（helloWrap を外した暗号文のコピー）。
    /// 未知のトップレベル項目は保持します。無ければ nil です。
    public func exportForSync() -> ParadoxJSONObject? {
        guard var vault = readVault() else { return nil }
        vault.removeValue(forKey: "helloWrap")
        return vault
    }

    /// 削除の墓標です。ペイロードの passwordVaultTombstones へ
    /// そのまま入れてください。
    public func tombstonesForSync() -> [ParadoxJSONValue] {
        readMeta().tombstones
    }

    /// 同期で受け取った墓標を取り込みます（union します）。
    public func setTombstonesFromSync(_ tombstones: [ParadoxJSONValue]) {
        writeMeta(tombstones: SyncEngine.mergeTombstones(
            readMeta().tombstones, tombstones))
    }

    /// 同期から受け取った保管庫を取り込みます
    /// （Android 版 adoptSyncedVault / PC 版 adoptSyncedVault と同じ）。
    ///
    /// 解錠中で同じ保管庫鍵なら項目単位でマージします（id 単位で
    /// updatedAt が新しい側、墓標で削除伝播）。ロック中・鍵が違う
    /// 場合は新しい側を丸ごと採用し、端末側の helloWrap は残します。
    /// 戻り値は、ローカルが変わって再同期が要るかどうかです。
    @discardableResult
    public func importFromSync(
        _ incoming: ParadoxJSONObject?, updatedAt incomingUpdatedAt: Int64,
        tombstones: [ParadoxJSONValue]
    ) -> Bool {
        guard var incoming, incoming["blob"] != nil else { return false }
        incoming.removeValue(forKey: "helloWrap")
        guard let local = readVault() else {
            try? writeVault(
                incoming, updatedAtOverride: max(incomingUpdatedAt, 1))
            setTombstonesFromSync(tombstones)
            return false
        }
        var localForSync = local
        localForSync.removeValue(forKey: "helloWrap")
        if localForSync == incoming {
            setTombstonesFromSync(tombstones)
            return false
        }
        checkExpiry()
        if let key = vaultKey, let current = entries,
            let blob = ParadoxCrypto.vaultBlob(from: incoming["blob"]),
            let remote = try? VaultStore.decryptEntries(key: key, blob: blob)
        {
            let merged = VaultStore.mergeEntries(
                local: current, remote: remote, tombstones: tombstones)
            let changed = merged != current
            if (try? persist(merged)) != nil {
                entries = merged
            }
            setTombstonesFromSync(tombstones)
            return changed
        }
        if incomingUpdatedAt >= vaultUpdatedAt {
            let wasUnlocked = vaultKey != nil
            var next = incoming
            if let helloWrap = local["helloWrap"], next["helloWrap"] == nil {
                next["helloWrap"] = helloWrap
            }
            try? writeVault(
                next, updatedAtOverride: max(incomingUpdatedAt, 1))
            if wasUnlocked, let key = vaultKey {
                if let blob = ParadoxCrypto.vaultBlob(from: next["blob"]),
                    let opened = try? VaultStore.decryptEntries(
                        key: key, blob: blob)
                {
                    entries = opened
                } else {
                    lock()
                }
            }
        }
        setTombstonesFromSync(tombstones)
        return false
    }

    /// 同じ保管庫の項目マージです。id 単位 union で updatedAt が
    /// 新しい側が勝ち、墓標以降に更新されていない項目は消えます。
    public nonisolated static func mergeEntries(
        local: [VaultEntry], remote: [VaultEntry],
        tombstones: [ParadoxJSONValue]
    ) -> [VaultEntry] {
        var deleted: [String: Int64] = [:]
        for tombstone in tombstones {
            guard let object = tombstone.objectValue,
                let id = object["id"]?.stringValue
            else { continue }
            deleted[id] = max(
                deleted[id] ?? Int64.min,
                object["deletedAt"]?.int64Value ?? 0)
        }
        var byID: [String: VaultEntry] = [:]
        var order: [String] = []
        for entry in remote {
            if byID[entry.id] == nil { order.append(entry.id) }
            byID[entry.id] = entry
        }
        for entry in local {
            if byID[entry.id] == nil { order.append(entry.id) }
            if let other = byID[entry.id] {
                if entry.updatedAt >= other.updatedAt {
                    byID[entry.id] = entry
                }
            } else {
                byID[entry.id] = entry
            }
        }
        return order.compactMap { byID[$0] }.filter { entry in
            guard let deletedAt = deleted[entry.id] else { return true }
            return deletedAt < entry.updatedAt
        }
    }

    // MARK: - 暗号の組み立て（PC 版・Android 版互換）

    private nonisolated static func makePinWrap(
        pin: String, vaultKey: Data
    ) throws -> ParadoxJSONObject {
        let salt = try ParadoxCrypto.randomBytes(count: 16)
        let pinKey = try ParadoxCrypto.deriveKey(passphrase: pin, salt: salt)
        return [
            "salt": .string(salt.base64EncodedString()),
            "verifier": .string(ParadoxCrypto.verifierHex(forKey: pinKey)),
            "wrappedKey": ParadoxCrypto.jsonValue(
                of: try ParadoxCrypto.encryptVaultData(
                    key: pinKey, plaintext: vaultKey)),
        ]
    }

    /// PIN で保管庫を開きます。v1 と v2（wrappedKey 無しの移行形を
    /// 含む）の両方に対応します。失敗したら nil です。
    private nonisolated static func openWithPIN(
        pin: String, vault: ParadoxJSONObject
    ) -> (key: Data, entries: [VaultEntry])? {
        do {
            if vault["version"]?.int64Value == 1 {
                guard let saltText = vault["salt"]?.stringValue,
                    let salt = Data(base64Encoded: saltText),
                    let verifier = vault["verifier"]?.stringValue
                else { return nil }
                let key = try ParadoxCrypto.deriveKey(
                    passphrase: pin, salt: salt)
                guard ParadoxCrypto.verifierMatches(
                    key: key, verifierHex: verifier),
                    let blob = ParadoxCrypto.vaultBlob(from: vault["blob"])
                else { return nil }
                return (key, try decryptEntries(key: key, blob: blob))
            }
            guard let pinWrap = vault["pinWrap"]?.objectValue,
                let saltText = pinWrap["salt"]?.stringValue,
                let salt = Data(base64Encoded: saltText),
                let pinVerifier = pinWrap["verifier"]?.stringValue,
                let verifier = vault["verifier"]?.stringValue
            else { return nil }
            let pinKey = try ParadoxCrypto.deriveKey(
                passphrase: pin, salt: salt)
            guard ParadoxCrypto.verifierMatches(
                key: pinKey, verifierHex: pinVerifier)
            else { return nil }
            // 移行済み v1 は wrappedKey が無く、PIN 由来鍵が保管庫鍵です。
            let candidate: Data
            if let wrapped = ParadoxCrypto.vaultBlob(
                from: pinWrap["wrappedKey"])
            {
                candidate = try ParadoxCrypto.decryptVaultData(
                    key: pinKey, blob: wrapped)
            } else {
                candidate = pinKey
            }
            guard candidate.count == 32,
                ParadoxCrypto.verifierMatches(
                    key: candidate, verifierHex: verifier),
                let blob = ParadoxCrypto.vaultBlob(from: vault["blob"])
            else { return nil }
            return (candidate, try decryptEntries(key: candidate, blob: blob))
        } catch {
            return nil
        }
    }

    private nonisolated static func encryptEntries(
        key: Data, entries: [VaultEntry]
    ) throws -> ParadoxVaultBlob {
        let array: [ParadoxJSONValue] = entries.map { entry in
            var object = entry.extra
            object["id"] = .string(entry.id)
            object["origin"] = .string(entry.origin)
            object["username"] = .string(entry.username)
            object["password"] = .string(entry.password)
            object["updatedAt"] = .int(entry.updatedAt)
            return .object(object)
        }
        let plaintext = try ParadoxJSONValue.array(array).jsonData()
        return try ParadoxCrypto.encryptVaultData(
            key: key, plaintext: plaintext)
    }

    private nonisolated static func decryptEntries(
        key: Data, blob: ParadoxVaultBlob
    ) throws -> [VaultEntry] {
        let plaintext = try ParadoxCrypto.decryptVaultData(
            key: key, blob: blob)
        let value = try ParadoxJSONValue.decode(from: plaintext)
        guard let array = value.arrayValue else {
            throw VaultError.invalidVault
        }
        return array.compactMap { item in
            guard var object = item.objectValue else { return nil }
            let entry = VaultEntry(
                id: object["id"]?.stringValue ?? "",
                origin: object["origin"]?.stringValue ?? "",
                username: object["username"]?.stringValue ?? "",
                password: object["password"]?.stringValue ?? "",
                updatedAt: object["updatedAt"]?.int64Value ?? 0,
                extra: [:])
            for field in ["id", "origin", "username", "password",
                          "updatedAt"]
            {
                object.removeValue(forKey: field)
            }
            var withExtra = entry
            withExtra.extra = object
            return withExtra
        }
    }
}
