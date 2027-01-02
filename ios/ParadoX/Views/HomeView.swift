import SwiftUI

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

    private let columns = [GridItem(.adaptive(minimum: 140), spacing: 10)]

    var body: some View {
        ScrollView {
            VStack(spacing: 10) {
                VStack(spacing: 6) {
                    Image("Logo")
                        .resizable()
                        .scaledToFit()
                        .frame(width: 84, height: 84)
                        .shadow(color: .black.opacity(0.35), radius: 14, y: 8)
                    Text("ParadoX")
                        .font(.system(size: 36, weight: .semibold))
                        .foregroundStyle(.white)
                        .shadow(color: .black.opacity(0.3), radius: 6, y: 3)
                    Text("\(tab.mode.title)モード")
                        .font(.subheadline)
                        .foregroundStyle(.white.opacity(0.85))
                }
                .padding(.top, 10)

                LazyVGrid(columns: columns, spacing: 10) {
                    addTile
                    ForEach(store.homeWidgets) { widget in
                        HomeWidgetTile(widget: widget, tab: tab)
                            .onLongPressGesture { editingWidget = widget }
                    }
                    ForEach(store.bookmarks) { bookmark in
                        BookmarkTile(bookmark: bookmark,
                                     allowFaviconFetch: tab.mode.keepsPersistentTraces) {
                            store.open(urlString: bookmark.urlString, in: tab)
                        }
                        .onLongPressGesture {
                            deletingBookmark = bookmark
                        }
                    }
                }
                .padding(.horizontal)
            }
            .padding(.bottom, 24)
        }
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
