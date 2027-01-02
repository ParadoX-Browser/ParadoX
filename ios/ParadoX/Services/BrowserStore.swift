import Foundation
import UIKit
import WebKit

/// アプリ全体の状態（タブ・セクション・ブックマーク・履歴・設定）を持つ中心です。
///
/// 永続化の方針:
/// - 通常／一時モードのタブと世界線は保存します。一時タブは期限切れで消えます。
/// - シークレットモードのタブ・履歴は保存しません。
/// - 履歴は通常モードで開いたページだけを記録します。
@MainActor
final class BrowserStore: ObservableObject {
    /// 現在の利用規約の版。規約を改版したらここを上げると再同意を求めます。
    static let currentTermsVersion = 1
    /// 表示用バージョン（プラットフォーム文字 I ＋ 番号）。
    static let displayVersion = "I1.0.0"

    @Published var tabs: [BrowserTab] = []
    @Published var sections: [BrowserSection] = []
    @Published var bookmarks: [Bookmark] = []
    @Published var history: [HistoryEntry] = []
    @Published var archive: [ArchivedPage] = []
    @Published var homeWidgets: [HomeWidget] = []
    /// 取り消し待ちのタブ削除（十字・長押し削除用）。
    @Published var pendingClosedTab: BrowserTab?
    private var pendingCloseTask: Task<Void, Never>?
    /// 同期の削除墓標です。
    var historyTombstones: [ParadoxJSONValue] = []
    var openTabTombstones: [ParadoxJSONValue] = []
    var historyClearedAtMs: Int64 = 0
    /// ログイン保存の提案待ちです（通常モードのみ）。
    @Published var pendingCredential: (origin: String, username: String, password: String)?
    /// Google のパスキー本人確認画面を表示中のタブです。
    /// WKWebView では、ブラウザ用エンタイトルメントが承認されるまで
    /// 他社ドメインのパスキーを使えないため、代替手段への案内を出します。
    @Published var passkeyGuidanceTabID: UUID?
    @Published var activeTabID: UUID?
    @Published var activeMode: BrowserMode = .normal
    @Published var activeSectionByMode: [BrowserMode: UUID] = [:]
    @Published var colorTheme: ColorTheme = .purpleBlue
    @Published var appearance: AppearanceChoice = .system
    @Published var agreedTermsVersion: Int = 0
    @Published var loadingTabIDs: Set<UUID> = []
    /// タブ一覧カード用のページ画面スナップショットです。
    /// シークレット／一時モードはメモリ内のみで保存しません。
    /// 通常モードだけキャッシュフォルダへ保存し、再起動後も出します。
    @Published var tabSnapshots: [UUID: UIImage] = [:]
    private var capturingSnapshotTabIDs: Set<UUID> = []
    /// 実践形式チュートリアルを終えた（またはスキップした）かどうか。
    @Published var tutorialCompleted = false
    /// メニューからチュートリアル再表示が求められた合図です。
    @Published var tutorialRequested = false
    /// 初期設定（規約同意）前に外部リンクで開かれたURLの保留分です。
    /// 同意が済んだら新しいタブで開きます。
    private var pendingExternalURL: URL?
    /// サイトへ許可したカメラ／マイク等の記録です。
    /// キーは「セクションID|オリジン|種類」。通常モードの分だけ
    /// 保存し、シークレット／一時モードの分はメモリ内のみです。
    /// 拒否は覚えず、次回また確認します（誤って拒否しても詰まらないため）。
    private var mediaPermissionGrants: Set<String> = Set(
        UserDefaults.standard.stringArray(
            forKey: "mediaPermissionGrants") ?? [])

    func hasMediaPermission(sectionID: UUID, origin: String,
                            kind: String) -> Bool {
        mediaPermissionGrants.contains(
            "\(sectionID.uuidString)|\(origin)|\(kind)")
    }

    func rememberMediaPermission(sectionID: UUID, origin: String,
                                 kind: String, mode: BrowserMode) {
        mediaPermissionGrants.insert(
            "\(sectionID.uuidString)|\(origin)|\(kind)")
        guard mode.keepsPersistentTraces else { return }
        // 保存するのは通常モードのセクションの分だけです。
        let normalSectionIDs = Set(
            sections.filter { $0.mode == .normal }
                .map { $0.id.uuidString })
        let persisted = mediaPermissionGrants.filter { key in
            normalSectionIDs.contains(
                String(key.prefix(while: { $0 != "|" })))
        }
        UserDefaults.standard.set(
            Array(persisted), forKey: "mediaPermissionGrants")
    }

    let dataStoreProvider = DataStoreProvider()
    let syncEngine = SyncEngine()
    let vaultStore = VaultStore()
    let downloadManager = DownloadManager()
    let extensionStore = ExtensionStore()
    /// 拡張向けイベント（events.poll 用、メモリ内のみ）。
    let extensionEvents = ExtensionEventLog()
    let updateChecker = UpdateChecker()
    let extensionUpdateChecker = ExtensionUpdateChecker()

    private var webViews: [UUID: WKWebView] = [:]
    private var delegates: [UUID: WebViewDelegate] = [:]
    /// ツリー移動（戻る／進む／ジャンプ）・復元・再読み込みで読み込む分は
    /// 新規ノードとして記録せず、到達 URL がこの期待値と食い違う場合は
    /// リダイレクトとして現在ノードの URL を寄せます。
    private var expectedURLByTabID: [UUID: String] = [:]
    /// ツリー移動の向きです（リダイレクトで跳ね返されたときの
    /// 飛ばし判定に使います）。
    private enum MoveDirection { case back, forward, other }
    private var expectedMoveByTabID: [UUID: MoveDirection] = [:]
    /// サーバーリダイレクト／クライアントリダイレクトの途中印です。
    private var redirectingTabIDs: Set<UUID> = []
    /// 直前の記録からリダイレクトの続きとみなす期限です
    /// （PC 版 chainUntil と同じ 15 秒、読み込み完了後は 2 秒）。
    private var chainUntilByTabID: [UUID: Date] = [:]
    /// 復元タブの初回読み込みを一度だけ試みるための印です。
    private var restoreAttemptedTabIDs: Set<UUID> = []
    private var lastActiveTabByMode: [BrowserMode: UUID] = [:]

    init() {
        loadPersistedState()
        ensureMainSections()
        pruneExpired()
        if activeTab == nil {
            let section = mainSection(for: activeMode)
            let tab = BrowserTab(sectionID: section.id, mode: activeMode)
            tabs.append(tab)
            activeTabID = tab.id
            activeSectionByMode[activeMode] = section.id
        }
        // 拡張のインストール／有効・無効の変更を、既存タブの
        // WebView の document_start 注入へ反映します。
        extensionStore.onInstalledChanged = { [weak self] in
            guard let self else { return }
            for webView in self.webViews.values {
                self.extensionStore.refreshUserScripts(on: webView)
            }
        }
        extensionEvents.isReady = true
    }

