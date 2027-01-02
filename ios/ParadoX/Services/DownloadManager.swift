import Foundation
import UserNotifications
import WebKit

// ダウンロードの受け皿です。WKDownload の delegate 連携、
// 保存先（Documents/Downloads）、一覧の永続化、完了通知を扱います。
// 状態・上限・永続化の方針は Android 版に合わせます。
// blob: ダウンロードは未対応です（Android 版のようなページ JS 橋は
// まだありません）。その場合は失敗として一覧に残します。

/// ダウンロードまわりのエラーです。
enum DownloadManagerError: Error, LocalizedError, Equatable {
    case unsupportedBlob
    case unsupportedScheme(String)
    case notFound(Int64)

    var errorDescription: String? {
        switch self {
        case .unsupportedBlob:
            return "blob: のダウンロードには対応していません"
        case .unsupportedScheme:
            return "この形式のダウンロードには対応していません"
        case .notFound:
            return "ダウンロード項目が見つかりません"
        }
    }
}

/// ダウンロード一覧と WKDownload の連携を持ちます。
///
/// 統合側の使い方:
/// - 遷移応答では `navigationResponsePolicy(for:)` で `.download` を
///   返すかどうかを決め、`WKNavigationDelegate` の
///   `webView(_:navigationResponse:didBecome:)` で受け取った
///   WKDownload を `adopt(_:mode:)` へ渡してください。
/// - `WKUIDelegate` のダウンロード開始通知でも同じく `adopt` へ渡します。
@MainActor
final class DownloadManager: ObservableObject {
    @Published private(set) var items: [DownloadItem] = []

    /// 保存先フォルダです（Documents/Downloads）。
    let destinationDirectory: URL
    private let indexFileURL: URL
    /// 完了通知を出すかどうかです。許可が無い場合は出しません。
    /// 許可の取得は `requestNotificationAuthorization()` で
    /// 明示的に行ってください（勝手には求めません）。
    var notificationsEnabled: Bool

    /// 一覧の保持上限です（Android 版と同じ 200 件）。
    static let maxItemCount = 200

    private var adapters: [ObjectIdentifier: DownloadDelegateAdapter] = [:]
    private var itemIDByDownload: [ObjectIdentifier: Int64] = [:]
    private var downloadsByItemID: [Int64: WKDownload] = [:]
    private var progressObservations: [Int64: NSKeyValueObservation] = [:]

    init(destinationDirectory: URL? = nil,
         indexFileURL: URL? = nil,
         notificationsEnabled: Bool = true) {
        let documents = FileManager.default.urls(
            for: .documentDirectory, in: .userDomainMask)[0]
        self.destinationDirectory = destinationDirectory
            ?? documents.appendingPathComponent(
                "Downloads", isDirectory: true)
        if let indexFileURL {
            self.indexFileURL = indexFileURL
        } else {
            let base = FileManager.default.urls(
                for: .applicationSupportDirectory, in: .userDomainMask)[0]
            self.indexFileURL = base
                .appendingPathComponent("ParadoX", isDirectory: true)
                .appendingPathComponent("downloads.json")
        }
        self.notificationsEnabled = notificationsEnabled
        load()
    }

    // MARK: - 一覧の永続化

    func load() {
        guard let data = try? Data(contentsOf: indexFileURL),
              var decoded = try? JSONDecoder().decode(
                [DownloadItem].self, from: data) else {
            items = []
            return
        }
        // 前回終了時にダウンロード中だったものは失敗にします
        // （Android 版 `loadDownloads` と同じ）。
        for index in decoded.indices
        where decoded[index].status == .downloading {
            decoded[index].status = .failed
            decoded[index].error = "中断されました（アプリ終了など）"
        }
        items = decoded
    }

