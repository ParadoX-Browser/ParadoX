import SwiftUI
import UIKit

/// ブラウザ本体の画面です。上部にモード（1ボタン）・セクション・メニュー、
/// 下部固定バーに ← ・ → ＋アドレス欄（右端に再読み込み）＋タブ数＋＋ を置きます。
struct BrowserView: View {
    @EnvironmentObject private var store: BrowserStore
    @Environment(\.scenePhase) private var scenePhase
    @State private var addressText = ""
    @State private var addressFocused = false
    @State private var showingTree = false
    @State private var showingTabs = false
    @State private var showingMenu = false
    @State private var showingSections = false
    @State private var tutorialStep: Int?
    @State private var panel: PanelKind?
    @State private var showingSplash = false
    @State private var showingModePopup = false
    @State private var showingTabButtonPopup = false
    @State private var collapsingTabID: UUID?
    @State private var lastArchived: ArchivedPage?
    @State private var editingArchive: ArchivedPage?
    @State private var findText = ""
    @State private var showingFind = false
    @State private var showingBookmarkBar = false
    @State private var edgeSwipeOffset: CGFloat = 0
    @State private var clearingAddress = false
    @State private var showingZoom = false
    @State private var zoomValue: Double = 1
    @State private var zoomOriginal: Double = 1
    @State private var screenshotItem: ScreenshotItem?
    @State private var toast: String?

    enum PanelKind: Identifiable {
        case archive, downloads, extensions, sync, vault, history
        case settings, librarySearch, help, widgets
        var id: Self { self }
    }

