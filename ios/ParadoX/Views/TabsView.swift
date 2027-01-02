import SwiftUI
import UIKit

/// カード型タブ一覧です。iOS 標準の表示機能（contextMenu 等）は使わず、
/// 長押しドラッグで並び替え・セクション変更・左右端でモード変更が
/// できる自前 UI にしています（Android 版に合わせた操作です）。
struct TabsView: View {
    @Environment(\.panelPalette) private var palette
    @EnvironmentObject private var store: BrowserStore
    var onClose: () -> Void = {}
    @State private var mode: BrowserMode = .normal
    @State private var searchText = ""
    @State private var expandedSectionIDs: Set<UUID> = []
    @State private var draggingTabID: UUID?
    @State private var dragOffset: CGSize = .zero
    @State private var actionTab: BrowserTab?

    /// タブカードは横3列です。
    private let columns = Array(
        repeating: GridItem(.flexible(), spacing: 8), count: 3)

    var body: some View {
        ZStack {
            VStack(spacing: 12) {
                HStack {
                    Text("タブ").font(.headline).foregroundStyle(palette.text)
                    Spacer()
                    Button("閉じる") { onClose() }
                        .foregroundStyle(palette.text)
                }
                searchField
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        ForEach(visibleSections) { section in
                            sectionGroup(section)
                        }
                    }
                    .padding(.bottom, 16)
                }
                modePicker
            }
            .padding(16)

