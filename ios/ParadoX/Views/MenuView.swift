import SwiftUI
import UIKit

/// ≡ メニューです。Android 版と同じく右からスライドインする
/// 3列タイルで、項目の並びも Android 版に合わせます。
/// iOS 標準シートは使いません（表示側の SlideInPanel が担います）。
struct MenuView: View {
    @EnvironmentObject private var store: BrowserStore
    var onSelect: (MenuDestination) -> Void
    var onClose: () -> Void

    var body: some View {
        VStack(spacing: 10) {
            SlideInPanelTileGrid {
                tile(mark: "Aあ", title: "翻訳") { onSelect(.translate) }
                tile(systemImage: "magnifyingglass", title: "ズーム") {
                    onSelect(.zoom)
                }
                tile(systemImage: "doc.text.magnifyingglass",
                     title: "ページ内検索") { onSelect(.findInPage) }
                tile(systemImage: "gearshape", title: "設定") {
                    onSelect(.settings)
                }
                tile(systemImage: "circle.lefthalf.filled", title: "テーマ") {
                    onSelect(.theme)
                }
                tile(systemImage: "clock.arrow.circlepath", title: "履歴") {
                    onSelect(.history)
                }
                tile(systemImage: "star", title: "ブックマーク") {
                    store.toggleBookmarkForActiveTab()
                    onClose()
                }
                tile(systemImage: "books.vertical", title: "書庫へ") {
                    onSelect(.archiveCurrent)
                }
                tile(systemImage: "square.grid.2x2", title: "セクション") {
                    onSelect(.sections)
                }
                tile(systemImage: "arrow.triangle.2.circlepath",
                     title: "同期設定") { onSelect(.sync) }
                tile(systemImage: "arrow.down.circle", title: "ダウンロード") {
                    onSelect(.downloads)
                }
                tile(systemImage: "key", title: "パスワード") {
                    onSelect(.vault)
                }
                tile(systemImage: "magnifyingglass", title: "書庫・タブ検索") {
                    onSelect(.librarySearch)
                }
                tile(systemImage: "puzzlepiece.extension", title: "拡張機能") {
                    onSelect(.extensions)
                }
                tile(mark: "？", title: "チュートリアル") {
                    onSelect(.tutorial)
                }
            }
            Spacer(minLength: 0)
            Button {
                onSelect(.help)
            } label: {
                Label("ヘルプ・問い合わせ", systemImage: "questionmark.circle")
                    .font(.subheadline)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.vertical, 10)
                    .foregroundStyle(.white)
            }
            .buttonStyle(.plain)
            HStack(spacing: 6) {
                ParadoXWordmark(theme: store.colorTheme, fontSize: 13)
                Text(versionLabel).font(.caption2)
                    .foregroundStyle(.white.opacity(0.65))
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(12)
    }

    private func tile(systemImage: String, title: String,
                      action: @escaping () -> Void) -> some View {
        SlideInPanelTile(systemImage: systemImage, title: title,
                         theme: store.colorTheme, action: action)
    }

    private func tile(mark: String, title: String,
                      action: @escaping () -> Void) -> some View {
        SlideInPanelTile(mark: mark, title: title,
                         theme: store.colorTheme, action: action)
    }

    private var versionLabel: String {
        let build = Bundle.main.object(
            forInfoDictionaryKey: "CFBundleVersion") as? String
        if let build, !build.isEmpty {
            return "\(BrowserStore.displayVersion) (\(build))"
        }
        return BrowserStore.displayVersion
    }
}

enum MenuDestination {
    case translate, zoom, findInPage, settings, theme, history
    case archiveCurrent, sections, sync, downloads, vault
    case librarySearch, extensions, tutorial, help
}

/// 履歴パネルです。
struct HistoryPanel: View {
    @EnvironmentObject private var store: BrowserStore
    var onClose: () -> Void

