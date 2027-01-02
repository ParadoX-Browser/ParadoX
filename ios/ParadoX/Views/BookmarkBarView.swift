import SwiftUI
import UIKit

/// ブックマークバーです。Android 版の二段バーに合わせています。
///
/// - 上段: 左端「＋」ノード（今いるタブを登録、登録済みは「✓」で解除）
///   ＋ブックマーク＋よく使うサジェスト（薄いチップ、通常モードのみ）。
///   1段の容量は画面幅の1.4倍分で、超えた分は上へ段を増やします。
///   横スライドは全段連動し、段の長さは最も長い段に統一します。
/// - 下段（固定）: ホーム／書庫へ／スクリーンショット／ズーム。
struct BookmarkBarView: View {
    @EnvironmentObject private var store: BrowserStore
    @Environment(\.colorScheme) private var colorScheme
    var onClose: () -> Void
    var onArchive: () -> Void
    var onScreenshot: () -> Void
    var onZoom: () -> Void

    @State private var showingAddBookmark = false
    @State private var newBookmarkTitle = ""
    @State private var newBookmarkURL = ""
    @State private var actionSuggestion: Suggestion?
    @State private var dismissedURLs: Set<String> =
        Set(UserDefaults.standard.stringArray(
            forKey: "suggestDismissedURLs") ?? [])

    private struct Suggestion: Identifiable {
        var title: String
        var urlString: String
        var id: String { urlString }
        var host: String { URL(string: urlString)?.host ?? urlString }
    }

    private enum Chip: Identifiable {
        case plus
        case bookmark(Bookmark)
        case suggestion(Suggestion)

        var id: String {
            switch self {
            case .plus: return "plus"
            case .bookmark(let bookmark): return "bm-\(bookmark.id)"
            case .suggestion(let suggestion): return "sg-\(suggestion.urlString)"
            }
        }

        var title: String {
            switch self {
            case .plus: return "＋"
            case .bookmark(let bookmark): return bookmark.title
            case .suggestion(let suggestion): return suggestion.title
            }
        }
    }

    var body: some View {
        let palette = PanelPalette(theme: store.colorTheme,
                                   colorScheme: colorScheme)
        GeometryReader { geometry in
            ZStack(alignment: .bottom) {
                Color.black.opacity(0.35)
                    .ignoresSafeArea()
                    .onTapGesture { onClose() }
                    .accessibilityLabel("閉じる")
                    .accessibilityAddTraits(.isButton)
                    .accessibilityAction { onClose() }

                sheet(palette: palette, screenWidth: geometry.size.width,
                      screenHeight: geometry.size.height)
                    .padding(.horizontal, 10)
                    .padding(.bottom, 68)
            }
        }
        .environment(\.panelPalette, palette)
        .alert("ブックマークを追加", isPresented: $showingAddBookmark) {
            TextField("名前", text: $newBookmarkTitle)
            TextField("URL", text: $newBookmarkURL)
                .keyboardType(.URL)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
            Button("追加") {
                if let url = AddressInput.resolve(newBookmarkURL) {
                    store.addBookmark(title: newBookmarkTitle,
                                      urlString: url.absoluteString)
                }
                newBookmarkTitle = ""
                newBookmarkURL = ""
            }
            Button("やめる", role: .cancel) {
                newBookmarkTitle = ""
                newBookmarkURL = ""
            }
        }
        .confirmationDialog(actionSuggestion?.title ?? "",
                            isPresented: Binding(
                                get: { actionSuggestion != nil },
                                set: { if !$0 { actionSuggestion = nil } }),
                            titleVisibility: .visible) {
            Button("ブックマークに登録") {
                if let suggestion = actionSuggestion,
                   !store.isBookmarked(urlString: suggestion.urlString) {
                    store.addBookmark(title: suggestion.title,
                                      urlString: suggestion.urlString)
                }
                actionSuggestion = nil
            }
            Button("新しいタブで開く") {
                if let suggestion = actionSuggestion {
                    store.newTab(urlString: suggestion.urlString)
                    onClose()
                }
                actionSuggestion = nil
            }
            Button("サジェストから外す", role: .destructive) {
                if let suggestion = actionSuggestion {
                    dismissSuggestion(suggestion.urlString)
                }
                actionSuggestion = nil
            }
            Button("やめる", role: .cancel) { actionSuggestion = nil }
        }
    }

    private func sheet(palette: PanelPalette, screenWidth: CGFloat,
                       screenHeight: CGFloat) -> some View {
        let rows = packedRows(screenWidth: screenWidth)
        let rowWidth = rows.map(rowContentWidth).max() ?? 0
        let rowsHeight = CGFloat(rows.count) * 50
        return VStack(spacing: 0) {
            // 超えた段は上へ増えます（最後の段が一番上）。
            // 1つのスクロール領域に全段を入れるので、横スライドは
            // 全段連動し、段の長さも統一されます。
            ScrollView([.horizontal, .vertical], showsIndicators: false) {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(rows.reversed().enumerated()),
                            id: \.offset) { _, row in
                        HStack(spacing: 8) {
                            ForEach(row) { chip in
                                chipView(chip, palette: palette)
                            }
                            Spacer(minLength: 0)
                        }
                        .frame(width: max(rowWidth, screenWidth - 40),
                               alignment: .leading)
                    }
                }
                .padding(2)
            }
            .frame(height: min(rowsHeight + 4, screenHeight * 0.6))

