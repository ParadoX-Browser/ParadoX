import SwiftUI
import UIKit

/// ホーム画面です。角ばった半透明タイルのブックマークを並べます。
/// タイルの比率・角丸は PC 版（150×110・角丸 6px）に寄せています。
struct HomeView: View {
    @EnvironmentObject private var store: BrowserStore
    let tab: BrowserTab
    @State private var showingAddBookmark = false
    @State private var newBookmarkTitle = ""
    @State private var newBookmarkURL = ""
    @State private var deletingBookmark: Bookmark?
    @State private var showingAddChoice = false
    @State private var showingWidgetPicker = false
    @State private var editingWidget: HomeWidget?

    /// タイルは横3列です。ウィジェットの2列幅はこの中で成立させます。
    private enum TileItem: Identifiable {
        case add
        case widget(HomeWidget)
        case bookmark(Bookmark)
        var id: String {
            switch self {
            case .add: return "add"
            case .widget(let widget): return "widget-\(widget.id)"
            case .bookmark(let bookmark): return "bookmark-\(bookmark.id)"
            }
        }
        var columnSpan: Int {
            switch self {
            case .widget(let widget):
                return widget.size.hasPrefix("2") ? 2 : 1
            default:
                return 1
            }
        }
    }

    private var tileRows: [[TileItem]] {
        var items: [TileItem] = [.add]
        items += store.homeWidgets.map(TileItem.widget)
        items += store.bookmarks.map(TileItem.bookmark)
        var rows: [[TileItem]] = []
        var current: [TileItem] = []
        var used = 0
        for item in items {
            if used + item.columnSpan > 3 {
                rows.append(current)
                current = []
                used = 0
            }
            current.append(item)
            used += item.columnSpan
            if used == 3 {
                rows.append(current)
                current = []
                used = 0
            }
        }
        if !current.isEmpty { rows.append(current) }
        return rows
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 10) {
                VStack(spacing: 6) {
                    Image("Logo")
                        .resizable()
                        .scaledToFit()
                        .frame(width: 84, height: 84)
                        .shadow(color: .black.opacity(0.35), radius: 14, y: 8)
                    ParadoXWordmark(theme: store.colorTheme, fontSize: 36)
                        .shadow(color: .black.opacity(0.3), radius: 6, y: 3)
                    Text("\(tab.mode.title)モード")
                        .font(.subheadline)
                        .foregroundStyle(.white.opacity(0.85))
                }
                .padding(.top, 10)

                Grid(horizontalSpacing: 10, verticalSpacing: 10) {
                    ForEach(Array(tileRows.enumerated()), id: \.offset) { _, row in
                        GridRow {
                            ForEach(row) { item in
                                tileView(item)
                                    .gridCellColumns(item.columnSpan)
                            }
                            // 3列に満たない行も列幅を揃えます。
                            ForEach(0..<(3 - row.reduce(0) { $0 + $1.columnSpan }),
                                    id: \.self) { _ in
                                Color.clear
                                    .aspectRatio(150.0 / 110.0,
                                                 contentMode: .fit)
                            }
                        }
                    }
                }
                .padding(.horizontal)
            }
            .padding(.bottom, 24)
        }
        // 端から端まで大きく横スワイプしたらモードを切り替えます
        // （左スワイプで次のモード、右スワイプで前のモード。
        // シークレット・通常・一時 の端で止まり、循環はしません）。
        // タイルのタップや縦スクロールと喧嘩しないよう、
        // 画面幅の半分以上の横移動でだけ判定します。
        .simultaneousGesture(
            DragGesture(minimumDistance: 80)
                .onEnded { value in
                    let width = UIScreen.main.bounds.width
                    let dx = value.translation.width
                    let dy = value.translation.height
                    guard abs(dx) > width * 0.5,
                          abs(dx) > abs(dy) * 2.5 else { return }
                    let modes = BrowserMode.allCases
                    guard let index = modes.firstIndex(
                        of: store.activeMode) else { return }
                    let next = dx < 0 ? index + 1 : index - 1
                    guard modes.indices.contains(next) else { return }
                    withAnimation(.easeInOut(duration: 0.1)) {
                        store.switchMode(modes[next])
                    }
                })
        .confirmationDialog("タイルを削除しますか？",
                            isPresented: Binding(
                                get: { deletingBookmark != nil },
                                set: { if !$0 { deletingBookmark = nil } }),
                            titleVisibility: .visible) {
            Button("削除", role: .destructive) {
                if let deletingBookmark { store.deleteBookmark(deletingBookmark) }
                deletingBookmark = nil
            }
            Button("やめる", role: .cancel) { deletingBookmark = nil }
        }
                .confirmationDialog("追加", isPresented: $showingAddChoice,
                            titleVisibility: .hidden) {
            Button("ブックマーク") { showingAddBookmark = true }
            Button("ウィジェット") { showingWidgetPicker = true }
            Button("やめる", role: .cancel) {}
        }
        .sheet(isPresented: $showingWidgetPicker) {
            ZStack {
                AuroraBackground(theme: store.colorTheme,
                                 dimmed: store.activeMode == .secret)
                WidgetPickerPanel { showingWidgetPicker = false }
            }
        }
        .confirmationDialog("ウィジェット", isPresented: Binding(
            get: { editingWidget != nil },
            set: { if !$0 { editingWidget = nil } }),
            titleVisibility: .hidden) {
            ForEach(["1x1", "2x1", "1x2", "2x2"], id: \.self) { size in
                Button("大きさ \(size)") {
                    if let editingWidget {
                        store.resizeHomeWidget(editingWidget, size: size)
                    }
                    editingWidget = nil
                }
            }
            Button("削除", role: .destructive) {
                if let editingWidget { store.deleteHomeWidget(editingWidget) }
                editingWidget = nil
            }
            Button("やめる", role: .cancel) { editingWidget = nil }
        }
        .alert("ブックマークを追加", isPresented: $showingAddBookmark) {
            TextField("名前", text: $newBookmarkTitle)
            TextField("URL", text: $newBookmarkURL)
                .keyboardType(.URL)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
            Button("追加") {
                if let url = AddressInput.resolve(newBookmarkURL) {
                    store.addBookmark(title: newBookmarkTitle, urlString: url.absoluteString)
                }
                newBookmarkTitle = ""
                newBookmarkURL = ""
            }
            Button("やめる", role: .cancel) {
                newBookmarkTitle = ""
                newBookmarkURL = ""
            }
        }
    }

    @ViewBuilder
    private func tileView(_ item: TileItem) -> some View {
        switch item {
        case .add:
            addTile
        case .widget(let widget):
            HomeWidgetTile(widget: widget, tab: tab)
                .onLongPressGesture { editingWidget = widget }
        case .bookmark(let bookmark):
            BookmarkTile(bookmark: bookmark,
                         allowFaviconFetch: tab.mode.keepsPersistentTraces) {
                store.open(urlString: bookmark.urlString, in: tab)
            }
            .onLongPressGesture { deletingBookmark = bookmark }
        }
    }

    private var addTile: some View {
        Button {
            showingAddChoice = true
        } label: {
            ZStack {
                // プラス記号だけでなくタイル全体が当たり判定になるよう、
                // 透明な面をタイル全面に敷きます。
                RoundedRectangle(cornerRadius: 6)
                    .fill(Color.white.opacity(0.08))
                RoundedRectangle(cornerRadius: 6)
                    .strokeBorder(style: StrokeStyle(lineWidth: 1.5, dash: [6, 4]))
                    .foregroundStyle(.white.opacity(0.7))
                Image(systemName: "plus")
                    .font(.title2)
                    .foregroundStyle(.white.opacity(0.9))
            }
            .aspectRatio(150.0 / 110.0, contentMode: .fit)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("ブックマークを追加")
    }
}