    var body: some View {
        VStack(spacing: 12) {
            HStack {
                Text("履歴").font(.headline).foregroundStyle(.white)
                Spacer()
                Button("削除") { store.clearHistory() }
                    .font(.subheadline.bold()).foregroundStyle(.white)
                    .disabled(store.history.isEmpty)
                Button("閉じる") { onClose() }.foregroundStyle(.white)
            }
            if store.history.isEmpty {
                Text("履歴はまだありません。").foregroundStyle(.white.opacity(0.8))
                Spacer()
            } else {
                ScrollView {
                    VStack(spacing: 8) {
                        ForEach(store.history) { entry in
                            Button {
                                if let tab = store.activeTab {
                                    store.open(urlString: entry.urlString,
                                               in: tab)
                                }
                                onClose()
                            } label: {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(entry.title.isEmpty
                                         ? entry.urlString : entry.title)
                                        .font(.subheadline.bold()).lineLimit(1)
                                    Text(entry.urlString).font(.caption)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(10)
                                .background(Color.white.opacity(0.88),
                                            in: RoundedRectangle(cornerRadius: 8))
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .foregroundStyle(.primary)
                        }
                    }
                }
            }
        }
        .padding(16)
    }
}

/// 書庫・タブ検索パネルです。
struct LibrarySearchPanel: View {
    @EnvironmentObject private var store: BrowserStore
    var onClose: () -> Void
    @State private var query = ""

    var body: some View {
        VStack(spacing: 12) {
            PanelHeader(title: "書庫・タブ検索", onClose: onClose)
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("検索", text: $query).autocorrectionDisabled()
            }
            .padding(.horizontal, 12).frame(height: 38)
            .background(Color.white.opacity(0.92), in: Capsule())
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    sectionTitle("タブ")
                    ForEach(matchingTabs) { tab in
                        row(title: tab.title,
                            subtitle: tab.currentURLString ?? "ホーム") {
                            store.selectTab(tab)
                            onClose()
                        }
                    }
                    sectionTitle("書庫")
                    ForEach(matchingArchive) { item in
                        row(title: item.title, subtitle: item.host) {
                            if let tab = store.activeTab {
                                store.open(urlString: item.urlString, in: tab)
                            }
                            onClose()
                        }
                    }
                    sectionTitle("ブックマーク")
                    ForEach(matchingBookmarks) { bookmark in
                        row(title: bookmark.title, subtitle: bookmark.host) {
                            if let tab = store.activeTab {
                                store.open(urlString: bookmark.urlString,
                                           in: tab)
                            }
                            onClose()
                        }
                    }
                }
            }
        }
        .padding(16)
    }

    private func sectionTitle(_ title: String) -> some View {
        Text(title).font(.subheadline.bold()).foregroundStyle(.white)
    }

    private func row(title: String, subtitle: String,
                     action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.subheadline.bold()).lineLimit(1)
                Text(subtitle).font(.caption)
                    .foregroundStyle(.secondary).lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(10)
            .background(Color.white.opacity(0.88),
                        in: RoundedRectangle(cornerRadius: 8))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(.primary)
    }

    private var normalizedQuery: String {
        query.trimmingCharacters(in: .whitespaces).lowercased()
    }

    private func matches(_ fields: [String]) -> Bool {
        normalizedQuery.isEmpty
            || fields.contains { $0.lowercased().contains(normalizedQuery) }
    }

    private var matchingTabs: [BrowserTab] {
        store.tabs.filter { matches([$0.title, $0.currentURLString ?? ""]) }
    }

    private var matchingArchive: [ArchivedPage] {
        store.archive.filter { matches([$0.title, $0.urlString, $0.memo]) }
    }

    private var matchingBookmarks: [Bookmark] {
        store.bookmarks.filter { matches([$0.title, $0.urlString]) }
    }
}

/// 設定・テーマパネルです。
struct SettingsPanel: View {
    @EnvironmentObject private var store: BrowserStore
    var onClose: () -> Void
    @State private var updateMessage: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            PanelHeader(title: "設定", onClose: onClose)
            Text("カラーテーマ").font(.subheadline.bold())
                .foregroundStyle(.white)
            ForEach(ColorTheme.allCases) { theme in
                choiceRow(theme.title, selected: store.colorTheme == theme) {
                    store.colorTheme = theme
                    store.save()
                }
            }
            Text("表示").font(.subheadline.bold()).foregroundStyle(.white)
            ForEach(AppearanceChoice.allCases) { choice in
                choiceRow(choice.title, selected: store.appearance == choice) {
                    store.appearance = choice
                    store.save()
                }
            }
            Text("アップデート").font(.subheadline.bold())
                .foregroundStyle(.white)
            Toggle("アップデートを自動で確認", isOn: Binding(
                get: { store.updateChecker.autoCheckEnabled },
                set: { store.updateChecker.autoCheckEnabled = $0 }))
                .foregroundStyle(.white)
            Button("アップデートを確認") {
                Task {
                    if let message = await store.updateChecker
                        .check(manual: true) {
                        updateMessage = message
                    }
                }
            }
            .foregroundStyle(.white)
            .font(.subheadline.bold())
            if let updateMessage {
                Text(updateMessage).font(.caption)
                    .foregroundStyle(.white.opacity(0.85))
            }
            Spacer()
            HStack(spacing: 6) {
                ParadoXWordmark(theme: store.colorTheme, fontSize: 14)
                Text(BrowserStore.displayVersion).font(.caption)
                    .foregroundStyle(.white.opacity(0.7))
            }
        }
        .padding(16)
    }

    private func choiceRow(_ title: String, selected: Bool,
                           action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Text(title)
                Spacer()
                if selected { Image(systemName: "checkmark") }
            }
            .padding(12)
            .background(Color.white.opacity(0.88),
                        in: RoundedRectangle(cornerRadius: 8))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(.primary)
    }
}

