import SwiftUI

/// ブラウザ本体の画面です。下部固定バー（← ・ → ＋アドレス欄＋タブ数＋≡）を
/// Android 版の仕様に合わせて置きます。
struct BrowserView: View {
    @EnvironmentObject private var store: BrowserStore
    @State private var addressText = ""
    @FocusState private var addressFocused: Bool
    @State private var showingTree = false
    @State private var showingTabs = false
    @State private var showingMenu = false
    @State private var showingSections = false

    var body: some View {
        ZStack {
            store.colorTheme.backgroundGradient
                .ignoresSafeArea()

            VStack(spacing: 0) {
                topBar
                if let tab = store.activeTab, store.loadingTabIDs.contains(tab.id) {
                    ProgressView()
                        .progressViewStyle(.linear)
                        .tint(.white)
                }
                content
                bottomBar
            }

            edgeSwipeStrips
        }
        .sheet(isPresented: $showingTree) { TreeView() }
        .sheet(isPresented: $showingTabs) { TabsView() }
        .sheet(isPresented: $showingMenu) { MenuView() }
        .sheet(isPresented: $showingSections) { SectionsView() }
        .onChange(of: store.activeTabID) { _, _ in syncAddressText() }
        .onChange(of: store.activeTab?.currentURLString) { _, _ in
            if !addressFocused { syncAddressText() }
        }
        .onAppear { syncAddressText() }
    }

    // MARK: - 上部（モード・セクション）

    private var topBar: some View {
        VStack(spacing: 6) {
            HStack(spacing: 8) {
                ForEach(BrowserMode.allCases) { mode in
                    Button {
                        store.switchMode(mode)
                    } label: {
                        Label(mode.title, systemImage: mode.symbolName)
                            .font(.caption.weight(store.activeMode == mode ? .bold : .regular))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(
                                store.activeMode == mode
                                    ? Color.white.opacity(0.35)
                                    : Color.white.opacity(0.15),
                                in: Capsule())
                            .foregroundStyle(.white)
                    }
                    .buttonStyle(.plain)
                }
                Spacer()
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

            TextField("検索またはアドレスを入力", text: $addressText)
                .focused($addressFocused)
                .textFieldStyle(.plain)
                .keyboardType(.webSearch)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .submitLabel(.go)
                .onSubmit {
                    store.navigateActiveTab(toInput: addressText)
                    addressFocused = false
                }
                .padding(.horizontal, 12)
                .frame(height: 38)
                .background(Color.white.opacity(0.92), in: Capsule())
                .foregroundStyle(.black)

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

            Button {
                showingMenu = true
            } label: {
                Image(systemName: "line.3.horizontal")
                    .frame(width: 34, height: 38)
            }
            .accessibilityLabel("メニュー")
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 8)
        .padding(.vertical, 8)
        .background(.black.opacity(0.22))
    }

    // MARK: - 画面端スワイプでタブ移動

    private var edgeSwipeStrips: some View {
        HStack {
            edgeStrip(direction: -1)
            Spacer()
            edgeStrip(direction: 1)
        }
        .padding(.vertical, 90)
    }

    private func edgeStrip(direction: Int) -> some View {
        Color.clear
            .frame(width: 14)
            .frame(maxHeight: .infinity)
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 24)
                    .onEnded { value in
                        if direction < 0, value.translation.width > 40 {
                            store.swipeToAdjacentTab(direction: -1)
                        } else if direction > 0, value.translation.width < -40 {
                            store.swipeToAdjacentTab(direction: 1)
                        }
                    })
    }

    private func syncAddressText() {
        addressText = store.activeTab?.currentURLString ?? ""
    }
}
