import CryptoKit
import Foundation
import LocalAuthentication
import Security

/// 同期ペイロードや保管庫など、形式を固定せずに保持する JSON 値です。
///
/// Android 版・PC 版が送ってくる未知の項目を落とさないために使います。
/// 数値は PC 版（JavaScript）と同じく倍精度で保持します。ミリ秒の
/// タイムスタンプ程度の整数は正確に表せます。
public enum ParadoxJSONValue: Equatable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([ParadoxJSONValue])
    case object([String: ParadoxJSONValue])

    /// 整数から作ります。
    public static func int(_ value: Int64) -> ParadoxJSONValue {
        .number(Double(value))
    }

    /// オブジェクトの場合にその辞書を返します。
    public var objectValue: [String: ParadoxJSONValue]? {
        if case .object(let value) = self { return value }
        return nil
    }

    /// 配列の場合にその要素を返します。
    public var arrayValue: [ParadoxJSONValue]? {
        if case .array(let value) = self { return value }
        return nil
    }

    /// 文字列の場合にその値を返します。
    public var stringValue: String? {
        if case .string(let value) = self { return value }
        return nil
    }

    /// 真偽値の場合にその値を返します。
    public var boolValue: Bool? {
        if case .bool(let value) = self { return value }
        return nil
    }

    /// 数値の場合にその値を返します。
    public var numberValue: Double? {
        if case .number(let value) = self { return value }
        return nil
    }

    /// 数値の場合に整数へ切り捨てて返します（Android の optLong 相当です）。
    public var int64Value: Int64? {
        guard let value = numberValue, value.isFinite else { return nil }
        if value >= Double(Int64.max) { return Int64.max }
        if value <= Double(Int64.min) { return Int64.min }
        return Int64(value)
    }

    /// オブジェクトの項目を取り出します。オブジェクトでなければ nil です。
    public subscript(key: String) -> ParadoxJSONValue? {
        objectValue?[key]
    }

    /// JSON データへ変換します。キーは安定のため整列します。
    public func jsonData() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(self)
    }

    /// JSON データから読み取ります。
    public static func decode(from data: Data) throws -> ParadoxJSONValue {
        try JSONDecoder().decode(ParadoxJSONValue.self, from: data)
    }
}

extension ParadoxJSONValue: Codable {
    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Double.self) {
            self = .number(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([ParadoxJSONValue].self) {
            self = .array(value)
        } else if let value = try? container.decode(
            [String: ParadoxJSONValue].self)
        {
            self = .object(value)
        } else {
            throw DecodingError.dataCorruptedError(
                in: container, debugDescription: "JSON値として読めません")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null:
            try container.encodeNil()
        case .bool(let value):
            try container.encode(value)
        case .number(let value):
            guard value.isFinite else {
                throw EncodingError.invalidValue(
                    value,
                    EncodingError.Context(
                        codingPath: container.codingPath,
                        debugDescription: "有限でない数値はJSONにできません"))
            }
            // 整数として表せるものは整数表記で出します（時刻など）。
            if value == value.rounded(),
                value >= -9223372036854775808.0,
                value < 9223372036854775808.0
            {
                try container.encode(Int64(value))
            } else {
                try container.encode(value)
            }
        case .string(let value):
            try container.encode(value)
        case .array(let value):
            try container.encode(value)
        case .object(let value):
            try container.encode(value)
        }
    }
}

/// JSON オブジェクト（同期ペイロードや保管庫の入れ物）です。
public typealias ParadoxJSONObject = [String: ParadoxJSONValue]

/// 暗号まわりの失敗です。秘密そのものはメッセージに含めません。
public enum ParadoxCryptoError: Error, LocalizedError, Equatable {
    case invalidParameters
    case invalidBlobFormat
    case decryptionFailed
    case randomGenerationFailed
    case keychain(OSStatus)

    public var errorDescription: String? {
        switch self {
        case .invalidParameters:
            return "暗号処理のパラメータが不正です"
        case .invalidBlobFormat:
            return "暗号化データの形式が不正です"
        case .decryptionFailed:
            return "復号できません（パスフレーズやPINが違う可能性）"
        case .randomGenerationFailed:
            return "乱数を生成できませんでした"
        case .keychain:
            return "Keychainへアクセスできませんでした"
        }
    }
}

