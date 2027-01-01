import SwiftUI

/// ブラウザ本体の画面です。上部にモード（1ボタン）・セクション・メニュー、
/// 下部固定バーに ← ・ → ＋アドレス欄（右端に再読み込み）＋タブ数＋＋ を置きます。
struct BrowserView: View {
    @EnvironmentObject private var store: BrowserStore
    @State private var addressText = ""
    @State private var addressFocused = false
    @State private var showingTree = false
    @State private var showingTabs = false
    @State private var showingMenu = false
    @State private var showingSections = false
    @State private var tutorialStep: Int?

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
                content
                    .animation(.easeInOut(duration: 0.1), value: store.activeTabID)
                bottomBar
            }

            edgeSwipeStrips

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
        .sheet(isPresented: $showingTree) { TreeView() }
        .sheet(isPresented: $showingTabs) { TabsView() }
        .sheet(isPresented: $showingMenu) { MenuView() }
        .sheet(isPresented: $showingSections) { SectionsView() }
        .onChange(of: store.activeTabID) { _, _ in syncAddressText() }
        .onChange(of: store.activeTab?.currentURLString) { _, _ in
            if !addressFocused { syncAddressText() }
        }
        .onChange(of: addressFocused) { _, focused in
            // 編集を終えたら、打ちかけの文字列は捨てて現在のURLに戻します
            // （表示はタイトルのみに戻ります）。
            if !focused { syncAddressText() }
        }
        .onAppear {
            syncAddressText()
            // 初期設定の直後（未完了の場合）にチュートリアルを出します。
            if !store.tutorialCompleted {
                tutorialStep = 0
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

    /// モード切替は1つのボタンに格納し、タップで選択肢を出します。
    /// 現在のモードはボタン表示そのもので分かります。
    private var modeMenu: some View {
        Menu {
            ForEach(BrowserMode.allCases) { mode in
                Button {
                    store.switchMode(mode)
                } label: {
                    if store.activeMode == mode {
                        Label(mode.title, systemImage: "checkmark")
                    } else {
                        Label(mode.title, systemImage: mode.symbolName)
                    }
                }
            }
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
        .accessibilityLabel("モード切替（現在: \(store.activeMode.title)）")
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

    private var bottomBar: some View {
        HStack(spacing: 6) {
            Button {
                store.goBack()
            } label: {
                Image(systemName: "chevron.left")
                    .frame(width: 34, height: 38)
            }
            .disabled(!(store.activeTab?.tree.canGoBack ?? false))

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

            addressField

            Button {
                showingTabs = true
            } label: {
                Text("\(store.tabs(in: store.activeMode).count)")
                    .font(.subheadline.bold())
                    .frame(width: 34, height: 38)
                    .overlay(
                        RoundedRectangle(cornerRadius: 6)
                            .stroke(.white.opacity(0.8), lineWidth: 1.5))
            }
            .accessibilityLabel("タブ一覧")
            // 長押しで新しいタブ／現在のタブを閉じるメニューを出します。
            // タップは従来通りタブ一覧を開きます。
            .contextMenu {
                Button {
                    store.newTab()
                } label: {
                    Label("新しいタブ", systemImage: "plus")
                }
                Button(role: .destructive) {
                    if let tab = store.activeTab {
                        store.closeTab(tab)
                    }
                } label: {
                    Label("タブを閉じる", systemImage: "xmark")
                }
            }

            Button {
                store.newTab()
            } label: {
                Image(systemName: "plus")
                    .frame(width: 34, height: 38)
            }
            .accessibilityLabel("新しいタブ")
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
    /// （世界線ツリーの戻る／進む）。端の細い帯でのみ判定するので、
    /// ページ自体の横スクロールやリンク操作とは喧嘩しません。
    private func edgeStrip(isLeft: Bool) -> some View {
        Color.clear
            .frame(width: 14)
            .frame(maxHeight: .infinity)
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 24)
                    .onEnded { value in
                        if isLeft, value.translation.width > 40 {
                            store.goBack()
                        } else if !isLeft, value.translation.width < -40 {
                            store.goForward()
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

    private func syncAddressText() {
        addressText = store.activeTab?.currentURLString ?? ""
    }
}