    private func save() {
        // シークレット／一時モード分は保存しません（Android 版と同じ）。
        let persisted = Array(
            items.filter { !$0.ephemeral }.prefix(
                DownloadManager.maxItemCount))
        do {
            try FileManager.default.createDirectory(
                at: indexFileURL.deletingLastPathComponent(),
                withIntermediateDirectories: true)
            let data = try JSONEncoder().encode(persisted)
            try data.write(to: indexFileURL, options: [.atomic])
        } catch {
            // 保存に失敗しても画面上の状態は保ちます。
        }
    }

    /// Android 版のモード文字列です（一時は `temp`）。
    static func androidModeString(_ mode: BrowserMode) -> String {
        mode == .temporary ? "temp" : mode.rawValue
    }

    func item(id: Int64) -> DownloadItem? {
        items.first { $0.id == id }
    }

    private func update(id: Int64, mutate: (inout DownloadItem) -> Void) {
        guard let index = items.firstIndex(where: { $0.id == id })
        else { return }
        mutate(&items[index])
        save()
    }

    // MARK: - WKDownload 連携

    /// 表示できない MIME 型はダウンロードへ回します。
    /// `WKNavigationDelegate` の応答判定で使ってください。
    func navigationResponsePolicy(
        for response: WKNavigationResponse) -> WKNavigationResponsePolicy {
        response.canShowMIMEType ? .allow : .download
    }

    /// WKDownload を受け取って一覧へ登録し、delegate を引き受けます。
    /// 戻り値は登録した項目です。
    @discardableResult
    func adopt(_ download: WKDownload,
               mode: BrowserMode = .normal) -> DownloadItem {
        let sourceURL = download.originalRequest?.url?.absoluteString ?? ""
        var item = DownloadItem(
            name: DownloadManager.guessFileName(
                urlString: sourceURL, suggestedName: nil),
            mode: DownloadManager.androidModeString(mode),
            sourceUrl: sourceURL,
            ephemeral: mode != .normal)
        // 同じミリ秒に複数始まった場合は id をずらして衝突を避けます。
        while items.contains(where: { $0.id == item.id }) {
            item.id += 1
            item.time = item.id
        }
        items.insert(item, at: 0)
        save()

        let key = ObjectIdentifier(download)
        let adapter = DownloadDelegateAdapter(manager: self)
        adapters[key] = adapter
        itemIDByDownload[key] = item.id
        downloadsByItemID[item.id] = download
        download.delegate = adapter
        progressObservations[item.id] = download.progress.observe(
            \.completedUnitCount, options: [.new]
        ) { [weak self] progress, _ in
            let done = progress.completedUnitCount
            let total = progress.totalUnitCount
            Task { @MainActor [weak self] in
                self?.update(id: item.id) {
                    $0.done = done
                    if total > 0 { $0.total = total }
                }
            }
        }
        return item
    }

    /// blob: ダウンロードは未対応のため、失敗として一覧に残して返します。
    @discardableResult
    func recordUnsupportedBlob(urlString: String,
                               mode: BrowserMode = .normal) -> DownloadItem {
        var item = DownloadItem(
            name: DownloadManager.guessFileName(
                urlString: urlString, suggestedName: nil),
            status: .failed,
            error: DownloadManagerError.unsupportedBlob.errorDescription
                ?? "",
            mode: DownloadManager.androidModeString(mode),
            sourceUrl: urlString,
            ephemeral: mode != .normal)
        while items.contains(where: { $0.id == item.id }) {
            item.id += 1
            item.time = item.id
        }
        items.insert(item, at: 0)
        save()
        return item
    }