/// 同期 blob です。Android 版 SyncClient.encryptData と PC 版
/// src/sync.js の encryptSyncData と同じ形式です。
/// `data` は base64 で、中身は authTag（16バイト）＋暗号文です。
public struct ParadoxSyncBlob: Codable, Equatable, Sendable {
    public var v: Int
    public var kdf: String
    public var cipher: String
    public var salt: String
    public var iv: String
    public var data: String

    public init(v: Int, kdf: String, cipher: String,
                salt: String, iv: String, data: String)
    {
        self.v = v
        self.kdf = kdf
        self.cipher = cipher
        self.salt = salt
        self.iv = iv
        self.data = data
    }

    /// JSON 文字列として取り出します。
    public func jsonString() throws -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        let data = try encoder.encode(self)
        guard let text = String(data: data, encoding: .utf8) else {
            throw ParadoxCryptoError.invalidBlobFormat
        }
        return text
    }

    /// JSON 文字列から読み取ります。
    public init(jsonString: String) throws {
        guard let data = jsonString.data(using: .utf8) else {
            throw ParadoxCryptoError.invalidBlobFormat
        }
        self = try JSONDecoder().decode(ParadoxSyncBlob.self, from: data)
    }
}

/// 保管庫 blob です。Android 版 VaultStore.encryptBytes と PC 版
/// src/passwords.js の encryptBytes と同じく、iv・tag・data を
/// 分けて base64 で持ちます。
public struct ParadoxVaultBlob: Codable, Equatable, Sendable {
    public var iv: String
    public var tag: String
    public var data: String

    public init(iv: String, tag: String, data: String) {
        self.iv = iv
        self.tag = tag
        self.data = data
    }
}

/// ParadoX 共通の暗号処理です。
///
/// - 鍵導出は scrypt（N=16384、r=8、p=1、32バイト）です。CryptoKit に
///   scrypt が無いため、RFC 7914 の手順（PBKDF2-HMAC-SHA256、
///   ROMix、BlockMix、Salsa20/8 コア）を自前で実装しています。
///   Android 版 Scrypt.java と同じ手順です。
/// - 暗号は AES-256-GCM（CryptoKit）で、認証タグは16バイトです。
/// - scrypt は重い処理です。画面を止めないよう、呼び出し側で
///   バックグラウンド実行にしてください。
public enum ParadoxCrypto {
    /// 同期・保管庫で共通の scrypt パラメータです。
    public static let scryptN = 16384
    public static let scryptR = 8
    public static let scryptP = 1
    public static let derivedKeyLength = 32

    // MARK: - 乱数

    /// 暗号用乱数を生成します。
    public static func randomBytes(count: Int) throws -> Data {
        guard count > 0 else { throw ParadoxCryptoError.invalidParameters }
        var bytes = [UInt8](repeating: 0, count: count)
        let status = SecRandomCopyBytes(kSecRandomDefault, count, &bytes)
        guard status == errSecSuccess else {
            throw ParadoxCryptoError.randomGenerationFailed
        }
        return Data(bytes)
    }

    // MARK: - scrypt

    /// パスフレーズ（または PIN）から共通パラメータで鍵を導出します。
    /// 文字列は UTF-8 で扱います（Android 版・PC 版と同じです）。
    public static func deriveKey(passphrase: String, salt: Data) throws -> Data {
        try scrypt(
            password: Data(passphrase.utf8), salt: salt,
            n: scryptN, r: scryptR, p: scryptP, derivedKeyLength: derivedKeyLength)
    }

