import Foundation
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
    @Published var activeTabID: UUID?
    @Published var activeMode: BrowserMode = .normal
    @Published var activeSectionByMode: [BrowserMode: UUID] = [:]
    @Published var colorTheme: ColorTheme = .purpleBlue
    @Published var appearance: AppearanceChoice = .system
    @Published var agreedTermsVersion: Int = 0
    @Published var loadingTabIDs: Set<UUID> = []

    let dataStoreProvider = DataStoreProvider()
    let syncService: SyncService = UnconfiguredSyncService()

    private var webViews: [UUID: WKWebView] = [:]
    private var delegates: [UUID: WebViewDelegate] = [:]
    /// ツリー移動（戻る／進む／ジャンプ）で読み込む分は新規記録しません。
    private var suppressRecordingTabIDs: Set<UUID> = []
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
    }

    // MARK: - WebView 管理

    /// タブ専用の WKWebView を返します。無ければセクションの保存領域で作ります。
    func webView(for tab: BrowserTab) -> WKWebView {
        if let existing = webViews[tab.id] { return existing }
        let configuration = WKWebViewConfiguration()
        let ownerSection = section(id: tab.sectionID) ?? mainSection(for: tab.mode)
        configuration.websiteDataStore = dataStoreProvider.dataStore(for: ownerSection)
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        configuration.applicationNameForUserAgent = "ParadoX/\(BrowserStore.displayVersion)"

        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.allowsBackForwardNavigationGestures = false
        let delegate = WebViewDelegate(store: self, tabID: tab.id)
        webView.navigationDelegate = delegate
        webView.uiDelegate = delegate
        delegates[tab.id] = delegate
        webViews[tab.id] = webView
        return webView
    }

    private func discardWebView(tabID: UUID) {
        webViews[tabID]?.stopLoading()
        webViews.removeValue(forKey: tabID)
        delegates.removeValue(forKey: tabID)
        suppressRecordingTabIDs.remove(tabID)
        loadingTabIDs.remove(tabID)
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
            suppressRecordingTabIDs.remove(tab.id)
        } else {
            suppressRecordingTabIDs.insert(tab.id)
        }
        webView(for: tab).load(URLRequest(url: url))
    }

    func goBack() {
        guard let tab = activeTab else { return }
        mutateTab(tab.id) { _ = $0.tree.goBack() }
        loadCurrentNode(of: tab.id)
    }

    func goForward() {
        guard let tab = activeTab else { return }
        mutateTab(tab.id) { _ = $0.tree.goForward() }
        loadCurrentNode(of: tab.id)
    }

    func jump(toNode nodeID: UUID) {
        guard let tab = activeTab else { return }
        mutateTab(tab.id) { _ = $0.tree.jump(to: nodeID) }
        loadCurrentNode(of: tab.id)
    }

    private func loadCurrentNode(of tabID: UUID) {
        guard let tab = tabs.first(where: { $0.id == tabID }),
              let urlString = tab.currentURLString,
              let url = URL(string: urlString) else { return }
        load(url: url, in: tab, recordInTree: false)
        save()
    }

    /// WebView の読み込み完了通知を受けて世界線と履歴へ記録します。
    func handleNavigationFinished(tabID: UUID, urlString: String, title: String) {
        loadingTabIDs.remove(tabID)
        guard let tab = tabs.first(where: { $0.id == tabID }) else { return }
        if suppressRecordingTabIDs.contains(tabID) {
            suppressRecordingTabIDs.remove(tabID)
            mutateTab(tabID) { $0.tree.updateCurrentTitle(title) }
        } else {
            mutateTab(tabID) {
                $0.tree.recordNavigation(urlString: urlString, title: title)
            }
            if tab.mode == .normal {
                recordHistory(urlString: urlString, title: title)
            }
        }
        save()
    }

    func handleNavigationStarted(tabID: UUID) {
        loadingTabIDs.insert(tabID)
    }

    func handleNavigationFailed(tabID: UUID) {
        loadingTabIDs.remove(tabID)
        suppressRecordingTabIDs.remove(tabID)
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
        return tab
    }

    func selectTab(_ tab: BrowserTab) {
        activeMode = tab.mode
        activeSectionByMode[tab.mode] = tab.sectionID
        activeTabID = tab.id
        lastActiveTabByMode[tab.mode] = tab.id
        save()
    }

    func closeTab(_ tab: BrowserTab) {
        let wasActive = tab.id == activeTabID
        discardWebView(tabID: tab.id)
        tabs.removeAll { $0.id == tab.id }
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

    /// 画面端スワイプでのタブ移動です。端のタブでさらに外へ進むと新規タブになります。
    func swipeToAdjacentTab(direction: Int) {
        guard let tab = activeTab else { return }
        let siblings = tabs(in: tab.mode, sectionID: tab.sectionID)
        guard let index = siblings.firstIndex(where: { $0.id == tab.id }) else { return }
        let nextIndex = index + direction
        if siblings.indices.contains(nextIndex) {
            selectTab(siblings[nextIndex])
        } else {
            newTab(mode: tab.mode, sectionID: tab.sectionID)
        }
    }

    /// 一時タブの保持日数を変更します（0 は当日限り、上限 30 日）。
    func setRetentionDays(_ days: Int, tabID: UUID) {
        mutateTab(tabID) { $0.setRetentionDays(days) }
        save()
    }

    func switchMode(_ mode: BrowserMode) {
        activeMode = mode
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
        return section
    }

    /// セクションを削除します。中のタブも一緒に消え、保存領域も消去します。
    /// メインセクションは削除できません。
    func deleteSection(_ section: BrowserSection) {
        guard !section.isMain else { return }
        for tab in tabs where tab.sectionID == section.id {
            discardWebView(tabID: tab.id)
        }
        tabs.removeAll { $0.sectionID == section.id }
        sections.removeAll { $0.id == section.id }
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
        bookmarks.append(Bookmark(title: trimmedTitle.isEmpty ? host : trimmedTitle,
                                  urlString: urlString))
        save()
    }

    func deleteBookmark(_ bookmark: Bookmark) {
        bookmarks.removeAll { $0.id == bookmark.id }
        save()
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

    func clearHistory() {
        history = []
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
            agreedTermsVersion: agreedTermsVersion)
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