    // MARK: - 参照

    var activeTab: BrowserTab? {
        tabs.first { $0.id == activeTabID }
    }

    var needsOnboarding: Bool {
        agreedTermsVersion < BrowserStore.currentTermsVersion
    }

    func section(id: UUID) -> BrowserSection? {
        sections.first { $0.id == id }
    }

    func sections(in mode: BrowserMode) -> [BrowserSection] {
        sections.filter { $0.mode == mode }
    }

    func mainSection(for mode: BrowserMode) -> BrowserSection {
        if let main = sections.first(where: { $0.mode == mode && $0.isMain }) {
            return main
        }
        let main = BrowserSection(name: "メイン", mode: mode, isMain: true)
        sections.append(main)
        return main
    }

    func activeSection(for mode: BrowserMode) -> BrowserSection {
        if let id = activeSectionByMode[mode], let found = section(id: id), found.mode == mode {
            return found
        }
        return mainSection(for: mode)
    }

    func tabs(in mode: BrowserMode, sectionID: UUID? = nil) -> [BrowserTab] {
        tabs.filter { tab in
            tab.mode == mode && (sectionID == nil || tab.sectionID == sectionID)
        }
    }

    // MARK: - 初期設定

    func completeOnboarding(theme: ColorTheme, appearance: AppearanceChoice) {
        colorTheme = theme
        self.appearance = appearance
        agreedTermsVersion = BrowserStore.currentTermsVersion
        save()
        if let pendingExternalURL {
            self.pendingExternalURL = nil
            openExternalURL(pendingExternalURL)
        }
    }

    /// 他アプリのリンクで開かれたURLを新しいタブで開きます。
    /// 通常モードのメインセクションで開き、現在のモードが
    /// シークレット／一時でも通常側へ切り替えます
    /// （外部リンクをシークレット側へ黙って混ぜないため）。
    func openExternalURL(_ url: URL) {
        guard let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https" else { return }
        if needsOnboarding {
            pendingExternalURL = url
            return
        }
        let section = mainSection(for: .normal)
        newTab(mode: .normal, sectionID: section.id,
               urlString: url.absoluteString)
    }

    /// Google のパスキー画面かどうかをページ文言で判定します。
    /// 認証情報そのものには触れず、案内表示だけを行います。
    func updatePasskeyGuidance(tabID: UUID, url: URL?, pageText: String) {
        let isGoogle = url?.host?.lowercased() == "accounts.google.com"
        let isPasskeyChallenge = pageText.contains("パスキーを使って本人確認")
            || pageText.contains("Verify it's you with a passkey")
            || pageText.contains("Use your passkey to verify")
        if isGoogle && isPasskeyChallenge {
            passkeyGuidanceTabID = tabID
        } else if passkeyGuidanceTabID == tabID {
            passkeyGuidanceTabID = nil
        }
    }

    func dismissPasskeyGuidance() {
        passkeyGuidanceTabID = nil
    }

    /// Google 画面の「別の方法を試す」を利用者の操作で押します。
    func chooseAnotherGoogleSignInMethod(tabID: UUID) {
        guard let webView = webViews[tabID] else { return }
        passkeyGuidanceTabID = nil
        webView.evaluateJavaScript("""
        (()=>{const labels=['別の方法を試す','Try another way'];
        const els=[...document.querySelectorAll('a,button,[role=button]')];
        const el=els.find(e=>labels.includes((e.innerText||e.textContent||'').trim()));
        if(el){el.click();return true;}return false;})()
        """)
    }

    func completeTutorial() {
        tutorialCompleted = true
        tutorialRequested = false
        save()
    }

    // MARK: - WebView 管理

    /// タブ専用の WKWebView を返します。無ければセクションの保存領域で作ります。
    func webView(for tab: BrowserTab) -> WKWebView {
        if let existing = webViews[tab.id] { return existing }
        let configuration = WKWebViewConfiguration()
        let ownerSection = section(id: tab.sectionID) ?? mainSection(for: tab.mode)
        configuration.websiteDataStore = dataStoreProvider.dataStore(for: ownerSection)
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        // カメラ映像や動画をページ内でそのまま再生できるようにします
        // （既定では全画面再生に寄ってしまいます）。
        configuration.allowsInlineMediaPlayback = true
        // 動画のピクチャインピクチャ（小窓再生）を許可します。
        // Darling Watching拡張の自動PiPもこれを使います。
        configuration.allowsPictureInPictureMediaPlayback = true
        configuration.applicationNameForUserAgent = "ParadoX/\(BrowserStore.displayVersion)"

        let webView = WKWebView(frame: .zero, configuration: configuration)
        // document_start の content script を貼ります。以後の
        // インストール／有効・無効の変更は onInstalledChanged で
        // 貼り直されます（反映は次の読み込みから）。
        extensionStore.refreshUserScripts(on: webView)
        webView.allowsBackForwardNavigationGestures = false
        let delegate = WebViewDelegate(store: self, tabID: tab.id)
        configuration.userContentController.add(
            delegate, name: "paradoxPasswordSave")
        webView.navigationDelegate = delegate
        webView.uiDelegate = delegate
        delegate.observe(webView)
        delegates[tab.id] = delegate
        webViews[tab.id] = webView
        return webView
    }

    /// 画面に表示されるタブの WebView に現在ノードが読み込まれているか保証します。
    /// 再起動直後の復元タブや、まだ一度も表示していないタブは WebView が
    /// 空のままなので、ここで現在ノードの URL を読み込みます
    /// （記録済みノードの再表示なので新規記録はしません）。
    func ensureLoaded(tab: BrowserTab) {
        let webView = webView(for: tab)
        guard webView.url == nil, !webView.isLoading,
              !restoreAttemptedTabIDs.contains(tab.id),
              let urlString = tab.currentURLString,
              let url = URL(string: urlString) else { return }
        restoreAttemptedTabIDs.insert(tab.id)
        load(url: url, in: tab, recordInTree: false)
    }

    private func discardWebView(tabID: UUID) {
        webViews[tabID]?.stopLoading()
        webViews.removeValue(forKey: tabID)
        delegates.removeValue(forKey: tabID)
        expectedURLByTabID.removeValue(forKey: tabID)
        expectedMoveByTabID.removeValue(forKey: tabID)
        redirectingTabIDs.remove(tabID)
        chainUntilByTabID.removeValue(forKey: tabID)
        restoreAttemptedTabIDs.remove(tabID)
        loadingTabIDs.remove(tabID)
    }