    /// scrypt（RFC 7914）です。
    public static func scrypt(
        password: Data, salt: Data, n: Int, r: Int, p: Int,
        derivedKeyLength: Int
    ) throws -> Data {
        // パラメータ検証です。異常な値で大量のメモリを確保しないよう
        // 上限も設けます（通常利用は N=16384、r=8、p=1 です）。
        guard n > 1, (n & (n - 1)) == 0, r > 0, p > 0, derivedKeyLength > 0,
            n <= 1 << 20, r <= 32, p <= 32, derivedKeyLength <= 1024
        else { throw ParadoxCryptoError.invalidParameters }
        let blockBytes = 128 * r
        guard blockBytes * n <= 256 * 1024 * 1024,
            blockBytes * p <= 256 * 1024 * 1024
        else { throw ParadoxCryptoError.invalidParameters }

        var b = pbkdf2HmacSha256(
            password: password, salt: salt, iterations: 1,
            derivedKeyLength: p * blockBytes)
        let blockInts = 32 * r
        var x = [UInt32](repeating: 0, count: blockInts)
        var y = [UInt32](repeating: 0, count: blockInts)
        var v = [UInt32](repeating: 0, count: blockInts * n)
        b.withUnsafeMutableBytes { rawB in
            guard let baseB = rawB.baseAddress else { return }
            x.withUnsafeMutableBufferPointer { bufX in
                y.withUnsafeMutableBufferPointer { bufY in
                    v.withUnsafeMutableBufferPointer { bufV in
                        guard let px = bufX.baseAddress,
                            let py = bufY.baseAddress,
                            let pv = bufV.baseAddress
                        else { return }
                        for i in 0..<p {
                            let offset = i * blockBytes
                            for k in 0..<blockInts {
                                px[k] = loadLittleEndianUInt32(
                                    baseB, offset + k * 4)
                            }
                            roMix(x: px, y: py, v: pv, n: n, r: r)
                            for k in 0..<blockInts {
                                storeLittleEndianUInt32(
                                    px[k], baseB, offset + k * 4)
                            }
                        }
                    }
                }
            }
        }
        return pbkdf2HmacSha256(
            password: password, salt: b, iterations: 1,
            derivedKeyLength: derivedKeyLength)
    }

    private static func loadLittleEndianUInt32(
        _ base: UnsafeMutableRawPointer, _ offset: Int
    ) -> UInt32 {
        let p = base.advanced(by: offset)
        return UInt32(p.load(fromByteOffset: 0, as: UInt8.self))
            | UInt32(p.load(fromByteOffset: 1, as: UInt8.self)) << 8
            | UInt32(p.load(fromByteOffset: 2, as: UInt8.self)) << 16
            | UInt32(p.load(fromByteOffset: 3, as: UInt8.self)) << 24
    }

    private static func storeLittleEndianUInt32(
        _ value: UInt32, _ base: UnsafeMutableRawPointer, _ offset: Int
    ) {
        let p = base.advanced(by: offset)
        p.storeBytes(of: UInt8(value & 0xff), toByteOffset: 0, as: UInt8.self)
        p.storeBytes(
            of: UInt8((value >> 8) & 0xff), toByteOffset: 1, as: UInt8.self)
        p.storeBytes(
            of: UInt8((value >> 16) & 0xff), toByteOffset: 2, as: UInt8.self)
        p.storeBytes(
            of: UInt8((value >> 24) & 0xff), toByteOffset: 3, as: UInt8.self)
    }

    /// PBKDF2-HMAC-SHA256 です。scrypt の前後で使います。
    private static func pbkdf2HmacSha256(
        password: Data, salt: Data, iterations: Int, derivedKeyLength: Int
    ) -> Data {
        // HMAC では空鍵と 0 バイト1つは等価です（Android 版と同じ扱い）。
        let key = SymmetricKey(data: password.isEmpty ? Data([0]) : password)
        var out = Data()
        out.reserveCapacity(derivedKeyLength)
        var blockIndex: UInt32 = 1
        while out.count < derivedKeyLength {
            var message = salt
            message.append(UInt8((blockIndex >> 24) & 0xff))
            message.append(UInt8((blockIndex >> 16) & 0xff))
            message.append(UInt8((blockIndex >> 8) & 0xff))
            message.append(UInt8(blockIndex & 0xff))
            var u = hmacSha256(key: key, message: message)
            var t = [UInt8](u)
            if iterations > 1 {
                for _ in 1..<iterations {
                    u = hmacSha256(key: key, message: u)
                    for i in t.indices { t[i] ^= u[u.startIndex + i] }
                }
            }
            let take = min(t.count, derivedKeyLength - out.count)
            out.append(contentsOf: t[..<take])
            blockIndex += 1
        }
        return out
    }

