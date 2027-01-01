import SwiftUI

/// ≡ メニューです。並びは Android 版の考え方に寄せ、
/// 未実装の項目は「準備中」と明示して無効化します。
struct MenuView: View {
    @EnvironmentObject private var store: BrowserStore
    @Environment(\.dismiss) private var dismiss
    @State private var showingSections = false
    @State private var showingHistory = false
    @State private var showingTerms = false

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Button {
                        store.toggleBookmarkForActiveTab()
                        dismiss()
                    } label: {
                        Label(bookmarkMenuTitle, systemImage: "bookmark")
                    }
                    .disabled(store.activeTab?.currentURLString == nil)

                    Button {
                        showingSections = true
                    } label: {
                        Label("セクション", systemImage: "square.grid.2x2")
                    }

                    Button {
                        showingHistory = true
                    } label: {
                        Label("履歴", systemImage: "clock.arrow.circlepath")
                    }
                }

                Section("テーマ") {
                    Picker("カラーテーマ", selection: $store.colorTheme) {
                        ForEach(ColorTheme.allCases) { theme in
                            Text(theme.title).tag(theme)
                        }
                    }
                    Picker("表示", selection: $store.appearance) {
                        ForEach(AppearanceChoice.allCases) { choice in
                            Text(choice.title).tag(choice)
                        }
                    }
                }
                .onChange(of: store.colorTheme) { _, _ in store.save() }
                .onChange(of: store.appearance) { _, _ in store.save() }

                Section {
                    Label("同期（準備中）", systemImage: "arrow.triangle.2.circlepath")
                        .foregroundStyle(.secondary)
                    Label("パスワード（準備中）", systemImage: "key")
                        .foregroundStyle(.secondary)
                    Label("書庫（準備中）", systemImage: "books.vertical")
                        .foregroundStyle(.secondary)
                    Label("ダウンロード（準備中）", systemImage: "arrow.down.circle")
                        .foregroundStyle(.secondary)
                }

                Section {
                    Button {
                        store.tutorialRequested = true
                        dismiss()
                    } label: {
                        Label("チュートリアル", systemImage: "graduationcap")
                    }
                    Button {
                        showingTerms = true
                    } label: {
                        Label("利用規約・プライバシーポリシー", systemImage: "doc.text")
                    }
                    LabeledContent("バージョン", value: BrowserStore.displayVersion)
                }
            }
            .navigationTitle("メニュー")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("閉じる") { dismiss() }
                }
            }
            .sheet(isPresented: $showingSections) {
                SectionsView()
            }
            .sheet(isPresented: $showingHistory) {
                HistoryView()
            }
            .sheet(isPresented: $showingTerms) {
                TermsView()
            }
        }
    }

    private var bookmarkMenuTitle: String {
        guard let urlString = store.activeTab?.currentURLString else {
            return "ブックマーク"
        }
        return store.isBookmarked(urlString: urlString)
            ? "ブックマークを解除"
            : "ブックマークに追加"
    }
}

struct HistoryView: View {
    @EnvironmentObject private var store: BrowserStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Group {
                if store.history.isEmpty {
                    ContentUnavailableView(
                        "履歴はまだありません",
                        systemImage: "clock.arrow.circlepath",
                        description: Text("通常モードで開いたページがここに残ります。"))
                } else {
                    List(store.history) { entry in
                        Button {
                            if let tab = store.activeTab {
                                store.open(urlString: entry.urlString, in: tab)
                            }
                            dismiss()
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(entry.title.isEmpty ? entry.urlString : entry.title)
                                    .lineLimit(1)
                                Text(entry.urlString)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                        }
                    }
                }
            }
            .navigationTitle("履歴")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("履歴を消去", role: .destructive) {
                        store.clearHistory()
                    }
                    .disabled(store.history.isEmpty)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("閉じる") { dismiss() }
                }
            }
        }
    }
}

struct TermsView: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                Text(Terms.body)
                    .font(.footnote)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding()
            }
            .navigationTitle(Terms.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("閉じる") { dismiss() }
                }
            }
        }
    }
}