/// 利用規約パネルです。
struct TermsPanel: View {
    var onClose: () -> Void
    var body: some View {
        VStack(spacing: 12) {
            PanelHeader(title: Terms.title, onClose: onClose)
            ScrollView {
                Text(Terms.body)
                    .font(.footnote)
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(16)
    }
}

/// ヘルプ・問い合わせパネルです。既定メーラーで下書きを開きます。
struct HelpContactPanel: View {
    @EnvironmentObject private var store: BrowserStore
    var onClose: () -> Void
    @State private var mailOpenFailed = false
    @State private var copied = false
    private static let contactAddress = "paradoxbrowser@gmail.com"

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            PanelHeader(title: "ヘルプ・問い合わせ", onClose: onClose)
            Text("不具合のご報告やご意見は、メールでお寄せください。件名と本文のひな形を用意しますので、内容をご記入のうえ送信してください。")
                .font(.footnote).foregroundStyle(.white.opacity(0.85))
            Button {
                openMailer()
            } label: {
                Label("メールで問い合わせる", systemImage: "envelope")
                    .font(.subheadline.bold())
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 12)
                    .background(Color.white.opacity(0.25),
                                in: RoundedRectangle(cornerRadius: 8))
                    .foregroundStyle(.white)
            }
            .buttonStyle(.plain)
            Text(Self.contactAddress).font(.subheadline)
                .foregroundStyle(.white)
            Button {
                UIPasteboard.general.string = Self.contactAddress
                copied = true
            } label: {
                Label(copied ? "コピーしました" : "アドレスをコピー",
                      systemImage: copied ? "checkmark" : "doc.on.doc")
                    .foregroundStyle(.white)
            }
            .buttonStyle(.plain)
            if mailOpenFailed {
                Text("メールアプリを開けませんでした。お手数ですが、上記のアドレス宛てに直接お送りください。")
                    .font(.footnote).foregroundStyle(.orange)
            }
            Spacer()
            HStack(spacing: 6) {
                ParadoXWordmark(theme: store.colorTheme, fontSize: 14)
                Text(versionLabel).font(.caption)
                    .foregroundStyle(.white.opacity(0.7))
            }
        }
        .padding(16)
    }

    private var versionLabel: String {
        let build = Bundle.main.object(
            forInfoDictionaryKey: "CFBundleVersion") as? String
        if let build, !build.isEmpty {
            return "\(BrowserStore.displayVersion) (\(build))"
        }
        return BrowserStore.displayVersion
    }

    private func openMailer() {
        var components = URLComponents()
        components.scheme = "mailto"
        components.path = Self.contactAddress
        components.queryItems = [
            URLQueryItem(name: "subject",
                         value: "ParadoX iOS版への問い合わせ（\(versionLabel)）"),
            URLQueryItem(name: "body", value: bodyTemplate),
        ]
        guard let url = components.url else {
            mailOpenFailed = true
            return
        }
        UIApplication.shared.open(url, options: [:]) { success in
            DispatchQueue.main.async { mailOpenFailed = !success }
        }
    }

    private var bodyTemplate: String {
        let device = UIDevice.current
        return """
        【不具合の内容・ご意見】


        【再現手順】


        【端末・iOSバージョン】
        \(device.model) / \(device.systemName) \(device.systemVersion)

        【ParadoXバージョン】
        \(versionLabel)
        """
    }
}