    private static func hmacSha256(key: SymmetricKey, message: Data) -> Data {
        let code = HMAC<SHA256>.authenticationCode(for: message, using: key)
        return code.withUnsafeBytes { Data($0) }
    }

    /// ROMix です（RFC 7914）。
    private static func roMix(
        x: UnsafeMutablePointer<UInt32>, y: UnsafeMutablePointer<UInt32>,
        v: UnsafeMutablePointer<UInt32>, n: Int, r: Int
    ) {
        let blockInts = 32 * r
        for i in 0..<n {
            v.advanced(by: i * blockInts).update(from: x, count: blockInts)
            blockMix(b: x, y: y, r: r)
        }
        let mask = UInt32(n - 1)
        for _ in 0..<n {
            let j = Int(x[(2 * r - 1) * 16] & mask)
            let vj = v.advanced(by: j * blockInts)
            for k in 0..<blockInts { x[k] ^= vj[k] }
            blockMix(b: x, y: y, r: r)
        }
    }

    /// BlockMix です（RFC 7914）。
    private static func blockMix(
        b: UnsafeMutablePointer<UInt32>, y: UnsafeMutablePointer<UInt32>, r: Int
    ) {
        var x = [UInt32](repeating: 0, count: 16)
        x.withUnsafeMutableBufferPointer { buf in
            guard let px = buf.baseAddress else { return }
            px.update(from: b.advanced(by: (2 * r - 1) * 16), count: 16)
            for i in 0..<(2 * r) {
                let bi = b.advanced(by: i * 16)
                for k in 0..<16 { px[k] ^= bi[k] }
                salsa208(px)
                y.advanced(by: i * 16).update(from: px, count: 16)
            }
        }
        for i in 0..<r {
            b.advanced(by: i * 16).update(from: y.advanced(by: (2 * i) * 16),
                                           count: 16)
            b.advanced(by: (r + i) * 16)
                .update(from: y.advanced(by: (2 * i + 1) * 16), count: 16)
        }
    }

    /// Salsa20/8 コアです（RFC 7914）。16語をその場で変換します。
    private static func salsa208(_ x: UnsafeMutablePointer<UInt32>) {
        var x0 = x[0], x1 = x[1], x2 = x[2], x3 = x[3]
        var x4 = x[4], x5 = x[5], x6 = x[6], x7 = x[7]
        var x8 = x[8], x9 = x[9], x10 = x[10], x11 = x[11]
        var x12 = x[12], x13 = x[13], x14 = x[14], x15 = x[15]
        let o0 = x0, o1 = x1, o2 = x2, o3 = x3
        let o4 = x4, o5 = x5, o6 = x6, o7 = x7
        let o8 = x8, o9 = x9, o10 = x10, o11 = x11
        let o12 = x12, o13 = x13, o14 = x14, o15 = x15
        func rotate(_ v: UInt32, _ bits: UInt32) -> UInt32 {
            (v << bits) | (v >> (32 - bits))
        }
        for _ in stride(from: 0, to: 8, by: 2) {
            x4 ^= rotate(x0 &+ x12, 7)
            x8 ^= rotate(x4 &+ x0, 9)
            x12 ^= rotate(x8 &+ x4, 13)
            x0 ^= rotate(x12 &+ x8, 18)
            x9 ^= rotate(x5 &+ x1, 7)
            x13 ^= rotate(x9 &+ x5, 9)
            x1 ^= rotate(x13 &+ x9, 13)
            x5 ^= rotate(x1 &+ x13, 18)
            x14 ^= rotate(x10 &+ x6, 7)
            x2 ^= rotate(x14 &+ x10, 9)
            x6 ^= rotate(x2 &+ x14, 13)
            x10 ^= rotate(x6 &+ x2, 18)
            x3 ^= rotate(x15 &+ x11, 7)
            x7 ^= rotate(x3 &+ x15, 9)
            x11 ^= rotate(x7 &+ x3, 13)
            x15 ^= rotate(x11 &+ x7, 18)
            x1 ^= rotate(x0 &+ x3, 7)
            x2 ^= rotate(x1 &+ x0, 9)
            x3 ^= rotate(x2 &+ x1, 13)
            x0 ^= rotate(x3 &+ x2, 18)
            x6 ^= rotate(x5 &+ x4, 7)
            x7 ^= rotate(x6 &+ x5, 9)
            x4 ^= rotate(x7 &+ x6, 13)
            x5 ^= rotate(x4 &+ x7, 18)
            x11 ^= rotate(x10 &+ x9, 7)
            x8 ^= rotate(x11 &+ x10, 9)
            x9 ^= rotate(x8 &+ x11, 13)
            x10 ^= rotate(x9 &+ x8, 18)
            x12 ^= rotate(x15 &+ x14, 7)
            x13 ^= rotate(x12 &+ x15, 9)
            x14 ^= rotate(x13 &+ x12, 13)
            x15 ^= rotate(x14 &+ x13, 18)
        }
        x[0] = x0 &+ o0
        x[1] = x1 &+ o1
        x[2] = x2 &+ o2
        x[3] = x3 &+ o3
        x[4] = x4 &+ o4
        x[5] = x5 &+ o5
        x[6] = x6 &+ o6
        x[7] = x7 &+ o7
        x[8] = x8 &+ o8
        x[9] = x9 &+ o9
        x[10] = x10 &+ o10
        x[11] = x11 &+ o11
        x[12] = x12 &+ o12
        x[13] = x13 &+ o13
        x[14] = x14 &+ o14
        x[15] = x15 &+ o15
    }

