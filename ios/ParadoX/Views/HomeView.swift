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
            showingAddBookmark = true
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