private struct BookmarkTile: View {
    let bookmark: Bookmark
    let allowFaviconFetch: Bool
    let action: () -> Void
    @State private var favicon: UIImage?

    var body: some View {
        Button(action: action) {
            ZStack(alignment: .bottomLeading) {
                RoundedRectangle(cornerRadius: 6)
                    .fill(.ultraThinMaterial)
                RoundedRectangle(cornerRadius: 6)
                    .fill(TileTint.color(forHost: bookmark.host).opacity(0.45))

                VStack(alignment: .leading, spacing: 6) {
                    if let favicon {
                        Image(uiImage: favicon)
                            .resizable()
                            .frame(width: 28, height: 28)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                    } else {
                        Text(String(bookmark.title.prefix(1)))
                            .font(.title3.bold())
                            .foregroundStyle(.white)
                            .frame(width: 28, height: 28)
                            .background(.white.opacity(0.25),
                                        in: RoundedRectangle(cornerRadius: 6))
                    }
                    Spacer()
                    Text(bookmark.title)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.white)
                        .lineLimit(1)
                    Text(bookmark.host)
                        .font(.caption2)
                        .foregroundStyle(.white.opacity(0.75))
                        .lineLimit(1)
                }
                .padding(10)
            }
            .aspectRatio(150.0 / 110.0, contentMode: .fit)
            // マテリアルは外観で明暗が変わるため、暗いオーロラ地に
            // 合わせてダーク固定にし、白文字が読めるようにします。
            .environment(\.colorScheme, .dark)
        }
        .buttonStyle(.plain)
        .task(id: bookmark.host) {
            favicon = await FaviconLoader.shared.image(
                forHost: bookmark.host, allowFetch: allowFaviconFetch)
        }
    }
}