    // MARK: - AES-256-GCM

    /// AES-256-GCM で暗号化します。iv を省略すると乱数で作ります。
    public static func seal(
        key: Data, plaintext: Data, iv: Data? = nil
    ) throws -> (iv: Data, tag: Data, ciphertext: Data) {
        guard key.count == 32 else {
            throw ParadoxCryptoError.invalidParameters
        }
        let nonceData = try iv ?? randomBytes(count: 12)
        guard nonceData.count == 12 else {
            throw ParadoxCryptoError.invalidParameters
        }
        do {
            let nonce = try AES.GCM.Nonce(data: nonceData)
            let box = try AES.GCM.seal(
                plaintext, using: SymmetricKey(data: key), nonce: nonce)
            return (nonceData, box.tag, box.ciphertext)
        } catch let error as ParadoxCryptoError {
            throw error
        } catch {
            throw ParadoxCryptoError.invalidParameters
        }
    }

    /// AES-256-GCM で復号します。タグが合わなければ失敗します。
    public static func open(
        key: Data, iv: Data, tag: Data, ciphertext: Data
    ) throws -> Data {
        guard key.count == 32, iv.count == 12, tag.count == 16 else {
            throw ParadoxCryptoError.invalidBlobFormat
        }
        do {
            let nonce = try AES.GCM.Nonce(data: iv)
            let box = try AES.GCM.SealedBox(
                nonce: nonce, ciphertext: ciphertext, tag: tag)
            return try AES.GCM.open(box, using: SymmetricKey(data: key))
        } catch {
            throw ParadoxCryptoError.decryptionFailed
        }
    }

    // MARK: - 同期 blob

    /// 同期ペイロードを暗号化して blob にします。
    public static func encryptSyncPayload(
        _ payload: ParadoxJSONObject, passphrase: String
    ) throws -> ParadoxSyncBlob {
        let plaintext = try ParadoxJSONValue.object(payload).jsonData()
        return try encryptSyncData(plaintext, passphrase: passphrase)
    }

    /// 任意のバイト列を同期 blob 形式で暗号化します。
    public static func encryptSyncData(
        _ plaintext: Data, passphrase: String
    ) throws -> ParadoxSyncBlob {
        let salt = try randomBytes(count: 16)
        let key = try deriveKey(passphrase: passphrase, salt: salt)
        let sealed = try seal(key: key, plaintext: plaintext)
        // 形式は data = authTag || ciphertext です（PC 版と同じ）。
        var raw = sealed.tag
        raw.append(sealed.ciphertext)
        return ParadoxSyncBlob(
            v: 1, kdf: "scrypt", cipher: "aes-256-gcm",
            salt: salt.base64EncodedString(),
            iv: sealed.iv.base64EncodedString(),
            data: raw.base64EncodedString())
    }