            Divider()
                .overlay(palette.text.opacity(0.25))
                .padding(.horizontal, 6)
                .padding(.vertical, 8)

            // 下段（固定）
            HStack(spacing: 8) {
                bottomItem("house", "ホーム", palette: palette) {
                    onClose()
                    goHome()
                }
                bottomItem("books.vertical", "書庫へ", palette: palette) {
                    onClose()
                    onArchive()
                }
                bottomItem("camera", "スクリーンショット",
                           palette: palette) {
                    onClose()
                    onScreenshot()
                }
                bottomItem("magnifyingglass", "ズーム", palette: palette) {
                    onClose()
                    onZoom()
                }
            }
        }
        .padding(.horizontal, 10)
        .padding(.top, 10)
        .padding(.bottom, 8)
        .background(
            RoundedRectangle(cornerRadius: 18)
                .fill(LinearGradient(
                    colors: [palette.backgroundTop, palette.backgroundBottom],
                    startPoint: .topLeading, endPoint: .bottomTrailing)))
        .overlay(
            RoundedRectangle(cornerRadius: 18)
                .stroke(palette.text.opacity(0.25), lineWidth: 1))
        .shadow(color: .black.opacity(0.3), radius: 16, y: 6)
    }

    // MARK: - チップ

    private var currentPageURL: String? {
        store.activeTab?.currentURLString
    }

    private var isCurrentBookmarked: Bool {
        guard let currentPageURL else { return false }
        return store.isBookmarked(urlString: currentPageURL)
    }

    private var chips: [Chip] {
        [.plus] + store.bookmarks.map(Chip.bookmark)
            + suggestions.map(Chip.suggestion)
    }

    /// チップの概算幅です（段詰めの容量計算用）。
    private func chipWidth(_ chip: Chip) -> CGFloat {
        switch chip {
        case .plus:
            return 52
        case .bookmark(let bookmark):
            return 28 + textWidth(bookmark.title) + 28
        case .suggestion(let suggestion):
            return 28 + textWidth("よく使う", size: 11)
                + 8 + 28 + textWidth(suggestion.title) + 28
        }
    }

    private func textWidth(_ text: String, size: CGFloat = 15) -> CGFloat {
        (text as NSString).size(
            withAttributes: [.font: UIFont.systemFont(ofSize: size)]).width
    }

    private func packedRows(screenWidth: CGFloat) -> [[Chip]] {
        let capacity = screenWidth * 1.4
        var rows: [[Chip]] = []
        var current: [Chip] = []
        var currentWidth: CGFloat = 0
        for chip in chips {
            let width = chipWidth(chip) + 8
            if !current.isEmpty, currentWidth + width > capacity {
                rows.append(current)
                current = []
                currentWidth = 0
            }
            current.append(chip)
            currentWidth += width
        }
        if !current.isEmpty { rows.append(current) }
        return rows
    }

    private func rowContentWidth(_ row: [Chip]) -> CGFloat {
        row.reduce(4) { $0 + chipWidth($1) + 8 }
    }

    @ViewBuilder
    private func chipView(_ chip: Chip, palette: PanelPalette) -> some View {
        switch chip {
        case .plus:
            Button {
                if currentPageURL == nil {
                    showingAddBookmark = true
                } else {
                    store.toggleBookmarkForActiveTab()
                }
            } label: {
                Text(isCurrentBookmarked ? "✓" : "＋")
                    .font(.system(size: 20))
                    .foregroundStyle(isCurrentBookmarked
                                     ? Color.white : palette.text)
                    .frame(width: 52, height: 44)
                    .background(isCurrentBookmarked
                                ? store.colorTheme.accent
                                : palette.tileBackground,
                                in: RoundedRectangle(cornerRadius: 10))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isCurrentBookmarked
                                ? "ブックマーク解除"
                                : "今のページをブックマーク")
        case .bookmark(let bookmark):
            Button {
                open(urlString: bookmark.urlString)
            } label: {
                HStack(spacing: 8) {
                    ChipFavicon(urlString: bookmark.urlString,
                                allowFetch: store.activeTab?.mode
                                    .keepsPersistentTraces ?? false)
                    Text(bookmark.title)
                        .font(.system(size: 15))
                        .foregroundStyle(palette.text)
                        .lineLimit(1)
                }
                .padding(.horizontal, 12)
                .frame(height: 44)
                .background(palette.tileBackground,
                            in: RoundedRectangle(cornerRadius: 10))
            }
            .simultaneousGesture(
                LongPressGesture(minimumDuration: 0.4)
                    .onEnded { _ in
                        store.newTab(urlString: bookmark.urlString)
                        onClose()
                    })
        case .suggestion(let suggestion):
            Button {
                open(urlString: suggestion.urlString)
            } label: {
                HStack(spacing: 8) {
                    Text("よく使う")
                        .font(.system(size: 11))
                        .foregroundStyle(palette.muted)
                        .lineLimit(1)
                    ChipFavicon(urlString: suggestion.urlString,
                                allowFetch: true)
                    Text(suggestion.title)
                        .font(.system(size: 15))
                        .foregroundStyle(palette.muted)
                        .lineLimit(1)
                }
                .padding(.horizontal, 12)
                .frame(height: 44)
                .background(palette.tileBackground,
                            in: RoundedRectangle(cornerRadius: 10))
                .opacity(0.72)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("よく使う: \(suggestion.title)")
            .simultaneousGesture(
                LongPressGesture(minimumDuration: 0.4)
                    .onEnded { _ in actionSuggestion = suggestion })
        }
    }

    private func bottomItem(_ symbol: String, _ title: String,
                            palette: PanelPalette,
                            action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 0) {
                Image(systemName: symbol)
                    .font(.system(size: 24))
                    .foregroundStyle(palette.text)
                    .frame(height: 30)
                Text(title)
                    .font(.system(size: title.count > 6 ? 9 : 11))
                    .foregroundStyle(palette.muted)
                    .lineLimit(1)
            }
            .padding(.top, 12)
            .padding(.bottom, 10)
            .frame(maxWidth: .infinity)
            .frame(height: 72)
            .background(palette.tileBackground,
                        in: RoundedRectangle(cornerRadius: 12))
            .contentShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
    }

    // MARK: - 動作

    private func open(urlString: String) {
        if let tab = store.activeTab {
            store.open(urlString: urlString, in: tab)
        }
        onClose()
    }

    private func goHome() {
        guard let tab = store.activeTab, !tab.isHome else { return }
        store.newTab(mode: tab.mode, sectionID: tab.sectionID)
    }

    private func dismissSuggestion(_ urlString: String) {
        dismissedURLs.insert(urlString)
        UserDefaults.standard.set(Array(dismissedURLs.prefix(200)),
                                  forKey: "suggestDismissedURLs")
    }

    // MARK: - よく使うサジェスト

    /// 履歴からよく開くサイトを出します（最大8件、通常モードのみ）。
    /// 頻度に新しさの重み（30日で半分）を掛け、ブックマーク済み・
    /// 外したもの・今開いているページは除き、同じホストは1件だけです。
    /// iOS版の履歴はセクション別ではないため、セクションでは分けません。
    private var suggestions: [Suggestion] {
        guard store.activeMode == .normal else { return [] }
        let now = Date()
        var byURL: [String: (title: String, count: Int, last: Date)] = [:]
        for entry in store.history {
            if var found = byURL[entry.urlString] {
                found.count += 1
                if entry.visitedAt > found.last {
                    found.last = entry.visitedAt
                    if !entry.title.isEmpty { found.title = entry.title }
                }
                byURL[entry.urlString] = found
            } else {
                byURL[entry.urlString] = (
                    entry.title.isEmpty
                        ? (URL(string: entry.urlString)?.host ?? entry.urlString)
                        : entry.title,
                    1, entry.visitedAt)
            }
        }
        let candidates = byURL
            .filter { url, _ in
                !dismissedURLs.contains(url)
                    && url != currentPageURL
                    && !store.isBookmarked(urlString: url)
            }
            .sorted { lhs, rhs in
                let lhsScore = score(count: lhs.value.count,
                                     last: lhs.value.last, now: now)
                let rhsScore = score(count: rhs.value.count,
                                     last: rhs.value.last, now: now)
                if lhsScore != rhsScore { return lhsScore > rhsScore }
                return lhs.value.last > rhs.value.last
            }
        var hosts: Set<String> = []
        var out: [Suggestion] = []
        for (url, value) in candidates {
            let host = URL(string: url)?.host ?? url
            guard hosts.insert(host).inserted else { continue }
            out.append(Suggestion(title: value.title, urlString: url))
            if out.count >= 8 { break }
        }
        return out
    }

    private func score(count: Int, last: Date, now: Date) -> Double {
        let ageDays = max(0, now.timeIntervalSince(last)) / 86400
        return Double(count) * pow(0.5, ageDays / 30)
    }
}

/// ブックマークチップ用の小さな favicon です（枠は確保します）。
private struct ChipFavicon: View {
    let urlString: String
    let allowFetch: Bool
    @State private var favicon: UIImage?

    var body: some View {
        Group {
            if let favicon {
                Image(uiImage: favicon)
                    .resizable()
                    .frame(width: 20, height: 20)
                    .clipShape(RoundedRectangle(cornerRadius: 4))
            } else {
                Color.clear.frame(width: 20, height: 20)
            }
        }
        .task(id: urlString) {
            let host = URL(string: urlString)?.host ?? urlString
            favicon = await FaviconLoader.shared.image(
                forHost: host, allowFetch: allowFetch)
        }
    }
}