    /// 進行中のダウンロードをキャンセルします。
    func cancel(id: Int64) {
        downloadsByItemID[id]?.cancel { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.finishCancelled(id: id)
            }
        }
        if downloadsByItemID[id] == nil {
            finishCancelled(id: id)
        }
    }

    private func finishCancelled(id: Int64) {
        update(id: id) {
            $0.status = .cancelled
            $0.error = "キャンセルしました"
        }
        cleanup(id: id)
    }

    /// 一覧から外します。`deleteFile` が true のときは実ファイルも消します。
    func remove(id: Int64, deleteFile: Bool) {
        if deleteFile, let url = fileURL(id: id) {
            try? FileManager.default.removeItem(at: url)
        }
        items.removeAll { $0.id == id }
        cleanup(id: id)
        save()
    }

    /// 完了・失敗・キャンセル済みを一覧から外します（ファイルは残します）。
    func clearFinished() {
        items.removeAll { $0.status.isFinished }
        save()
    }

    private func cleanup(id: Int64) {
        progressObservations[id]?.invalidate()
        progressObservations[id] = nil
        if let download = downloadsByItemID[id] {
            let key = ObjectIdentifier(download)
            adapters[key] = nil
            itemIDByDownload[key] = nil
        }
        downloadsByItemID[id] = nil
    }

    // MARK: - 保存先とファイル参照

    /// 保存先 URL を決めます。同名ファイルがある場合は
    /// `名前 (1).ext` のようにずらします。
    func destinationURL(suggestedName: String) -> URL {
        let name = DownloadManager.sanitizeFileName(suggestedName)
        let fileManager = FileManager.default
        try? fileManager.createDirectory(
            at: destinationDirectory, withIntermediateDirectories: true)
        var candidate = destinationDirectory.appendingPathComponent(name)
        if !fileManager.fileExists(atPath: candidate.path) {
            return candidate
        }
        let base = (name as NSString).deletingPathExtension
        let ext = (name as NSString).pathExtension
        var counter = 1
        repeat {
            let next = ext.isEmpty
                ? "\(base) (\(counter))"
                : "\(base) (\(counter)).\(ext)"
            candidate = destinationDirectory.appendingPathComponent(next)
            counter += 1
        } while fileManager.fileExists(atPath: candidate.path)
        return candidate
    }

    /// 項目の実ファイル URL です。開く・共有する用途に使ってください。
    /// ファイルが無い場合は nil です。
    func fileURL(id: Int64) -> URL? {
        guard let item = item(id: id), !item.uri.isEmpty else { return nil }
        let documents = FileManager.default.urls(
            for: .documentDirectory, in: .userDomainMask)[0]
        let url = documents.appendingPathComponent(item.uri)
        guard FileManager.default.fileExists(atPath: url.path) else {
            return nil
        }
        return url
    }

    /// 共有シートへ渡す URL です（`fileURL(id:)` と同じ）。
    func shareURL(id: Int64) -> URL? {
        fileURL(id: id)
    }

    /// ファイル名の整形です。パス区切りと制御文字を除きます。
    static func sanitizeFileName(_ name: String) -> String {
        var cleaned = name
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "\\", with: "_")
            .replacingOccurrences(of: ":", with: "_")
        cleaned = String(cleaned.unicodeScalars.filter {
            !CharacterSet.controlCharacters.contains($0)
        })
        cleaned = cleaned.trimmingCharacters(
            in: .whitespacesAndNewlines)
        while cleaned.hasPrefix(".") { cleaned.removeFirst() }
        return cleaned.isEmpty ? "download" : cleaned
    }

    /// URL と提案名からファイル名を推測します。
    static func guessFileName(urlString: String,
                              suggestedName: String?) -> String {
        if let suggestedName, !suggestedName.isEmpty {
            return sanitizeFileName(suggestedName)
        }
        if let url = URL(string: urlString),
           !url.lastPathComponent.isEmpty,
           url.lastPathComponent != "/" {
            return sanitizeFileName(
                url.lastPathComponent.removingPercentEncoding
                    ?? url.lastPathComponent)
        }
        return "download"
    }

    // MARK: - delegate からの通知（adapter 経由）

    fileprivate func decideDestination(
        for download: WKDownload, response: URLResponse,
        suggestedFilename: String) -> URL? {
        guard let id = itemIDByDownload[ObjectIdentifier(download)]
        else { return nil }
        let destination = destinationURL(
            suggestedName: DownloadManager.guessFileName(
                urlString: response.url?.absoluteString ?? "",
                suggestedName: suggestedFilename))
        let documents = FileManager.default.urls(
            for: .documentDirectory, in: .userDomainMask)[0]
        let relativePath = destination.path.hasPrefix(documents.path)
            ? String(destination.path.dropFirst(documents.path.count + 1))
            : destination.lastPathComponent
        update(id: id) {
            $0.name = destination.lastPathComponent
            $0.uri = relativePath
            $0.mime = response.mimeType ?? $0.mime
            if response.expectedContentLength > 0 {
                $0.total = response.expectedContentLength
            }
            if let url = response.url?.absoluteString, !url.isEmpty {
                $0.sourceUrl = url
            }
        }
        return destination
    }

    fileprivate func downloadDidFinish(_ download: WKDownload) {
        guard let id = itemIDByDownload[ObjectIdentifier(download)]
        else { return }
        var finished: DownloadItem?
        update(id: id) {
            $0.status = .done
            $0.error = ""
            if let url = fileURL(id: id),
               let attributes = try? FileManager.default.attributesOfItem(
                atPath: url.path),
               let size = attributes[.size] as? NSNumber {
                $0.size = size.int64Value
                $0.done = size.int64Value
                if $0.total < 0 { $0.total = size.int64Value }
            } else {
                $0.size = $0.done
            }
            finished = $0
        }
        cleanup(id: id)
        if let finished {
            notifyFinished(finished)
        }
    }

    fileprivate func downloadDidFail(_ download: WKDownload,
                                     error: Error) {
        guard let id = itemIDByDownload[ObjectIdentifier(download)]
        else { return }
        let nsError = error as NSError
        let cancelled = nsError.domain == NSURLErrorDomain
            && nsError.code == NSURLErrorCancelled
        update(id: id) {
            $0.status = cancelled ? .cancelled : .failed
            $0.error = cancelled
                ? "キャンセルしました" : error.localizedDescription
        }
        cleanup(id: id)
    }

    // MARK: - 完了通知

    /// 通知の許可を求めます。任意のタイミングで呼んでください。
    func requestNotificationAuthorization() async -> Bool {
        let center = UNUserNotificationCenter.current()
        let granted = (try? await center.requestAuthorization(
            options: [.alert, .sound])) ?? false
        return granted
    }

    /// 許可済みの場合だけ完了通知を出します。許可は求めません。
    private func notifyFinished(_ item: DownloadItem) {
        guard notificationsEnabled, !item.ephemeral else { return }
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            guard settings.authorizationStatus == .authorized
                    || settings.authorizationStatus == .provisional
            else { return }
            let content = UNMutableNotificationContent()
            content.title = "ダウンロードが完了しました"
            content.body = item.name
            content.sound = .default
            content.userInfo = ["downloadID": item.id]
            let request = UNNotificationRequest(
                identifier: "paradox-download-\(item.id)",
                content: content, trigger: nil)
            center.add(request)
        }
    }
}

/// WKDownloadDelegate の受け皿です。DownloadManager 本体を
/// MainActor に保つため、通知をここで受けて寄せます。
private final class DownloadDelegateAdapter: NSObject, WKDownloadDelegate {
    private weak var manager: DownloadManager?

    init(manager: DownloadManager) {
        self.manager = manager
    }

    func download(_ download: WKDownload,
                  decideDestinationUsing response: URLResponse,
                  suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        Task { @MainActor [weak manager] in
            completionHandler(manager?.decideDestination(
                for: download, response: response,
                suggestedFilename: suggestedFilename))
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        Task { @MainActor [weak manager] in
            manager?.downloadDidFinish(download)
        }
    }

    func download(_ download: WKDownload,
                  didFailWithError error: Error,
                  resumeData: Data?) {
        Task { @MainActor [weak manager] in
            manager?.downloadDidFail(download, error: error)
        }
    }
}