/// ホームのウィジェットタイルです。内蔵9種を表示します。
private struct HomeWidgetTile: View {
    @EnvironmentObject private var store: BrowserStore
    let widget: HomeWidget
    let tab: BrowserTab
    @State private var now = Date()
    @State private var searchText = ""
    private let timer = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(WidgetCatalog.label(type: widget.type))
                .font(.caption.bold()).foregroundStyle(.white.opacity(0.85))
            content
            Spacer(minLength: 0)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .aspectRatio(widget.size == "2x2" ? 1.0 : 150.0 / 110.0, contentMode: .fit)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 6))
        .environment(\.colorScheme, .dark)
        .onReceive(timer) { now = $0 }
    }

    @ViewBuilder
    private var content: some View {
        switch widget.type {
        case "clock":
            Text(now.formatted(date: .omitted, time: .shortened))
                .font(.title2.bold()).foregroundStyle(.white)
            Text(now.formatted(date: .abbreviated, time: .omitted))
                .font(.caption).foregroundStyle(.white.opacity(0.8))
        case "calendar":
            Text(now.formatted(.dateTime.year().month().day().weekday()))
                .font(.subheadline.bold()).foregroundStyle(.white)
        case "memo":
            Text(widget.config["text"] ?? "メモ")
                .font(.caption).foregroundStyle(.white).lineLimit(3)
        case "todo":
            Text("今日の予定").font(.subheadline).foregroundStyle(.white)
        case "stopwatch":
            Text("00:00").font(.title3.bold()).foregroundStyle(.white)
        case "timer":
            Text("5:00").font(.title3.bold()).foregroundStyle(.white)
        case "calculator":
            Text("＋−").font(.title3.bold()).foregroundStyle(.white)
        case "links":
            Button("Wikipedia") {
                store.open(urlString: "https://ja.wikipedia.org/", in: tab)
            }
            .font(.caption).foregroundStyle(.white)
            Button("YouTube") {
                store.open(urlString: "https://www.youtube.com/", in: tab)
            }
            .font(.caption).foregroundStyle(.white)
        case "search":
            HStack(spacing: 4) {
                TextField("検索", text: $searchText)
                    .font(.caption)
                    .foregroundStyle(.black)
                    .environment(\.colorScheme, .light)
                    .padding(.horizontal, 8).frame(height: 30)
                    .background(Color.white.opacity(0.92), in: Capsule())
                    .onSubmit {
                        store.open(urlString: AddressInput.resolve(searchText)?.absoluteString ?? "", in: tab)
                    }
            }
        default:
            Text("未対応のウィジェット\n\(widget.type)")
                .font(.caption).foregroundStyle(.white.opacity(0.85))
        }
    }
}