    // MARK: - タブのスナップショット

    private var snapshotDirectory: URL? {
        FileManager.default.urls(for: .cachesDirectory,
                                 in: .userDomainMask).first?
            .appendingPathComponent("tab-snapshots", isDirectory: true)
    }

    private func snapshotFileURL(tabID: UUID) -> URL? {
        snapshotDirectory?.appendingPathComponent(
            "\(tabID.uuidString.lowercased()).jpg")
    }

    /// ページ画面を撮って保持します。読み込み完了直後は描画が
    /// 追いついていないことがあるため、少し待ってから撮れます。
    func captureSnapshot(tabID: UUID, after delay: TimeInterval = 0) {
        if delay > 0 {
            Task { @MainActor [weak self] in
                try? await Task.sleep(
                    nanoseconds: UInt64(delay * 1_000_000_000))
                self?.captureSnapshot(tabID: tabID)
            }
            return
        }
        guard !capturingSnapshotTabIDs.contains(tabID),
              let tab = tabs.first(where: { $0.id == tabID }),
              !tab.isHome,
              let webView = webViews[tabID],
              webView.bounds.width > 10, webView.bounds.height > 10,
              webView.url != nil else { return }
        capturingSnapshotTabIDs.insert(tabID)
        let configuration = WKSnapshotConfiguration()
        configuration.rect = webView.bounds
        configuration.snapshotWidth = 360
        configuration.afterScreenUpdates = true
        webView.takeSnapshot(with: configuration) { [weak self] image, _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.capturingSnapshotTabIDs.remove(tabID)
                guard let image,
                      let current = self.tabs.first(
                        where: { $0.id == tabID }),
                      !current.isHome else { return }
                self.tabSnapshots[tabID] = image
                // 保存するのは通常モードだけです。シークレット／
                // 一時モードはメモリ内のみで、再起動で消えます。
                if current.mode == .normal {
                    self.saveSnapshotToDisk(image, tabID: tabID)
                } else {
                    self.removeSnapshotFromDisk(tabID: tabID)
                }
            }
        }
    }

    /// 今開いているタブの画面を撮ります（タブ一覧を開くとき等）。
    func captureActiveTabSnapshot() {
        guard let activeTabID else { return }
        captureSnapshot(tabID: activeTabID)
    }

    /// 通常モードの保存済みスナップショットを読み込みます。
    func loadPersistedSnapshots() {
        for tab in tabs where tab.mode == .normal && !tab.isHome
            && tabSnapshots[tab.id] == nil {
            guard let url = snapshotFileURL(tabID: tab.id),
                  let image = UIImage(contentsOfFile: url.path)
            else { continue }
            tabSnapshots[tab.id] = image
        }
    }

    private func saveSnapshotToDisk(_ image: UIImage, tabID: UUID) {
        guard let directory = snapshotDirectory,
              let url = snapshotFileURL(tabID: tabID),
              let data = image.jpegData(compressionQuality: 0.7)
        else { return }
        Task.detached(priority: .utility) {
            try? FileManager.default.createDirectory(
                at: directory, withIntermediateDirectories: true)
            try? data.write(to: url, options: .atomic)
        }
    }

    private func removeSnapshotFromDisk(tabID: UUID) {
        guard let url = snapshotFileURL(tabID: tabID) else { return }
        Task.detached(priority: .utility) {
            try? FileManager.default.removeItem(at: url)
        }
    }

    /// タブを閉じたときにスナップショットも消します。
    func removeSnapshot(tabID: UUID) {
        tabSnapshots.removeValue(forKey: tabID)
        removeSnapshotFromDisk(tabID: tabID)
    }

    // MARK: - 遷移

    func navigateActiveTab(toInput input: String) {
        guard let tab = activeTab, let url = AddressInput.resolve(input) else { return }
        load(url: url, in: tab, recordInTree: true)
    }

    func open(urlString: String, in tab: BrowserTab) {
        guard let url = URL(string: urlString) else { return }
        load(url: url, in: tab, recordInTree: true)
    }

    private func load(url: URL, in tab: BrowserTab, recordInTree: Bool) {
        if recordInTree {
            expectedURLByTabID.removeValue(forKey: tab.id)
            expectedMoveByTabID.removeValue(forKey: tab.id)
            redirectingTabIDs.remove(tab.id)
            chainUntilByTabID.removeValue(forKey: tab.id)
        } else {
            expectedURLByTabID[tab.id] = url.absoluteString
        }
        webView(for: tab).load(URLRequest(url: url))
    }

    /// アドレス欄右端の再読み込み／停止です。
    func reloadOrStopActiveTab() {
        guard let tab = activeTab else { return }
        let webView = webView(for: tab)
        if webView.isLoading {
            webView.stopLoading()
            loadingTabIDs.remove(tab.id)
            return
        }
        if webView.url != nil {
            if let current = tab.currentURLString {
                expectedURLByTabID[tab.id] = current
            }
            webView.reload()
        } else if let urlString = tab.currentURLString,
                  let url = URL(string: urlString) {
            restoreAttemptedTabIDs.remove(tab.id)
            load(url: url, in: tab, recordInTree: false)
        }
    }

    func goBack() {
        guard let tab = activeTab, tab.tree.canGoBack else { return }
        mutateTab(tab.id) { _ = $0.tree.goBack() }
        emitTreeJumped(tabID: tab.id)
        loadCurrentNode(of: tab.id, direction: .back)
    }

    func goForward() {
        guard let tab = activeTab, tab.tree.canGoForward else { return }
        mutateTab(tab.id) { _ = $0.tree.goForward() }
        emitTreeJumped(tabID: tab.id)
        loadCurrentNode(of: tab.id, direction: .forward)
    }

    func jump(toNode nodeID: UUID) {
        guard let tab = activeTab else { return }
        mutateTab(tab.id) { _ = $0.tree.jump(to: nodeID) }
        emitTreeJumped(tabID: tab.id)
        loadCurrentNode(of: tab.id, direction: .other)
    }

    private func emitTreeJumped(tabID: UUID) {
        guard let tab = tabs.first(where: { $0.id == tabID }),
              let node = tab.tree.currentNode else { return }
        emitExtensionEvent(
            type: "tree.jumped", mode: tab.mode, tabID: tab.id,
            payload: [
                "tabId": tab.id.uuidString.lowercased(),
                "nodeId": node.id.uuidString.lowercased(),
                "parentId": node.parentID.map {
                    $0.uuidString.lowercased()
                } ?? NSNull(),
                "title": node.title, "url": node.urlString,
            ])
    }

    private func loadCurrentNode(of tabID: UUID,
                                 direction: MoveDirection = .other) {
        expectedMoveByTabID[tabID] = direction
        guard let tab = tabs.first(where: { $0.id == tabID }),
              let urlString = tab.currentURLString,
              let url = URL(string: urlString) else { return }
        load(url: url, in: tab, recordInTree: false)
        save()
    }

    /// 記録の入口です。didCommit / didFinish / URL の KVO（SPA の
    /// pushState 等）/ 読み込み失敗のいずれからも呼ばれ、同じ URL は
    /// 世界線側で重複排除されます。以前は didFinish のみだったため、
    /// SPA 遷移・読み込みが終わらないページ・失敗した遷移が
    /// タブにもツリーにも残りませんでした。
    func recordNavigationIfNeeded(tabID: UUID, urlString: String, title: String) {
        guard Self.isRecordable(urlString),
              let tab = tabs.first(where: { $0.id == tabID }) else { return }
        let isRedirect = redirectingTabIDs.contains(tabID)
        redirectingTabIDs.remove(tabID)
        if let expected = expectedURLByTabID[tabID] {
            // ツリー移動・復元・再読み込みの到達。到達先が期待と違えば
            // リダイレクトとして現在ノードを寄せ、新規ノードは作りません。
            expectedURLByTabID.removeValue(forKey: tabID)
            let direction = expectedMoveByTabID.removeValue(forKey: tabID)
            if urlString == expected {
                mutateTab(tabID) { $0.tree.updateCurrentTitle(title) }
                save()
                return
            }
            // 戻る／進むの移動先がリダイレクト専用ページで、来た道へ
            // 跳ね返された場合は、そのノードを抜いて移動を続けます
            // （A→B(リダイレクト)→C で戻ると B→C に戻される罠の解消）。
            if let currentID = tab.tree.currentID {
                let childURLs = tab.tree.children(of: currentID)
                    .map(\.urlString)
                let parentURL = tab.tree.parent(of: currentID)?.urlString
                if direction == .back, childURLs.contains(urlString),
                   parentURL != nil {
                    mutateTab(tabID) { _ = $0.tree.spliceOutCurrent() }
                    save()
                    loadCurrentNode(of: tabID, direction: .back)
                    return
                }
                if direction == .forward, parentURL == urlString,
                   !childURLs.isEmpty {
                    var nextChildID: UUID?
                    mutateTab(tabID) { tab in
                        let kids = tab.tree.spliceOutCurrent()
                        nextChildID = kids.max(by: {
                            $0.lastOpenedAt < $1.lastOpenedAt
                        })?.id
                        if let nextChildID {
                            _ = tab.tree.jump(to: nextChildID)
                        }
                    }
                    save()
                    loadCurrentNode(of: tabID, direction: .forward)
                    return
                }
            }
            mutateTab(tabID) { $0.tree.updateCurrentURL(urlString, title: title) }
            chainUntilByTabID[tabID] = Date().addingTimeInterval(15)
            save()
            return
        }
        // リダイレクトの続き（直前の記録から連鎖が切れていない）は
        // 新規ノードを作らず現在ノードを到達先へ寄せます。
        // 中間 URL（B）がノードに残らないので、戻るで跳ね返されません。
        let chainFresh = (chainUntilByTabID[tabID] ?? .distantPast) > Date()
        if isRedirect, chainFresh, tab.tree.currentNode != nil,
           tab.currentURLString != urlString {
            mutateTab(tabID) { $0.tree.updateCurrentURL(urlString, title: title) }
            chainUntilByTabID[tabID] = Date().addingTimeInterval(15)
            if tab.mode == .normal {
                recordHistory(urlString: urlString, title: title)
            }
            save()
            return
        }
        // ハッシュだけの変化は新規ノードにしません（PC 版と同じです）。
        if let current = tab.currentURLString,
           Self.hashOnlyChange(current, urlString) {
            mutateTab(tabID) { $0.tree.updateCurrentURL(urlString, title: title) }
            save()
            return
        }
        let isNewNode = tab.currentURLString != urlString
        mutateTab(tabID) {
            $0.tree.recordNavigation(urlString: urlString, title: title)
        }
        chainUntilByTabID[tabID] = Date().addingTimeInterval(15)
        if isNewNode {
            if tab.mode == .normal {
                recordHistory(urlString: urlString, title: title)
            }
            if let updated = tabs.first(where: { $0.id == tabID }),
               let node = updated.tree.currentNode {
                emitExtensionEvent(
                    type: "tree.nodeAdded", mode: tab.mode,
                    tabID: tabID,
                    payload: [
                        "tabId": tabID.uuidString.lowercased(),
                        "nodeId": node.id.uuidString.lowercased(),
                        "parentId": node.parentID.map {
                            $0.uuidString.lowercased()
                        } ?? NSNull(),
                        "title": node.title, "url": node.urlString,
                    ])
            }
        }
        save()
    }

    private static func hashOnlyChange(_ a: String, _ b: String) -> Bool {
        guard var ua = URLComponents(string: a),
              var ub = URLComponents(string: b) else { return false }
        ua.fragment = nil
        ub.fragment = nil
        return ua.string == ub.string
    }

    /// サーバーリダイレクト（3xx）の通知です。
    func handleServerRedirect(tabID: UUID) {
        redirectingTabIDs.insert(tabID)
    }

    /// ページ側が始めた遷移（meta refresh / JS の location 変更など）の
    /// 候補です。直前の記録の連鎖内ならリダイレクトとして扱います。
    func handleClientRedirectCandidate(tabID: UUID) {
        if (chainUntilByTabID[tabID] ?? .distantPast) > Date() {
            redirectingTabIDs.insert(tabID)
        }
    }

    private static func isRecordable(_ urlString: String) -> Bool {
        guard let scheme = URL(string: urlString)?.scheme?.lowercased() else {
            return false
        }
        return scheme == "http" || scheme == "https"
    }

    /// タイトルだけが後から変わった場合（SPA 等）に現在ノードへ反映します。
    func handleTitleChanged(tabID: UUID, title: String) {
        guard !title.isEmpty,
              let tab = tabs.first(where: { $0.id == tabID }),
              tab.tree.currentNode?.title != title else { return }
        mutateTab(tabID) { $0.tree.updateCurrentTitle(title) }
        save()
    }

    func handleNavigationStarted(tabID: UUID) {
        loadingTabIDs.insert(tabID)
    }

    /// ページ内のリンク押下など、ユーザーが始めた遷移では
    /// 復元・ツリー移動の期待値を捨てて通常どおり新規記録します。
    func handleUserInitiatedNavigation(tabID: UUID) {
        expectedURLByTabID.removeValue(forKey: tabID)
        expectedMoveByTabID.removeValue(forKey: tabID)
        redirectingTabIDs.remove(tabID)
        chainUntilByTabID.removeValue(forKey: tabID)
    }

    func handleNavigationFinished(tabID: UUID, urlString: String, title: String) {
        loadingTabIDs.remove(tabID)
        recordNavigationIfNeeded(tabID: tabID, urlString: urlString, title: title)
        // ページが落ち着いたら、遅れて来るリダイレクトだけを
        // 2 秒の猶予で続きとみなします（PC 版と同じです）。
        if let until = chainUntilByTabID[tabID] {
            chainUntilByTabID[tabID] = min(
                until, Date().addingTimeInterval(2))
        }
    }

    /// 読み込み失敗でも、行き先 URL はタブに残します
    /// （再読み込みで再試行できるように）。ただしユーザーが次の遷移で
    /// 打ち切った分（cancelled）は記録しません。
    func handleNavigationFailed(tabID: UUID, urlString: String?, errorCode: Int) {
        loadingTabIDs.remove(tabID)
        redirectingTabIDs.remove(tabID)
        if errorCode == NSURLErrorCancelled {
            return
        }
        if let urlString {
            recordNavigationIfNeeded(tabID: tabID, urlString: urlString, title: "")
        } else {
            expectedURLByTabID.removeValue(forKey: tabID)
        }
    }

    // MARK: - タブ操作

    @discardableResult
    func newTab(mode: BrowserMode? = nil, sectionID: UUID? = nil,
                urlString: String? = nil, retentionDays: Int = 3) -> BrowserTab {
        let targetMode = mode ?? activeMode
        let targetSection = sectionID.flatMap { section(id: $0) } ?? activeSection(for: targetMode)
        let tab = BrowserTab(sectionID: targetSection.id, mode: targetMode,
                             retentionDays: retentionDays)
        tabs.append(tab)
        activeMode = targetMode
        activeSectionByMode[targetMode] = targetSection.id
        activeTabID = tab.id
        lastActiveTabByMode[targetMode] = tab.id
        if let urlString {
            open(urlString: urlString, in: tab)
        }
        save()
        emitExtensionEvent(
            type: "tab.created", mode: tab.mode, tabID: tab.id,
            payload: [
                "tabId": tab.id.uuidString.lowercased(),
                "mode": tab.mode.extensionAPIName,
                "sectionId": tab.sectionID.uuidString.lowercased(),
            ])
        return tab
    }

    func selectTab(_ tab: BrowserTab) {
        // 離れるタブの画面を撮っておくと、タブ一覧で
        // 最後に見ていた画面のまま表示できます。
        if let activeTabID, activeTabID != tab.id {
            captureSnapshot(tabID: activeTabID)
        }
        if let index = tabs.firstIndex(where: { $0.id == tab.id }) {
            tabs[index].lastUsedAt = Date()
        }
        activeMode = tab.mode
        activeSectionByMode[tab.mode] = tab.sectionID
        activeTabID = tab.id
        lastActiveTabByMode[tab.mode] = tab.id
        save()
    }

    func closeTab(_ tab: BrowserTab) {
        if tab.mode == .normal {
            openTabTombstones.append(.object([
                "id": .string(tab.id.uuidString.lowercased()),
                "deletedAt": .int(Int64(Date().timeIntervalSince1970 * 1000)),
            ]))
        }
        let wasActive = tab.id == activeTabID
        discardWebView(tabID: tab.id)
        removeSnapshot(tabID: tab.id)
        tabs.removeAll { $0.id == tab.id }
        emitExtensionEvent(
            type: "tab.closed", mode: tab.mode, tabID: tab.id,
            payload: [
                "tabId": tab.id.uuidString.lowercased(),
                "mode": tab.mode.extensionAPIName,
                "sectionId": tab.sectionID.uuidString.lowercased(),
            ])
        if wasActive {
            if let next = tabs(in: tab.mode, sectionID: tab.sectionID).last
                ?? tabs(in: tab.mode).last ?? tabs.last {
                selectTab(next)
            } else {
                newTab(mode: tab.mode)
            }
        }
        save()
    }

    /// 一時タブの保持日数を変更します（0 は当日限り、上限 30 日）。
    func setRetentionDays(_ days: Int, tabID: UUID) {
        mutateTab(tabID) { $0.setRetentionDays(days) }
        save()
    }

    func switchMode(_ mode: BrowserMode) {
        let from = activeMode
        activeMode = mode
        if from != mode {
            emitExtensionEvent(
                type: "mode.switched", mode: mode, tabID: nil,
                payload: ["from": from.extensionAPIName, "to": mode.extensionAPIName])
        }
        if let lastID = lastActiveTabByMode[mode],
           let tab = tabs.first(where: { $0.id == lastID }) {
            selectTab(tab)
            return
        }
        if let tab = tabs(in: mode).last {
            selectTab(tab)
        } else {
            newTab(mode: mode)
        }
    }

    func selectSection(_ section: BrowserSection) {
        activeMode = section.mode
        activeSectionByMode[section.mode] = section.id
        if let tab = tabs(in: section.mode, sectionID: section.id).last {
            selectTab(tab)
        } else {
            newTab(mode: section.mode, sectionID: section.id)
        }
    }

    // MARK: - セクション操作

    @discardableResult
    func addSection(name: String, mode: BrowserMode) -> BrowserSection {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let autoName = "セクション\(sections(in: mode).count)"
        let section = BrowserSection(name: trimmed.isEmpty ? autoName : trimmed, mode: mode)
        sections.append(section)
        save()
        emitExtensionEvent(
            type: "section.created", mode: mode, tabID: nil,
            payload: [
                "sectionId": section.id.uuidString.lowercased(),
                "name": section.name, "mode": mode.extensionAPIName,
            ])
        return section
    }

    /// セクションを削除します。中のタブも一緒に消え、保存領域も消去します。
    /// メインセクションは削除できません。
    func deleteSection(_ section: BrowserSection) {
        guard !section.isMain else { return }
        for tab in tabs where tab.sectionID == section.id {
            discardWebView(tabID: tab.id)
            removeSnapshot(tabID: tab.id)
            emitExtensionEvent(
                type: "tab.closed", mode: tab.mode, tabID: tab.id,
                payload: [
                    "tabId": tab.id.uuidString.lowercased(),
                    "mode": tab.mode.extensionAPIName,
                    "sectionId": tab.sectionID.uuidString.lowercased(),
                ])
        }
        tabs.removeAll { $0.sectionID == section.id }
        sections.removeAll { $0.id == section.id }
        emitExtensionEvent(
            type: "section.removed", mode: section.mode, tabID: nil,
            payload: [
                "sectionId": section.id.uuidString.lowercased(),
                "name": section.name, "mode": section.mode.extensionAPIName,
            ])
        if activeSectionByMode[section.mode] == section.id {
            activeSectionByMode[section.mode] = mainSection(for: section.mode).id
        }
        Task { await dataStoreProvider.removeStore(for: section) }
        if activeTab == nil {
            switchMode(activeMode)
        }
        save()
    }

    // MARK: - ブックマーク・履歴

    func addBookmark(title: String, urlString: String) {
        let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let host = URL(string: urlString)?.host ?? urlString
        let bookmark = Bookmark(
            title: trimmedTitle.isEmpty ? host : trimmedTitle,
            urlString: urlString)
        bookmarks.append(bookmark)
        save()
        emitExtensionEvent(
            type: "bookmark.added", mode: activeMode,
            tabID: activeTabID,
            payload: [
                "id": bookmark.id.uuidString.lowercased(),
                "title": bookmark.title, "url": bookmark.urlString,
            ])
    }

    func deleteBookmark(_ bookmark: Bookmark) {
        bookmarks.removeAll { $0.id == bookmark.id }
        save()
        emitExtensionEvent(
            type: "bookmark.removed", mode: activeMode,
            tabID: activeTabID,
            payload: [
                "id": bookmark.id.uuidString.lowercased(),
                "title": bookmark.title, "url": bookmark.urlString,
            ])
    }

    func isBookmarked(urlString: String) -> Bool {
        bookmarks.contains { $0.urlString == urlString }
    }

    func toggleBookmarkForActiveTab() {
        guard let tab = activeTab, let urlString = tab.currentURLString else { return }
        if let existing = bookmarks.first(where: { $0.urlString == urlString }) {
            deleteBookmark(existing)
        } else {
            addBookmark(title: tab.title, urlString: urlString)
        }
    }

    private func recordHistory(urlString: String, title: String) {
        if history.first?.urlString == urlString { return }
        history.insert(HistoryEntry(urlString: urlString, title: title), at: 0)
        if history.count > 200 {
            history = Array(history.prefix(200))
        }
    }

    // MARK: - 書庫・ウィジェット

    @discardableResult
    func archiveCurrent(memo: String = "") -> ArchivedPage? {
        guard let tab = activeTab, let url = tab.currentURLString else { return nil }
        let item = ArchivedPage(title: tab.title, urlString: url, memo: memo)
        archive.insert(item, at: 0)
        save()
        emitExtensionEvent(
            type: "library.saved", mode: tab.mode, tabID: tab.id,
            payload: libraryItemJSON(item, mode: tab.mode))
        collectLibraryTags(itemID: item.id, tab: tab)
        return item
    }

    /// URL に対応するタブです（今のタブを優先します）。
    /// 書庫タグはページ文脈でしか取れないため、開いている
    /// タブが無い URL では何も起きません。
    private func tab(forURLString urlString: String) -> BrowserTab? {
        if let activeTab, activeTab.currentURLString == urlString {
            return activeTab
        }
        return tabs.first { $0.currentURLString == urlString }
    }

    /// 書庫タグの取得です（paradox.library_tags 契約）。
    /// 対象タブのページ文脈で拡張の js を実行し、整形済みの
    /// タグを返します。対象拡張が無い・無効・タブが開いて
    /// いない場合は空です（何も起きません）。
    func fetchLibraryTags(urlString: String) async -> [String] {
        guard let tab = tab(forURLString: urlString),
              let url = URL(string: urlString),
              let webView = webViews[tab.id] else { return [] }
        let scripts = extensionStore.libraryTagScripts(for: url)
        guard !scripts.isEmpty else { return [] }
        var groups: [[String]] = []
        for script in scripts {
            // 契約形式 (function(){ <内容> })() の返り値を
            // 受けます。Promise が返った場合は待ってから
            // 整形します（同期返却でも同じ結果です）。
            let value = try? await webView.callAsyncJavaScript(
                "return " + script.javaScript + ";",
                arguments: [:], in: nil, in: .page)
            groups.append(ExtensionStore.normalizeLibraryTags(
                value.flatMap { $0 }))
        }
        return ExtensionStore.mergeLibraryTags(groups)
    }

    /// メモに既に載っているタグを除いた分だけを
    /// 「#tag1 #tag2」行として末尾へ足します。
    /// 足すものが無ければ元のメモをそのまま返します。
    nonisolated static func memoAppendingLibraryTags(
        _ memo: String, tags: [String]) -> String {
        let existing = Set(memo.split(whereSeparator: {
            $0.isWhitespace
        }).compactMap { token -> String? in
            token.hasPrefix("#") ? String(token.dropFirst()) : nil
        })
        let fresh = tags.filter { !existing.contains($0) }
        guard !fresh.isEmpty else { return memo }
        let line = fresh.map { "#\($0)" }.joined(separator: " ")
        return memo.isEmpty ? line : memo + "\n" + line
    }

    /// 書庫保存時のタグ追記です。保存自体は先に済ませ、
    /// タグは非同期で後から足します（ページが応答しなくても
    /// 保存が失われないように）。既にメモへ載っているタグは
    /// 重複させません。
    private func collectLibraryTags(itemID: UUID, tab: BrowserTab) {
        guard let urlString = tab.currentURLString else { return }
        Task { @MainActor [weak self] in
            guard let self else { return }
            let tags = await self.fetchLibraryTags(urlString: urlString)
            guard !tags.isEmpty,
                  let index = self.archive.firstIndex(
                      where: { $0.id == itemID }) else { return }
            let merged = Self.memoAppendingLibraryTags(
                self.archive[index].memo, tags: tags)
            guard merged != self.archive[index].memo else { return }
            self.archive[index].memo = merged
            self.archive[index].updatedAt = Date()
            self.save()
            self.emitExtensionEvent(
                type: "library.updated", mode: tab.mode, tabID: tab.id,
                payload: self.libraryItemJSON(
                    self.archive[index], mode: tab.mode))
        }
    }
    func addArchive(title: String, urlString: String, memo: String = "") {
        let item = ArchivedPage(title: title, urlString: urlString, memo: memo)
        archive.insert(item, at: 0)
        save()
        emitExtensionEvent(
            type: "library.saved", mode: activeMode,
            tabID: activeTabID,
            payload: libraryItemJSON(item, mode: activeMode))
        // 保存シート経由の新規保存でもタグフックを走らせます。
        if let tab = tab(forURLString: urlString) {
            collectLibraryTags(itemID: item.id, tab: tab)
        }
    }
    func updateArchive(_ item: ArchivedPage, urlString: String, memo: String) {
        guard let i = archive.firstIndex(where: { $0.id == item.id }) else { return }
        archive[i].urlString = urlString
        archive[i].memo = memo
        archive[i].updatedAt = Date()
        save()
        emitExtensionEvent(
            type: "library.updated", mode: activeMode,
            tabID: activeTabID,
            payload: libraryItemJSON(archive[i], mode: activeMode))
        // 編集シートの保存でもタグフックを走らせます。
        // 事前入力済みのタグは重複除去で二重になりません。
        if let tab = tab(forURLString: urlString) {
            collectLibraryTags(itemID: item.id, tab: tab)
        }
    }
    func updateArchiveMemo(_ item: ArchivedPage, memo: String) {
        guard let i = archive.firstIndex(where: { $0.id == item.id }) else { return }
        archive[i].memo = memo; archive[i].updatedAt = Date(); save()
        emitExtensionEvent(
            type: "library.updated", mode: activeMode,
            tabID: activeTabID,
            payload: libraryItemJSON(archive[i], mode: activeMode))
    }
    func deleteArchive(_ item: ArchivedPage) {
        archive.removeAll { $0.id == item.id }; save()
        emitExtensionEvent(
            type: "library.removed", mode: activeMode,
            tabID: activeTabID, payload: libraryItemJSON(item))
    }
    func addHomeWidget(type: String, size: String = "1x1") {
        homeWidgets.append(HomeWidget(type: type, size: size)); save()
    }
    func deleteHomeWidget(_ widget: HomeWidget) {
        homeWidgets.removeAll { $0.id == widget.id }; save()
    }
    func resizeHomeWidget(_ widget: HomeWidget, size: String) {
        guard let i = homeWidgets.firstIndex(where: { $0.id == widget.id }) else { return }
        homeWidgets[i].size = size; save()
    }
    func updateHomeWidgetConfig(_ widget: HomeWidget, key: String, value: String) {
        guard let i = homeWidgets.firstIndex(where: { $0.id == widget.id }) else { return }
        homeWidgets[i].config[key] = value; save()
    }

    // MARK: - 並び替え・移動（長押しドラッグ用）

    func moveTab(_ tabID: UUID, toIndex index: Int) {
        guard let from = tabs.firstIndex(where: { $0.id == tabID }) else { return }
        let tab = tabs.remove(at: from)
        tabs.insert(tab, at: min(max(index, 0), tabs.count)); save()
    }
    func moveTab(_ tabID: UUID, toSection sectionID: UUID) {
        guard let section = section(id: sectionID),
              let i = tabs.firstIndex(where: { $0.id == tabID }) else { return }
        discardWebView(tabID: tabID)
        tabs[i].sectionID = sectionID; tabs[i].mode = section.mode
        if section.mode != .normal {
            // シークレット／一時へ移したタブの画面は保存しません。
            removeSnapshotFromDisk(tabID: tabID)
        }
        if activeTabID == tabID { activeMode = section.mode; activeSectionByMode[section.mode] = sectionID }
        save()
    }
    func moveTab(_ tabID: UUID, toMode mode: BrowserMode) {
        let section = activeSection(for: mode)
        moveTab(tabID, toSection: section.id)
    }
    func moveSection(_ sectionID: UUID, toIndex index: Int) {
        guard let from = sections.firstIndex(where: { $0.id == sectionID }),
              !sections[from].isMain else { return }
        let section = sections.remove(at: from)
        sections.insert(section, at: min(max(index, 0), sections.count)); save()
    }
    func renameSection(_ section: BrowserSection, name: String) {
        guard let i = sections.firstIndex(where: { $0.id == section.id }) else { return }
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            sections[i].name = trimmed; save()
            emitExtensionEvent(
                type: "section.renamed", mode: sections[i].mode,
                tabID: nil,
                payload: [
                    "sectionId": section.id.uuidString.lowercased(),
                    "name": trimmed, "mode": sections[i].mode.extensionAPIName,
                ])
        }
    }
    func setCookieGroup(_ section: BrowserSection, groupID: UUID) {
        guard let i = sections.firstIndex(where: { $0.id == section.id }) else { return }
        for tab in tabs where tab.sectionID == section.id { discardWebView(tabID: tab.id) }
        sections[i].cookieGroupID = groupID; save()
    }

    /// 誤削除対策として、数秒だけ「元に戻す」できる削除です。
    func closeTabWithUndo(_ tab: BrowserTab) {
        pendingCloseTask?.cancel()
        if let pending = pendingClosedTab { closeTab(pending) }
        pendingClosedTab = tab
        // 画面からは消すが、取り消し期限までは復元できるよう保持します。
        let wasActive = tab.id == activeTabID
        tabs.removeAll { $0.id == tab.id }
        if wasActive {
            if let next = tabs(in: tab.mode).last ?? tabs.last { selectTab(next) }
            else { newTab(mode: tab.mode) }
        }
        save()
        pendingCloseTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 6_000_000_000)
            guard !Task.isCancelled else { return }
            await MainActor.run {
                guard let self, self.pendingClosedTab?.id == tab.id else { return }
                self.discardWebView(tabID: tab.id)
                self.removeSnapshot(tabID: tab.id)
                self.pendingClosedTab = nil
            }
        }
    }
    func undoCloseTab() {
        pendingCloseTask?.cancel(); pendingCloseTask = nil
        guard let tab = pendingClosedTab else { return }
        pendingClosedTab = nil
        tabs.append(tab); selectTab(tab); save()
    }

    // MARK: - チュートリアル用サンプル

    private(set) var sampleTabIDs: Set<UUID> = []
    private(set) var sampleHistoryIDs: Set<UUID> = []
    private(set) var sampleArchiveIDs: Set<UUID> = []

    /// サンプルのタブ・履歴・書庫を生成します。実データとはIDで区別し、
    /// 終了時に片付けます。サンプルページは example.com 等の実在の
    /// 例示用ページを使い、実際に開いて試せます。
    func installTutorialSamples() {
        removeTutorialSamples()
        let section = mainSection(for: .normal)
        func sampleTab(_ pages: [(String, String)]) -> BrowserTab {
            var tree = WorldlineTree()
            for (title, url) in pages { tree.recordNavigation(urlString: url, title: title) }
            // 分岐の例: 戻って別ページへ進んだ形を作ります。
            _ = tree.goBack()
            tree.recordNavigation(urlString: "https://example.org/",
                                  title: "サンプル分岐ページ")
            let tab = BrowserTab(sectionID: section.id, mode: .normal, tree: tree)
            tabs.append(tab); sampleTabIDs.insert(tab.id)
            return tab
        }
        let first = sampleTab([("サンプルページ", "https://example.com/"),
                               ("サンプル次のページ", "https://example.net/")])
        _ = sampleTab([("サンプルタブ2", "https://example.com/")])
        for (title, url) in [("サンプル履歴1", "https://example.com/"),
                             ("サンプル履歴2", "https://example.org/")] {
            let entry = HistoryEntry(urlString: url, title: title)
            history.insert(entry, at: 0); sampleHistoryIDs.insert(entry.id)
        }
        let archived = ArchivedPage(title: "サンプル書庫", urlString: "https://example.com/",
                                    memo: "チュートリアル用サンプルです。")
        archive.insert(archived, at: 0); sampleArchiveIDs.insert(archived.id)
        selectTab(first)
        save()
    }

    func removeTutorialSamples() {
        for id in sampleTabIDs {
            discardWebView(tabID: id)
            removeSnapshot(tabID: id)
        }
        tabs.removeAll { sampleTabIDs.contains($0.id) }
        history.removeAll { sampleHistoryIDs.contains($0.id) }
        archive.removeAll { sampleArchiveIDs.contains($0.id) }
        sampleTabIDs = []; sampleHistoryIDs = []; sampleArchiveIDs = []
        if activeTab == nil { switchMode(activeMode) }
        save()
    }

    func clearHistory() {
        history = []
        historyClearedAtMs = Int64(Date().timeIntervalSince1970 * 1000)
        save()
    }

    // MARK: - 期限切れ掃除

    /// 一時タブの期限切れと、世界線の古い枝の掃除を行います。
    func pruneExpired(now: Date = Date()) {
        let expiredTabs = tabs.filter { $0.isExpired(now: now) }
        if !expiredTabs.isEmpty {
            let affectedSectionIDs = Set(expiredTabs.map { $0.sectionID })
            for tab in expiredTabs {
                discardWebView(tabID: tab.id)
                removeSnapshot(tabID: tab.id)
            }
            tabs.removeAll { tab in expiredTabs.contains { $0.id == tab.id } }
            // そのセクションの一時タブが全部消えたら保存領域も消します。
            for sectionID in affectedSectionIDs {
                guard let section = section(id: sectionID), section.mode == .temporary,
                      tabs.allSatisfy({ $0.sectionID != sectionID }) else { continue }
                Task { await dataStoreProvider.removeStore(for: section) }
            }
        }
        for index in tabs.indices {
            tabs[index].tree.pruneExpired(now: now)
        }
        if activeTab == nil, let fallback = tabs.last {
            activeTabID = fallback.id
            activeMode = fallback.mode
        }
    }

    // MARK: - 永続化

    private struct PersistedState: Codable {
        var sections: [BrowserSection]
        var tabs: [BrowserTab]
        var bookmarks: [Bookmark]
        var history: [HistoryEntry]
        var activeTabID: UUID?
        var activeMode: BrowserMode
        var activeSectionByMode: [String: UUID]
        var colorTheme: ColorTheme
        var appearance: AppearanceChoice
        var agreedTermsVersion: Int
        // 後から追加した項目は旧データに無いため任意にします。
        var tutorialCompleted: Bool?
        var archive: [ArchivedPage]?
        var homeWidgets: [HomeWidget]?
    }

    private func stateFileURL() -> URL {
        let support = FileManager.default.urls(
            for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return support
            .appendingPathComponent("ParadoX", isDirectory: true)
            .appendingPathComponent("state.json")
    }

    private func loadPersistedState() {
        guard let data = try? Data(contentsOf: stateFileURL()) else {
            applyDefaults()
            return
        }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        guard let state = try? decoder.decode(PersistedState.self, from: data) else {
            applyDefaults()
            return
        }
        sections = state.sections
        tabs = state.tabs
        bookmarks = state.bookmarks
        history = state.history
        activeTabID = state.activeTabID
        activeMode = state.activeMode
        activeSectionByMode = Dictionary(uniqueKeysWithValues:
            state.activeSectionByMode.compactMap { key, value in
                BrowserMode(rawValue: key).map { ($0, value) }
            })
        colorTheme = state.colorTheme
        appearance = state.appearance
        agreedTermsVersion = state.agreedTermsVersion
        tutorialCompleted = state.tutorialCompleted ?? false
        archive = state.archive ?? []
        homeWidgets = state.homeWidgets ?? []
    }

    private func applyDefaults() {
        sections = BrowserMode.allCases.map {
            BrowserSection(name: "メイン", mode: $0, isMain: true)
        }
        bookmarks = [
            Bookmark(title: "Discord", urlString: "https://discord.com/app"),
            Bookmark(title: "Slack", urlString: "https://app.slack.com/"),
            Bookmark(title: "Telegram", urlString: "https://web.telegram.org/"),
            Bookmark(title: "WhatsApp", urlString: "https://web.whatsapp.com/"),
            Bookmark(title: "X", urlString: "https://x.com/"),
            Bookmark(title: "Instagram", urlString: "https://www.instagram.com/"),
        ]
        tabs = []
        history = []
    }

    private func ensureMainSections() {
        for mode in BrowserMode.allCases {
            _ = mainSection(for: mode)
            if activeSectionByMode[mode] == nil {
                activeSectionByMode[mode] = mainSection(for: mode).id
            }
        }
    }

    func save() {
        let state = PersistedState(
            sections: sections,
            tabs: tabs.filter { $0.mode != .secret },
            bookmarks: bookmarks,
            history: history,
            activeTabID: activeTabID,
            activeMode: activeMode,
            activeSectionByMode: Dictionary(uniqueKeysWithValues:
                activeSectionByMode.map { ($0.key.rawValue, $0.value) }),
            colorTheme: colorTheme,
            appearance: appearance,
            agreedTermsVersion: agreedTermsVersion,
            tutorialCompleted: tutorialCompleted,
            archive: archive, homeWidgets: homeWidgets)
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        guard let data = try? encoder.encode(state) else { return }
        let url = stateFileURL()
        try? FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: url, options: .atomic)
    }

    private func mutateTab(_ tabID: UUID, _ mutate: (inout BrowserTab) -> Void) {
        guard let index = tabs.firstIndex(where: { $0.id == tabID }) else { return }
        mutate(&tabs[index])
    }
}