    var body: some View {
        ZStack {
            AuroraBackground(theme: store.colorTheme,
                             dimmed: store.activeMode == .secret)
                .animation(.easeInOut(duration: 0.1), value: store.activeMode)

            VStack(spacing: 0) {
                topBar
                if let tab = store.activeTab, store.loadingTabIDs.contains(tab.id) {
                    ProgressView()
                        .progressViewStyle(.linear)
                        .tint(.white)
                }
                if store.passkeyGuidanceTabID == store.activeTabID,
                   let tabID = store.activeTabID {
                    passkeyGuidance(tabID: tabID)
                }
                content
                    .offset(x: edgeSwipeOffset)
                    .shadow(color: .black.opacity(
                        edgeSwipeOffset == 0 ? 0 : 0.35),
                            radius: 12,
                            x: edgeSwipeOffset > 0 ? -6 : 6)
                    .tabExpandEffect(trigger: store.activeTabID)
                    .tabCollapseEffect(
                        isCollapsing: collapsingTabID != nil
                            && collapsingTabID == store.activeTabID) {
                        if let id = collapsingTabID,
                           let tab = store.tabs.first(where: { $0.id == id }) {
                            store.closeTabWithUndo(tab)
                        }
                        collapsingTabID = nil
                    }
                    .animation(.easeInOut(duration: 0.1), value: store.activeTabID)
                bottomBar
            }

            if store.activeTab?.isHome != true {
                edgeSwipeStrips
            }

            if store.pendingClosedTab != nil {
                undoBar
            }
            if let lastArchived {
                archiveToast(lastArchived)
            }
            if let toast {
                VStack {
                    Spacer()
                    Text(toast)
                        .font(.subheadline.bold())
                        .padding(.horizontal, 16).padding(.vertical, 10)
                        .background(.regularMaterial, in: Capsule())
                        .padding(.bottom, 84)
                }
                .transition(.opacity)
            }
            if showingModePopup { modePopup }
            if showingTabButtonPopup { tabButtonPopup }
            if showingFind { findBar }
            if showingZoom { zoomPanel }
            if showingBookmarkBar {
                BookmarkBarView(
                    onClose: { showingBookmarkBar = false },
                    onArchive: { archiveNow() },
                    onScreenshot: { takeScreenshot() },
                    onZoom: { openZoomPanel() })
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            panelOverlay
            if showingSplash {
                SplashView(theme: store.colorTheme) {
                    showingSplash = false
                }
                .ignoresSafeArea()
            }

            if let step = tutorialStep {
                TutorialOverlay(
                    showingTree: showingTree,
                    showingMenu: showingMenu,
                    showingSections: showingSections,
                    step: Binding(
                        get: { tutorialStep ?? step },
                        set: { tutorialStep = $0 }),
                    onFinish: {
                        withAnimation(.easeInOut(duration: 0.1)) {
                            tutorialStep = nil
                        }
                        store.completeTutorial()
                    })
            }
        }
        .animation(.easeOut(duration: 0.22), value: showingBookmarkBar)
        .animation(.easeOut(duration: 0.22), value: showingZoom)
        .sheet(isPresented: $showingTree) { TreeView() }
        .sheet(item: $screenshotItem) { item in
            ShareSheet(items: [item.image])
        }
        .crossGesture(theme: store.colorTheme,
                      isEnabled: panel == nil && !showingMenu
                          && !showingTabs && !showingSections
                          && !showingBookmarkBar) { direction in
            handleCross(direction)
        }
        .alert("アップデートが来ました！",
               isPresented: Binding(
                   get: { store.updateChecker.availableUpdate != nil },
                   set: { if !$0 { store.updateChecker.snooze() } })) {
            Button("ダウンロードする") {
                if let update = store.updateChecker.availableUpdate,
                   let url = URL(string: update.testFlightURL) {
                    UIApplication.shared.open(url)
                }
                store.updateChecker.availableUpdate = nil
            }
            Button("あとで", role: .cancel) {
                store.updateChecker.snooze()
            }
        } message: {
            if let update = store.updateChecker.availableUpdate {
                Text("新しいバージョン I\(update.version) (\(update.build)) があります（現在 \(BrowserStore.displayVersion)）。\nダウンロードしますか？")
            }
        }
        .alert("拡張機能のアップデートが来ました！",
               isPresented: Binding(
                   get: {
                       !store.extensionUpdateChecker.available.isEmpty
                           && store.updateChecker.availableUpdate == nil
                   },
                   set: { if !$0 { store.extensionUpdateChecker.snooze() } })) {
            Button("拡張機能を開く") {
                store.extensionUpdateChecker.dismissForOpeningPanel()
                panel = .extensions
            }
            Button("あとで", role: .cancel) {
                store.extensionUpdateChecker.snooze()
            }
        } message: {
            Text(store.extensionUpdateChecker.available.map {
                "「\($0.name)」v\($0.currentVersion) → v\($0.newVersion)"
            }.joined(separator: "\n")
                + "\n拡張機能画面の「インストール済み」から更新できます。")
        }
        .alert("パスワードを保存しますか？",
               isPresented: Binding(
                   get: { store.pendingCredential != nil },
                   set: { if !$0 { store.pendingCredential = nil } })) {
            Button("保存") {
                if let pending = store.pendingCredential {
                    _ = try? store.vaultStore.save(
                        origin: pending.origin,
                        username: pending.username,
                        password: pending.password)
                    showToast("保存しました")
                }
                store.pendingCredential = nil
            }
            Button("やめる", role: .cancel) {
                store.pendingCredential = nil
            }
        } message: {
            Text(store.pendingCredential?.origin ?? "")
        }
        .sheet(item: $editingArchive) { item in
            ArchiveEditView(item: item)
                .environmentObject(store)
        }
        .onChange(of: store.activeTabID) { _, _ in syncAddressText() }
        .onChange(of: store.activeTab?.currentURLString) { _, _ in
            if !addressFocused { syncAddressText() }
        }
        .onChange(of: addressFocused) { _, focused in
            if !focused {
                if clearingAddress {
                    // 全消しボタンで一瞬外れただけなので編集を続けます。
                    addressFocused = true
                    addressText = ""
                } else {
                    // 編集を終えたら、打ちかけの文字列は捨てて
                    // 現在のURLに戻します（表示はタイトルのみに戻ります）。
                    syncAddressText()
                }
            }
        }
        .onAppear {
            syncAddressText()
            if SplashDailyGate.consumeShouldShowToday() {
                showingSplash = true
            }
            Task {
                await store.updateChecker.checkOnLaunch(
                    mode: store.activeMode)
                await store.extensionUpdateChecker.checkIfNeeded(
                    mode: store.activeMode,
                    extensions: store.extensionStore)
            }
            // 初期設定の直後（未完了の場合）にチュートリアルを出します。
            if !store.tutorialCompleted {
                tutorialStep = 0
            }
        }
        .onChange(of: scenePhase) { _, phase in
            // 日を越えて復帰したときは、未更新分を改めて案内します。
            guard phase == .active else { return }
            Task {
                await store.extensionUpdateChecker.checkIfNeeded(
                    mode: store.activeMode,
                    extensions: store.extensionStore)
            }
        }
        .onChange(of: store.activeMode) { _, mode in
            Task {
                await store.extensionUpdateChecker.checkIfNeeded(
                    mode: mode, extensions: store.extensionStore)
            }
        }
        .onChange(of: store.tutorialRequested) { _, requested in
            if requested {
                tutorialStep = 0
                store.tutorialRequested = false
            }
        }
    }

    // MARK: - 上部（モード・セクション）

    private var topBar: some View {
        VStack(spacing: 6) {
            HStack(spacing: 8) {
                modeMenu
                Button {
                    showingSections = true
                } label: {
                    Label(store.activeSection(for: store.activeMode).name,
                          systemImage: "square.grid.2x2")
                        .font(.caption)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(Color.white.opacity(0.15), in: Capsule())
                        .foregroundStyle(.white)
                }
                .buttonStyle(.plain)
                Spacer()
                Button {
                    showingMenu = true
                } label: {
                    Image(systemName: "line.3.horizontal")
                        .frame(width: 34, height: 30)
                        .background(Color.white.opacity(0.15), in: Capsule())
                        .foregroundStyle(.white)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("メニュー")
            }

            if let tab = store.activeTab, tab.mode == .temporary {
                HStack(spacing: 8) {
                    Image(systemName: "clock")
                        .font(.caption)
                    Text(retentionLabel(tab))
                        .font(.caption)
                    Spacer()
                    Stepper("", value: retentionBinding(tab), in: 0...30)
                        .labelsHidden()
                }
                .foregroundStyle(.white)
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .background(Color.black.opacity(0.18), in: RoundedRectangle(cornerRadius: 6))
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
    }

    /// モード切替は1つのボタンに格納し、タップで自前ポップアップを
    /// 出します（iOS 標準メニューは使いません）。
    private var modeMenu: some View {
        Button {
            showingModePopup = true
        } label: {
            HStack(spacing: 4) {
                Image(systemName: store.activeMode.symbolName)
                Text(store.activeMode.title)
                Image(systemName: "chevron.down")
                    .font(.caption2)
            }
            .font(.caption.weight(.bold))
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(Color.white.opacity(0.35), in: Capsule())
            .foregroundStyle(.white)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("モード切替（現在: \(store.activeMode.title)）")
    }

    private var modePopup: some View {
        popupCard {
            ForEach(BrowserMode.allCases) { mode in
                popupRow(mode.title, symbol: mode.symbolName,
                         checked: store.activeMode == mode) {
                    store.switchMode(mode)
                    showingModePopup = false
                }
            }
        } onDismiss: { showingModePopup = false }
    }

    private var tabButtonPopup: some View {
        popupCard {
            popupRow("新しいタブ", symbol: "plus", checked: false) {
                showingTabButtonPopup = false
                store.newTab()
            }
            popupRow("タブを閉じる", symbol: "xmark", checked: false) {
                showingTabButtonPopup = false
                collapseActiveTab()
            }
        } onDismiss: { showingTabButtonPopup = false }
    }

    private func popupCard<Content: View>(
        @ViewBuilder content: () -> Content,
        onDismiss: @escaping () -> Void
    ) -> some View {
        ZStack {
            Color.black.opacity(0.3).ignoresSafeArea()
                .onTapGesture { onDismiss() }
            VStack(alignment: .leading, spacing: 2) {
                content()
            }
            .padding(10)
            .frame(width: 230)
            .background(.regularMaterial,
                        in: RoundedRectangle(cornerRadius: 14))
            .shadow(color: .black.opacity(0.3), radius: 16, y: 6)
        }
    }

    private func popupRow(_ title: String, symbol: String, checked: Bool,
                          action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: symbol).frame(width: 22)
                Text(title)
                Spacer()
                if checked { Image(systemName: "checkmark") }
            }
            .padding(.vertical, 10).padding(.horizontal, 8)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(.primary)
    }

    private func retentionLabel(_ tab: BrowserTab) -> String {
        if tab.retentionDays == 0 {
            return "一時タブ（当日限り）"
        }
        return "一時タブ（保持 \(tab.retentionDays) 日）"
    }

    private func retentionBinding(_ tab: BrowserTab) -> Binding<Int> {
        Binding(
            get: { store.tabs.first { $0.id == tab.id }?.retentionDays ?? tab.retentionDays },
            set: { store.setRetentionDays($0, tabID: tab.id) })
    }

    // MARK: - 中央（ホーム／ページ）

    @ViewBuilder
    private var content: some View {
        if let tab = store.activeTab {
            if tab.isHome {
                HomeView(tab: tab)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                WebViewContainer(store: store, tab: tab)
                    .id(tab.id)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Color.white)
            }
        } else {
            Spacer()
        }
    }

    // MARK: - 下部固定バー

    /// タップと長押しを排他的に受けるジェスチャーです。
    private func tapOrLongPress(tap: @escaping () -> Void,
                                longPress: @escaping () -> Void)
        -> some Gesture {
        LongPressGesture(minimumDuration: 0.4)
            .onEnded { _ in longPress() }
            .exclusively(before: TapGesture().onEnded { tap() })
    }

    private var bottomBar: some View {
        HStack(spacing: 6) {
            Button {
                store.goBack()
            } label: {
                Image(systemName: "chevron.left")
                    .frame(width: 34, height: 38)
            }
            .disabled(!(store.activeTab?.tree.canGoBack ?? false))
            .opacity(store.activeTab?.tree.canGoBack == true ? 1 : 0.3)
            .accessibilityLabel("戻る")

            Button {
                showingTree = true
            } label: {
                Text("・")
                    .font(.title3.bold())
                    .frame(width: 34, height: 38)
            }
            .accessibilityLabel("ツリーを開く")

            Button {
                store.goForward()
            } label: {
                Image(systemName: "chevron.right")
                    .frame(width: 34, height: 38)
            }
            .disabled(!(store.activeTab?.tree.canGoForward ?? false))
            .opacity(store.activeTab?.tree.canGoForward == true ? 1 : 0.3)
            .accessibilityLabel("進む")

            addressField

            // Button に onLongPressGesture を付けると Button 側の
            // ジェスチャーに負けて長押しが効かないため、タップと
            // 長押しを排他ジェスチャーで受けます。
            Image(systemName: "plus")
                .frame(width: 34, height: 38)
                .contentShape(Rectangle())
                .gesture(tapOrLongPress(
                    tap: { store.newTab() },
                    longPress: { showingTabButtonPopup = true }))
                .accessibilityLabel("新しいタブ")
                .accessibilityAddTraits(.isButton)
                .accessibilityAction { store.newTab() }

            Text("\(store.tabs(in: store.activeMode).count)")
                .font(.subheadline.bold())
                .frame(width: 34, height: 38)
                .overlay(
                    RoundedRectangle(cornerRadius: 6)
                        .stroke(.white.opacity(0.8), lineWidth: 1.5))
                .contentShape(Rectangle())
                .gesture(tapOrLongPress(
                    tap: { showingTabs = true },
                    longPress: { showingTabButtonPopup = true }))
                .accessibilityLabel("タブ一覧")
                .accessibilityAddTraits(.isButton)
                .accessibilityAction { showingTabs = true }
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 8)
        .padding(.vertical, 8)
        .background(.black.opacity(0.22))
    }

    /// アドレス／検索欄です。ページ表示中はタイトルだけを表示し、
    /// タップして編集に入るとURL（または検索語）を編集できます。
    /// 右端に再読み込み（読み込み中は停止）ボタンを置き、
    /// ダブルタップで全選択できます。
    private var addressField: some View {
        HStack(spacing: 2) {
            AddressTextField(
                text: addressDisplayBinding,
                isFocused: $addressFocused,
                placeholder: "検索またはアドレスを入力",
                onSubmit: {
                    store.navigateActiveTab(toInput: addressText)
                    addressFocused = false
                })
            if addressFocused {
                // 編集中は再読み込みの代わりに全消しバツを出します。
                Button {
                    clearingAddress = true
                    addressText = ""
                    DispatchQueue.main.async { clearingAddress = false }
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.black.opacity(0.45))
                        .frame(width: 32, height: 38)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("入力内容を全消し")
            } else {
                Button {
                    store.reloadOrStopActiveTab()
                } label: {
                    Image(systemName: isLoadingActiveTab ? "xmark" : "arrow.clockwise")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.black.opacity(0.65))
                        .frame(width: 32, height: 38)
                }
                .buttonStyle(.plain)
                .disabled(!isLoadingActiveTab && store.activeTab?.currentURLString == nil)
                .accessibilityLabel(isLoadingActiveTab ? "読み込みを停止" : "再読み込み")
            }
        }
        .padding(.leading, 12)
        .padding(.trailing, 2)
        .frame(height: 38)
        .background(Color.white.opacity(0.92), in: Capsule())
    }

    private var isLoadingActiveTab: Bool {
        guard let tab = store.activeTab else { return false }
        return store.loadingTabIDs.contains(tab.id)
    }

    // MARK: - 画面端スワイプで戻る／進む

    private var edgeSwipeStrips: some View {
        HStack {
            edgeStrip(isLeft: true)
            Spacer()
            edgeStrip(isLeft: false)
        }
        .padding(.vertical, 90)
    }

    /// 左端から右スワイプで戻り、右端から左スワイプで進みます
    /// （世界線ツリーの戻る／進む）。指の動きに合わせてページ全体が
    /// 滑り、離した位置で確定／元の位置へ戻ります。戻れる／進める
    /// 先が無い場合は少しだけ抵抗感のある動きにします。
    /// 端の細い帯でのみ判定するので、ページ自体の横スクロールや
    /// リンク操作とは喧嘩しません。
    private func edgeStrip(isLeft: Bool) -> some View {
        Color.clear
            .frame(width: 14)
            .frame(maxHeight: .infinity)
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 8)
                    .onChanged { value in
                        let dx = value.translation.width
                        let canMove = isLeft
                            ? store.activeTab?.tree.canGoBack == true
                            : store.activeTab?.tree.canGoForward == true
                        if isLeft, dx > 0 {
                            edgeSwipeOffset = canMove
                                ? dx : min(dx * 0.25, 24)
                        } else if !isLeft, dx < 0 {
                            edgeSwipeOffset = canMove
                                ? dx : max(dx * 0.25, -24)
                        }
                    }
                    .onEnded { value in
                        let dx = value.translation.width
                        let width = UIScreen.main.bounds.width
                        if isLeft, dx > 70,
                           store.activeTab?.tree.canGoBack == true {
                            withAnimation(.easeOut(duration: 0.18)) {
                                edgeSwipeOffset = width
                            }
                            DispatchQueue.main.asyncAfter(
                                deadline: .now() + 0.18) {
                                store.goBack()
                                edgeSwipeOffset = 0
                            }
                        } else if !isLeft, dx < -70,
                                  store.activeTab?.tree.canGoForward == true {
                            withAnimation(.easeOut(duration: 0.18)) {
                                edgeSwipeOffset = -width
                            }
                            DispatchQueue.main.asyncAfter(
                                deadline: .now() + 0.18) {
                                store.goForward()
                                edgeSwipeOffset = 0
                            }
                        } else {
                            withAnimation(.easeOut(duration: 0.18)) {
                                edgeSwipeOffset = 0
                            }
                        }
                    })
    }

    /// 編集中はURL（addressText）、非編集中はページタイトルだけを
    /// アドレス欄に表示するためのバインディングです。
    private var addressDisplayBinding: Binding<String> {
        Binding(
            get: { addressFocused ? addressText : addressDisplayTitle },
            set: { addressText = $0 })
    }

    /// 非編集時に表示するタイトルです。タイトルが空ならホスト名、
    /// それも空ならURLを表示します。ホームでは空にして
    /// 検索プレースホルダーを出します。
    private var addressDisplayTitle: String {
        guard let tab = store.activeTab, !tab.isHome else { return "" }
        if !tab.title.isEmpty { return tab.title }
        return tab.currentURLString ?? ""
    }

    // MARK: - パネル・十字・演出

    @ViewBuilder
    private var panelOverlay: some View {
        SlideInPanel(isPresented: $showingMenu, theme: store.colorTheme,
                     widthFraction: 0.68, scrollable: true) {
            MenuView(onSelect: { destination in
                showingMenu = false
                handleMenu(destination)
            }, onClose: { showingMenu = false })
        }
        SlideInPanel(isPresented: $showingTabs, theme: store.colorTheme,
                     widthFraction: 0.92, scrollable: false) {
            TabsView { showingTabs = false }
        }
        SlideInPanel(isPresented: $showingSections, theme: store.colorTheme,
                     widthFraction: 0.72, scrollable: false) {
            SectionsView { showingSections = false }
        }
        SlideInPanel(isPresented: panelBinding(.archive),
                     theme: store.colorTheme, widthFraction: 0.72,
                     scrollable: false) {
            ArchivePanel { panel = nil }
        }
        SlideInPanel(isPresented: panelBinding(.downloads),
                     theme: store.colorTheme, widthFraction: 0.72,
                     scrollable: false) {
            DownloadsPanel(downloads: store.downloadManager) { panel = nil }
        }
        SlideInPanel(isPresented: panelBinding(.extensions),
                     theme: store.colorTheme, widthFraction: 0.8,
                     scrollable: false) {
            ExtensionsPanel(extensions: store.extensionStore) { panel = nil }
        }
        SlideInPanel(isPresented: panelBinding(.sync),
                     theme: store.colorTheme, widthFraction: 0.72,
                     scrollable: false) {
            SyncPanel(sync: store.syncEngine, vault: store.vaultStore) {
                panel = nil
            }
        }
        SlideInPanel(isPresented: panelBinding(.vault),
                     theme: store.colorTheme, widthFraction: 0.72,
                     scrollable: false) {
            VaultPanel(vault: store.vaultStore, onClose: { panel = nil },
                       onFill: fillCredential)
        }
        SlideInPanel(isPresented: panelBinding(.history),
                     theme: store.colorTheme, widthFraction: 0.72,
                     scrollable: false) {
            HistoryPanel { panel = nil }
        }
        SlideInPanel(isPresented: panelBinding(.settings),
                     theme: store.colorTheme, widthFraction: 0.72,
                     scrollable: false) {
            SettingsPanel { panel = nil }
        }
        SlideInPanel(isPresented: panelBinding(.librarySearch),
                     theme: store.colorTheme, widthFraction: 0.8,
                     scrollable: false) {
            LibrarySearchPanel { panel = nil }
        }
        SlideInPanel(isPresented: panelBinding(.help),
                     theme: store.colorTheme, widthFraction: 0.72,
                     scrollable: false) {
            HelpContactPanel { panel = nil }
        }
        SlideInPanel(isPresented: panelBinding(.widgets),
                     theme: store.colorTheme, widthFraction: 0.8,
                     scrollable: false) {
            WidgetPickerPanel { panel = nil }
        }
    }

    private func panelBinding(_ kind: PanelKind) -> Binding<Bool> {
        Binding(get: { panel == kind },
                set: { if !$0, panel == kind { panel = nil } })
    }

    private func handleMenu(_ destination: MenuDestination) {
        switch destination {
        case .translate:
            showToast("翻訳は未対応です")
        case .zoom:
            openZoomPanel()
        case .findInPage:
            showingFind = true
        case .settings, .theme:
            panel = .settings
        case .history:
            panel = .history
        case .bookmark:
            showingBookmarkBar = true
        case .archiveCurrent:
            archiveNow()
        case .sections:
            showingSections = true
        case .sync:
            panel = .sync
        case .downloads:
            panel = .downloads
        case .vault:
            panel = .vault
        case .librarySearch:
            panel = .librarySearch
        case .extensions:
            panel = .extensions
        case .tutorial:
            tutorialStep = 0
        case .help:
            panel = .help
        }
    }

    /// 確認なしで即座に書庫へ追加し、下に通知を出します。
    /// 「編集」からリンクとメモを変更できます。
    private func archiveNow() {
        guard let item = store.archiveCurrent() else {
            showToast("追加できるページがありません")
            return
        }
        withAnimation(.easeInOut(duration: 0.1)) {
            lastArchived = item
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) {
            if lastArchived?.id == item.id {
                withAnimation(.easeInOut(duration: 0.1)) {
                    lastArchived = nil
                }
            }
        }
    }

    private func passkeyGuidance(tabID: UUID) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "key.slash")
                .foregroundStyle(.orange)
            VStack(alignment: .leading, spacing: 3) {
                Text("このブラウザではパスキーを使えません")
                    .font(.subheadline.bold())
                Text("Appleのブラウザ用許可が下りるまでは、「別の方法を試す」からパスワードや確認コードでログインしてください。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            Button("別の方法") {
                store.chooseAnotherGoogleSignInMethod(tabID: tabID)
            }
            .font(.subheadline.bold())
            Button {
                store.dismissPasskeyGuidance()
            } label: {
                Image(systemName: "xmark")
            }
            .accessibilityLabel("案内を閉じる")
        }
        .padding(12)
        .background(.regularMaterial)
    }

    private func archiveToast(_ item: ArchivedPage) -> some View {
        VStack {
            Spacer()
            HStack(spacing: 12) {
                Text("書庫に追加しました！").font(.subheadline)
                Button("編集") {
                    editingArchive = item
                    lastArchived = nil
                }
                .font(.subheadline.bold())
            }
            .padding(.horizontal, 16).padding(.vertical, 10)
            .background(.regularMaterial, in: Capsule())
            .shadow(color: .black.opacity(0.25), radius: 10, y: 4)
            .padding(.bottom, 84)
        }
        .transition(.opacity)
    }

    private func handleCross(_ direction: CrossGestureDirection) {
        switch direction {
        case .up:
            store.newTab()
            showToast("新しいタブを開きました")
        case .down:
            collapseActiveTab()
        case .left:
            archiveNow()
        case .right:
            showingBookmarkBar = true
        case .center:
            showingTree = true
        }
    }

    /// 長押し削除・十字削除は、追加演出の逆再生で吸い込まれてから
    /// 閉じ、「元に戻す」できる形にします。
    private func collapseActiveTab() {
        guard let tab = store.activeTab else { return }
        collapsingTabID = tab.id
    }

    private var undoBar: some View {
        VStack {
            Spacer()
            HStack(spacing: 12) {
                Text("タブを閉じました").font(.subheadline)
                Button("元に戻す") { store.undoCloseTab() }
                    .font(.subheadline.bold())
            }
            .padding(.horizontal, 16).padding(.vertical, 10)
            .background(.regularMaterial, in: Capsule())
            .shadow(color: .black.opacity(0.25), radius: 10, y: 4)
            .padding(.bottom, 84)
        }
    }

    private var findBar: some View {
        VStack {
            HStack(spacing: 8) {
                TextField("ページ内検索", text: $findText)
                    .textFieldStyle(.roundedBorder)
                    .autocorrectionDisabled()
                    .onSubmit { findInPage() }
                Button("検索") { findInPage() }
                    .foregroundStyle(.white).font(.subheadline.bold())
                Button {
                    showingFind = false
                } label: {
                    Image(systemName: "xmark").foregroundStyle(.white)
                }
                .buttonStyle(.plain)
            }
            .padding(10)
            .background(.black.opacity(0.35),
                        in: RoundedRectangle(cornerRadius: 10))
            .padding(.horizontal, 12)
            .padding(.top, 54)
            Spacer()
        }
    }

    private func findInPage() {
        guard let tab = store.activeTab, !findText.isEmpty else { return }
        let escaped = findText
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "'", with: "\\'")
        store.webView(for: tab).evaluateJavaScript(
            "window.find('\(escaped)')")
    }

    private struct ScreenshotItem: Identifiable {
        let id = UUID()
        let image: UIImage
    }

    /// ブックマークバーが消えてから画面を撮り、共有シートで渡します。
    private func takeScreenshot() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
            guard let window = UIApplication.shared.connectedScenes
                .compactMap({ $0 as? UIWindowScene })
                .flatMap(\.windows)
                .first(where: \.isKeyWindow) else {
                showToast("スクリーンショットを撮れませんでした")
                return
            }
            let renderer = UIGraphicsImageRenderer(bounds: window.bounds)
            let image = renderer.image { _ in
                window.drawHierarchy(in: window.bounds,
                                     afterScreenUpdates: true)
            }
            screenshotItem = ScreenshotItem(image: image)
        }
    }

    /// ズームパネルを開きます。開いた時点の倍率を覚えておき、
    /// キャンセルで元の倍率に戻します。
    private func openZoomPanel() {
        guard let tab = store.activeTab else { return }
        zoomOriginal = Double(store.webView(for: tab).pageZoom)
        zoomValue = zoomOriginal
        showingZoom = true
    }

    private func applyZoom(_ value: Double) {
        zoomValue = value
        guard let tab = store.activeTab else { return }
        store.webView(for: tab).pageZoom = CGFloat(value)
    }

    /// 画面下のズーム倍率設定です。スライダーと倍率ボタンで選び、
    /// キャンセルで元の倍率に戻して閉じます。
    private var zoomPanel: some View {
        VStack {
            Spacer()
            VStack(spacing: 12) {
                HStack {
                    Text("ズーム").font(.headline)
                    Spacer()
                    Text("\(Int((zoomValue * 100).rounded()))%")
                        .font(.headline.monospacedDigit())
                }
                Slider(value: Binding(
                    get: { zoomValue },
                    set: { applyZoom($0) }),
                       in: 0.5...2.0, step: 0.05)
                HStack(spacing: 8) {
                    ForEach([0.5, 0.75, 1.0, 1.25, 1.5, 2.0],
                            id: \.self) { preset in
                        Button("\(Int(preset * 100))%") {
                            applyZoom(preset)
                        }
                        .font(.caption.bold())
                        .padding(.horizontal, 10).padding(.vertical, 8)
                        .background(abs(zoomValue - preset) < 0.001
                                    ? store.colorTheme.accent
                                    : Color.white.opacity(0.15),
                                    in: RoundedRectangle(cornerRadius: 6))
                        .foregroundStyle(.white)
                        .buttonStyle(.plain)
                    }
                }
                HStack(spacing: 12) {
                    Button("キャンセル") {
                        applyZoom(zoomOriginal)
                        showingZoom = false
                    }
                    .font(.subheadline.bold())
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 12)
                    .background(Color.white.opacity(0.15),
                                in: RoundedRectangle(cornerRadius: 6))
                    .foregroundStyle(.white)
                    .buttonStyle(.plain)
                    Button("完了") {
                        showingZoom = false
                        showToast("ズーム \(Int((zoomValue * 100).rounded()))%")
                    }
                    .font(.subheadline.bold())
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 12)
                    .background(store.colorTheme.accent,
                                in: RoundedRectangle(cornerRadius: 6))
                    .foregroundStyle(.white)
                    .buttonStyle(.plain)
                }
            }
            .padding(16)
            .foregroundStyle(.white)
            .background(.black.opacity(0.55),
                        in: RoundedRectangle(cornerRadius: 14))
            .padding(.horizontal, 12)
            .padding(.bottom, 76)
        }
        .transition(.move(edge: .bottom).combined(with: .opacity))
    }

    private func fillCredential(_ entry: VaultEntry) {
        guard store.activeMode == .normal, let tab = store.activeTab,
              let url = tab.currentURLString,
              VaultStore.origin(of: url) == entry.origin else {
            showToast("このページには入力できません")
            return
        }
        let user = entry.username
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "'", with: "\\'")
        let pass = entry.password
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "'", with: "\\'")
        let js = """
        (()=>{const u=document.querySelector('input[type=email],input[name*=user i],input[name*=mail i],input[autocomplete=username]');
        const p=document.querySelector('input[type=password]');
        if(u){u.focus();u.value='\(user)';u.dispatchEvent(new Event('input',{bubbles:true}));}
        if(p){p.focus();p.value='\(pass)';p.dispatchEvent(new Event('input',{bubbles:true}));}})()
        """
        store.webView(for: tab).evaluateJavaScript(js)
        showToast("入力しました")
    }

    private func showToast(_ message: String) {
        withAnimation(.easeInOut(duration: 0.1)) { toast = message }
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
            withAnimation(.easeInOut(duration: 0.1)) {
                if toast == message { toast = nil }
            }
        }
    }

    private func syncAddressText() {
        addressText = store.activeTab?.currentURLString ?? ""
    }
}