            if let tab = actionTab {
                tabActionPopup(tab)
            }
        }
        .onAppear {
            mode = store.activeMode
            expandedSectionIDs = [store.activeSection(for: mode).id]
            // カードはページ画面が主役なので、今のタブを撮り直し、
            // 通常モードの保存済みスナップショットも読み込みます。
            store.captureActiveTabSnapshot()
            store.loadPersistedSnapshots()
        }
        .onChange(of: mode) { _, newMode in
            expandedSectionIDs = [store.activeSection(for: newMode).id]
        }
    }

    private var modePicker: some View {
        HStack(spacing: 6) {
            ForEach(BrowserMode.allCases) { candidate in
                Button {
                    mode = candidate
                } label: {
                    Text(candidate.title)
                        .font(.subheadline.bold())
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                        .background(mode == candidate
                                    ? store.colorTheme.accent
                                    : palette.tileBackground,
                                    in: RoundedRectangle(cornerRadius: 6))
                        .foregroundStyle(mode == candidate
                                         ? Color.white : palette.text)
                }
                .buttonStyle(.plain)
            }
        }
    }

    private var searchField: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass").foregroundStyle(palette.muted)
            TextField("タブを検索", text: $searchText)
                .foregroundStyle(palette.text)
                .autocorrectionDisabled()
            if !searchText.isEmpty {
                Button { searchText = "" } label: {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(palette.muted)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 12)
        .frame(height: 38)
        .background(palette.tileBackground, in: Capsule())
    }

    private var isSearching: Bool {
        !searchText.trimmingCharacters(in: .whitespaces).isEmpty
    }

    private var visibleSections: [BrowserSection] {
        let sections = store.sections(in: mode)
            .sorted { ($0.isMain ? 0 : 1) < ($1.isMain ? 0 : 1) }
        guard isSearching else { return sections }
        return sections.filter { !tabs(in: $0).isEmpty }
    }

    private func tabs(in section: BrowserSection) -> [BrowserTab] {
        // 最後に使ったタブが一番上（左上）に来るよう、
        // セクション内は最近使った順に並べます。
        let base = store.tabs(in: mode, sectionID: section.id)
            .sorted {
                let lhs = $0.lastUsedAt ?? $0.createdAt
                let rhs = $1.lastUsedAt ?? $1.createdAt
                if lhs != rhs { return lhs > rhs }
                return $0.createdAt > $1.createdAt
            }
        let query = searchText.trimmingCharacters(in: .whitespaces).lowercased()
        guard !query.isEmpty else { return base }
        return base.filter {
            $0.title.lowercased().contains(query)
                || ($0.currentURLString ?? "").lowercased().contains(query)
        }
    }

    private func isExpanded(_ section: BrowserSection) -> Bool {
        isSearching || expandedSectionIDs.contains(section.id)
    }

    private func sectionGroup(_ section: BrowserSection) -> some View {
        let sectionTabs = tabs(in: section)
        let expanded = isExpanded(section)
        let isActiveSection = mode == store.activeMode
            && section.id == store.activeSection(for: mode).id
        return VStack(alignment: .leading, spacing: 10) {
            Button {
                withAnimation(.easeInOut(duration: 0.1)) {
                    if expandedSectionIDs.contains(section.id) {
                        expandedSectionIDs.remove(section.id)
                    } else {
                        expandedSectionIDs.insert(section.id)
                    }
                }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: expanded ? "chevron.down" : "chevron.right")
                        .font(.caption.bold())
                    Image(systemName: "square.grid.2x2").font(.caption)
                    Text(section.name).font(.subheadline.bold()).lineLimit(1)
                    if isActiveSection {
                        Text("今開いている")
                            .font(.caption2.bold())
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(palette.tileBackground, in: Capsule())
                    }
                    Spacer()
                    Text("\(sectionTabs.count) タブ").font(.caption)
                        .foregroundStyle(palette.muted)
                }
                .foregroundStyle(palette.text)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if expanded {
                LazyVGrid(columns: columns, spacing: 8) {
                    ForEach(sectionTabs) { tab in
                        tabCard(tab)
                    }
                    if !isSearching {
                        newTabCard(section: section)
                    }
                }
                .animation(.easeInOut(duration: 0.1), value: sectionTabs.map(\.id))
            }
        }
    }

    /// カードは文字ではなくページ画面（スナップショット）が主役で、
    /// タイトルは下部に小さく添えます。
    private func tabCard(_ tab: BrowserTab) -> some View {
        let isActive = tab.id == store.activeTabID
        let isDragging = draggingTabID == tab.id
        return VStack(spacing: 0) {
            ZStack(alignment: .topTrailing) {
                snapshotArea(tab)
                    .frame(maxWidth: .infinity)
                    .frame(height: 112)
                    .clipped()
                if tab.mode == .temporary, let expiresAt = tab.expiresAt {
                    Text("期限: \(expiresAt.formatted(date: .abbreviated, time: .shortened))")
                        .font(.caption2.bold())
                        .foregroundStyle(.white)
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(.orange.opacity(0.85), in: Capsule())
                        .frame(maxWidth: .infinity, alignment: .topLeading)
                        .padding(6)
                }
                Button {
                    withAnimation(.easeInOut(duration: 0.1)) {
                        store.closeTabWithUndo(tab)
                    }
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.body)
                        .foregroundStyle(.white, .black.opacity(0.45))
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("タブを閉じる")
            }
            HStack(spacing: 4) {
                TabFavicon(tab: tab)
                Text(tab.title)
                    .font(.caption.weight(isActive ? .bold : .semibold))
                    .foregroundStyle(palette.text)
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 6)
            .frame(height: 26)
            .background(isActive ? store.colorTheme.accent.opacity(0.35)
                                 : palette.tileBackground)
        }
        .clipShape(RoundedRectangle(cornerRadius: 6))
        .overlay(RoundedRectangle(cornerRadius: 6)
            .stroke(isActive ? store.colorTheme.accent
                             : palette.muted.opacity(0.35),
                    lineWidth: isActive ? 2 : 1))
        .scaleEffect(isDragging ? 1.05 : 1)
        .offset(isDragging ? dragOffset : .zero)
        .zIndex(isDragging ? 2 : 0)
        .shadow(color: .black.opacity(isDragging ? 0.35 : 0), radius: 10, y: 4)
        .onTapGesture {
            guard draggingTabID == nil else { return }
            store.selectTab(tab)
            onClose()
        }
        .gesture(longPressDrag(tab))
    }

    /// カード上部の画面表示です。スナップショットがあればそれを、
    /// ホームタブはロゴ、無ければ favicon＋ホスト名で代替します。
    @ViewBuilder
    private func snapshotArea(_ tab: BrowserTab) -> some View {
        if tab.isHome {
            ZStack {
                AuroraBackground(theme: store.colorTheme,
                                 dimmed: tab.mode == .secret)
                VStack(spacing: 4) {
                    Image("Logo")
                        .resizable().scaledToFit()
                        .frame(width: 44, height: 44)
                    ParadoXWordmark(theme: store.colorTheme, fontSize: 16)
                }
            }
        } else if let snapshot = store.tabSnapshots[tab.id] {
            Image(uiImage: snapshot)
                .resizable()
                .scaledToFill()
        } else {
            ZStack {
                palette.tileBackground
                VStack(spacing: 6) {
                    TabFavicon(tab: tab, size: 36)
                    Text(tab.currentURLString.flatMap {
                        URL(string: $0)?.host
                    } ?? tab.title)
                        .font(.caption2)
                        .foregroundStyle(palette.muted)
                        .lineLimit(1)
                        .padding(.horizontal, 6)
                }
            }
        }
    }

    /// 長押しで持ち上げ、そのままドラッグします。
    /// 上下で並び替え、大きく左右へ運ぶとモード変更、
    /// 動かさず離すと自前の操作ポップアップ（セクション移動等）を開きます。
    private func longPressDrag(_ tab: BrowserTab) -> some Gesture {
        LongPressGesture(minimumDuration: 0.35)
            .sequenced(before: DragGesture(minimumDistance: 0))
            .onChanged { value in
                switch value {
                case .second(true, let drag):
                    draggingTabID = tab.id
                    dragOffset = drag?.translation ?? .zero
                default:
                    break
                }
            }
            .onEnded { value in
                defer { draggingTabID = nil; dragOffset = .zero }
                guard case .second(true, let drag) = value, let drag else { return }
                let t = drag.translation
                if abs(t.width) > 140, abs(t.width) > abs(t.height) * 1.5 {
                    // 左右端へ運ぶとモード変更（左=前のモード、右=次のモード）。
                    let modes = BrowserMode.allCases
                    if let index = modes.firstIndex(of: tab.mode) {
                        let next = t.width > 0 ? index + 1 : index - 1
                        if modes.indices.contains(next) {
                            store.moveTab(tab.id, toMode: modes[next])
                            mode = modes[next]
                        }
                    }
                    return
                }
                if abs(t.height) > 60 {
                    // 上下ドラッグで並び替え（横3列なので1行分＝3件刻み）。
                    let steps = Int((t.height / 146).rounded()) * 3
                    if let current = store.tabs.firstIndex(where: { $0.id == tab.id }) {
                        withAnimation(.easeInOut(duration: 0.1)) {
                            store.moveTab(tab.id, toIndex: current + steps)
                        }
                    }
                    return
                }
                if abs(t.width) < 12, abs(t.height) < 12 {
                    actionTab = tab
                }
            }
    }

    private func tabActionPopup(_ tab: BrowserTab) -> some View {
        ZStack {
            Color.black.opacity(0.35)
                .ignoresSafeArea()
                .onTapGesture { actionTab = nil }
            VStack(alignment: .leading, spacing: 4) {
                Text(tab.title).font(.headline).lineLimit(1)
                    .padding(.bottom, 6)
                Text("セクションへ移動").font(.caption).foregroundStyle(palette.muted)
                ForEach(store.sections(in: tab.mode)) { section in
                    popupRow(section.name,
                             checked: section.id == tab.sectionID) {
                        store.moveTab(tab.id, toSection: section.id)
                        actionTab = nil
                    }
                }
                Divider().padding(.vertical, 4)
                Text("モードへ移動").font(.caption).foregroundStyle(palette.muted)
                ForEach(BrowserMode.allCases) { candidate in
                    popupRow(candidate.title, checked: candidate == tab.mode) {
                        store.moveTab(tab.id, toMode: candidate)
                        mode = candidate
                        actionTab = nil
                    }
                }
                Divider().padding(.vertical, 4)
                Button(role: .destructive) {
                    store.closeTabWithUndo(tab)
                    actionTab = nil
                } label: {
                    Label("タブを閉じる", systemImage: "xmark")
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 8)
                }
                .buttonStyle(.plain)
            }
            .padding(16)
            .frame(maxWidth: 320)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
            .shadow(color: .black.opacity(0.3), radius: 16, y: 6)
            .padding(.horizontal, 24)
        }
    }

    private func popupRow(_ title: String, checked: Bool,
                          action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Text(title)
                Spacer()
                if checked { Image(systemName: "checkmark") }
            }
            .padding(.vertical, 8)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(palette.text)
    }

    private func newTabCard(section: BrowserSection) -> some View {
        Button {
            store.newTab(mode: mode, sectionID: section.id)
            onClose()
        } label: {
            VStack(spacing: 8) {
                Image(systemName: "plus").font(.title2)
                Text("新しいタブ").font(.caption)
            }
            .foregroundStyle(palette.text)
            .frame(height: 138)
            .frame(maxWidth: .infinity)
            .background(palette.tileBackground,
                        in: RoundedRectangle(cornerRadius: 6))
        }
        .buttonStyle(.plain)
    }
}

/// タブの favicon です。取れなければ頭文字で代替します。
private struct TabFavicon: View {
    let tab: BrowserTab
    var size: CGFloat = 14
    @State private var favicon: UIImage?

    private var host: String? {
        tab.currentURLString.flatMap { URL(string: $0)?.host }
    }

    var body: some View {
        Group {
            if let favicon {
                Image(uiImage: favicon)
                    .resizable()
                    .clipShape(RoundedRectangle(cornerRadius: size * 0.25))
            } else {
                Text(String(tab.title.prefix(1)))
                    .font(.system(size: size * 0.7, weight: .bold))
                    .foregroundStyle(.white)
                    .background(Color.gray.opacity(0.6),
                                in: RoundedRectangle(
                                    cornerRadius: size * 0.25))
            }
        }
        .frame(width: size, height: size)
        .task(id: host) {
            guard let host else { return }
            favicon = await FaviconLoader.shared.image(
                forHost: host,
                allowFetch: tab.mode.keepsPersistentTraces)
        }
    }
}