    /// 同期 blob を復号してペイロードを取り出します。
    public static func decryptSyncPayload(
        _ blob: ParadoxSyncBlob, passphrase: String
    ) throws -> ParadoxJSONObject {
        let plaintext = try decryptSyncData(blob, passphrase: passphrase)
        let value: ParadoxJSONValue
        do {
            value = try ParadoxJSONValue.decode(from: plaintext)
        } catch {
            throw ParadoxCryptoError.invalidBlobFormat
        }
        guard let object = value.objectValue else {
            throw ParadoxCryptoError.invalidBlobFormat
        }
        return object
    }

    /// 同期 blob を復号してバイト列を取り出します。
    public static func decryptSyncData(
        _ blob: ParadoxSyncBlob, passphrase: String
    ) throws -> Data {
        guard blob.v == 1, blob.kdf == "scrypt",
            blob.cipher == "aes-256-gcm",
            let salt = Data(base64Encoded: blob.salt), salt.count >= 8,
            let iv = Data(base64Encoded: blob.iv), iv.count == 12,
            let raw = Data(base64Encoded: blob.data), raw.count >= 17
        else { throw ParadoxCryptoError.invalidBlobFormat }
        let key = try deriveKey(passphrase: passphrase, salt: salt)
        let tag = raw.prefix(16)
        let ciphertext = raw.dropFirst(16)
        return try open(
            key: key, iv: iv, tag: Data(tag), ciphertext: Data(ciphertext))
    }

    // MARK: - 保管庫 blob

    /// バイト列を保管庫 blob 形式（iv・tag・data 分離）で暗号化します。
    public static func encryptVaultData(
        key: Data, plaintext: Data
    ) throws -> ParadoxVaultBlob {
        let sealed = try seal(key: key, plaintext: plaintext)
        return ParadoxVaultBlob(
            iv: sealed.iv.base64EncodedString(),
            tag: sealed.tag.base64EncodedString(),
            data: sealed.ciphertext.base64EncodedString())
    }

    /// 保管庫 blob を復号します。
    public static func decryptVaultData(
        key: Data, blob: ParadoxVaultBlob
    ) throws -> Data {
        guard let iv = Data(base64Encoded: blob.iv),
            let tag = Data(base64Encoded: blob.tag),
            let data = Data(base64Encoded: blob.data)
        else { throw ParadoxCryptoError.invalidBlobFormat }
        return try open(key: key, iv: iv, tag: tag, ciphertext: data)
    }

    /// JSON 値から保管庫 blob を読み取ります。未知の項目は無視します。
    public static func vaultBlob(from value: ParadoxJSONValue?) -> ParadoxVaultBlob? {
        guard let object = value?.objectValue,
            let iv = object["iv"]?.stringValue,
            let tag = object["tag"]?.stringValue,
            let data = object["data"]?.stringValue
        else { return nil }
        return ParadoxVaultBlob(iv: iv, tag: tag, data: data)
    }

    /// 保管庫 blob を JSON 値にします。
    public static func jsonValue(of blob: ParadoxVaultBlob) -> ParadoxJSONValue {
        .object([
            "iv": .string(blob.iv),
            "tag": .string(blob.tag),
            "data": .string(blob.data),
        ])
    }

    // MARK: - verifier

    /// 鍵の verifier です。HMAC-SHA256（鍵は対象の鍵、本文は
    /// "paradox-password-verifier"）の小文字 hex です。SHA-256 の
    /// 単純ハッシュではありません（Android 版 VaultStore.verifierFor と
    /// PC 版 src/passwords.js の verifierFor と同じです）。
    public static func verifierHex(forKey key: Data) -> String {
        let code = HMAC<SHA256>.authenticationCode(
            for: Data("paradox-password-verifier".utf8),
            using: SymmetricKey(data: key))
        return code.withUnsafeBytes { hexString(Data($0)) }
    }

    /// verifier が鍵と一致するか、定数時間で比べます。
    public static func verifierMatches(key: Data, verifierHex: String) -> Bool {
        guard let expected = data(fromHex: verifierHex) else { return false }
        let actual = data(fromHex: self.verifierHex(forKey: key)) ?? Data()
        return constantTimeEqual(actual, expected)
    }

    /// 定数時間の比較です。
    public static func constantTimeEqual(_ a: Data, _ b: Data) -> Bool {
        guard a.count == b.count else { return false }
        var diff: UInt8 = 0
        for i in a.indices {
            diff |= a[i] ^ b[b.startIndex + (i - a.startIndex)]
        }
        return diff == 0
    }

    // MARK: - hex

    /// 小文字 hex 文字列にします。
    public static func hexString(_ data: Data) -> String {
        data.map { String(format: "%02x", $0) }.joined()
    }

    /// hex 文字列を読み取ります。不正なら nil です。
    public static func data(fromHex hex: String) -> Data? {
        let chars = Array(hex.utf8)
        guard chars.count % 2 == 0 else { return nil }
        func nibble(_ c: UInt8) -> UInt8? {
            switch c {
            case 48...57: return c - 48
            case 97...102: return c - 97 + 10
            case 65...70: return c - 65 + 10
            default: return nil
            }
        }
        var out = Data()
        out.reserveCapacity(chars.count / 2)
        var i = 0
        while i < chars.count {
            guard let hi = nibble(chars[i]), let lo = nibble(chars[i + 1])
            else { return nil }
            out.append(hi << 4 | lo)
            i += 2
        }
        return out
    }
}

/// Keychain への小さな出入り口です。同期設定・保管庫セッション・
/// 生体認証用ラップはすべてここを通し、平文ファイルや
/// UserDefaults には秘密を置きません。iCloud 同期もしません
/// （この端末だけに閉じます）。
enum ParadoxKeychain {
    static var service: String {
        (Bundle.main.bundleIdentifier ?? "jp.paradox.browser")
            + ".paradox-secrets"
    }

    /// 保存します。accessControl を渡すと生体認証必須の項目になります。
    /// 渡さない場合は「初回ロック解除後・この端末のみ」で保存します。
    static func set(
        _ data: Data, account: String, accessControl: SecAccessControl? = nil
    ) throws {
        delete(account: account)
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecValueData as String: data,
            kSecAttrSynchronizable as String: false,
        ]
        if let accessControl {
            query[kSecAttrAccessControl as String] = accessControl
        } else {
            query[kSecAttrAccessible as String] =
                kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        }
        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw ParadoxCryptoError.keychain(status)
        }
    }

    /// 読み取ります。無ければ nil です。生体認証必須の項目では
    /// context の理由文で認証画面が出ます。
    static func get(account: String, context: LAContext? = nil) throws -> Data? {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
            kSecAttrSynchronizable as String: false,
        ]
        if let context {
            query[kSecUseAuthenticationContext as String] = context
        }
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data else {
            throw ParadoxCryptoError.keychain(status)
        }
        return data
    }

    /// 認証画面を出さずに、項目があるかどうかだけ確かめます。
    static func exists(account: String) -> Bool {
        let context = LAContext()
        context.interactionNotAllowed = true
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: false,
            kSecMatchLimit as String: kSecMatchLimitOne,
            kSecAttrSynchronizable as String: false,
            kSecUseAuthenticationContext as String: context,
        ]
        let status = SecItemCopyMatching(query as CFDictionary, nil)
        // 生体認証必須の項目は、認証なしではこの状態で返ります。
        return status == errSecSuccess
            || status == errSecInteractionNotAllowed
    }

    /// 消します。無くても失敗にはしません。
    static func delete(account: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: false,
        ]
        SecItemDelete(query as CFDictionary)
    }

    /// Face ID / Touch ID が必須になるアクセス制御を作ります。
    /// 登録し直した生体情報では開けなくなります（biometryCurrentSet）。
    /// 端末パスコードが未設定だと作成に失敗します。
    static func makeBiometricAccessControl() throws -> SecAccessControl {
        var error: Unmanaged<CFError>?
        guard let control = SecAccessControlCreateWithFlags(
            nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,
            [.biometryCurrentSet], &error)
        else {
            throw ParadoxCryptoError.keychain(errSecParam)
        }
        return control
    }
}
