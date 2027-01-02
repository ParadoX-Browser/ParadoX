import SwiftUI
import WebKit

/// 右スライドインパネル共通の見出しです。
struct PanelHeader: View {
    @Environment(\.panelPalette) private var palette
    let title: String
    var onClose: () -> Void
    var body: some View {
        HStack {
            Text(title).font(.headline).foregroundStyle(palette.text)
            Spacer()
            Button("閉じる") { onClose() }.foregroundStyle(palette.text)
        }
    }
}

/// 書庫パネルです。メモ付き保存・検索・開く・削除ができます。
struct ArchivePanel: View {
    @Environment(\.panelPalette) private var palette
    @EnvironmentObject private var store: BrowserStore
    var onClose: () -> Void
    @State private var query = ""
    @State private var memoDraft: [UUID: String] = [:]

    private var filtered: [ArchivedPage] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard !q.isEmpty else { return store.archive }
        return store.archive.filter {
            $0.title.lowercased().contains(q) || $0.urlString.lowercased().contains(q)
                || $0.memo.lowercased().contains(q)
        }
    }

    var body: some View {
        VStack(spacing: 12) {
            PanelHeader(title: "書庫", onClose: onClose)
            searchField
            if filtered.isEmpty {
                Text("書庫は空です。").foregroundStyle(palette.muted)
                Spacer()
            } else {
                ScrollView {
                    VStack(spacing: 8) {
                        ForEach(filtered) { item in
                            VStack(alignment: .leading, spacing: 4) {
                                Button {
                                    if let tab = store.activeTab {
                                        store.open(urlString: item.urlString, in: tab)
                                    }
                                    onClose()
                                } label: {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(item.title).font(.subheadline.bold())
                                            .lineLimit(1)
                                        Text(item.host).font(.caption)
                                            .foregroundStyle(palette.muted).lineLimit(1)
                                    }
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                HStack(spacing: 6) {
                                    TextField("メモ", text: memoBinding(item))
                                        .font(.caption)
                                        .textFieldStyle(.roundedBorder)
                                    Button {
                                        store.deleteArchive(item)
                                    } label: {
                                        Image(systemName: "trash")
                                            .frame(width: 36, height: 36)
                                    }
                                    .buttonStyle(.plain)
                                    .foregroundStyle(.red)
                                    .accessibilityLabel("書庫から削除")
                                }
                            }
                            .padding(10)
                            .background(palette.tileBackground,
                                        in: RoundedRectangle(cornerRadius: 8))
                        }
                    }
                }
            }
        }
        .padding(16)
    }

    private var searchField: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass").foregroundStyle(palette.muted)
            TextField("書庫を検索", text: $query).autocorrectionDisabled()
                .foregroundStyle(palette.text)
        }
        .padding(.horizontal, 12).frame(height: 38)
        .background(palette.tileBackground, in: Capsule())
    }

    private func memoBinding(_ item: ArchivedPage) -> Binding<String> {
        Binding(
            get: { memoDraft[item.id] ?? item.memo },
            set: { value in
                memoDraft[item.id] = value
                store.updateArchiveMemo(item, memo: value)
            })
    }
}

/// ダウンロード一覧パネルです。
struct DownloadsPanel: View {
    @Environment(\.panelPalette) private var palette
    @ObservedObject var downloads: DownloadManager
    var onClose: () -> Void
    @State private var shareURL: URL?

    var body: some View {
        VStack(spacing: 12) {
            PanelHeader(title: "ダウンロード", onClose: onClose)
            if downloads.items.isEmpty {
                Text("ダウンロードはありません。").foregroundStyle(palette.muted)
                Spacer()
            } else {
                ScrollView {
                    VStack(spacing: 8) {
                        ForEach(downloads.items) { item in
                            HStack(spacing: 10) {
                                Image(systemName: iconName(item))
                                    .foregroundStyle(palette.muted)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.name).font(.subheadline.bold())
                                        .lineLimit(1)
                                    Text(statusText(item)).font(.caption)
                                        .foregroundStyle(palette.muted).lineLimit(1)
                                }
                                Spacer()
                                if item.status == .done,
                                   let url = downloads.shareURL(id: item.id) {
                                    Button {
                                        shareURL = url
                                    } label: {
                                        Image(systemName: "square.and.arrow.up")
                                            .frame(width: 36, height: 36)
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel("共有")
                                }
                                Button {
                                    downloads.remove(id: item.id, deleteFile: false)
                                } label: {
                                    Image(systemName: "xmark")
                                        .frame(width: 36, height: 36)
                                }
                                .buttonStyle(.plain)
                                .foregroundStyle(palette.muted)
                                .accessibilityLabel("一覧から消す")
                            }
                            .padding(10)
                            .background(palette.tileBackground,
                                        in: RoundedRectangle(cornerRadius: 8))
                        }
                    }
                }
                Button("完了分を消す") { downloads.clearFinished() }
                    .foregroundStyle(palette.text)
            }
        }
        .padding(16)
        .sheet(item: $shareURL) { url in
            ShareSheet(items: [url])
        }
    }

    private func iconName(_ item: DownloadItem) -> String {
        switch item.status {
        case .done: return "doc.fill"
        case .downloading: return "arrow.down.circle"
        case .failed: return "exclamationmark.triangle"
        case .cancelled: return "xmark.circle"
        case .unknown: return "doc"
        }
    }

    private func statusText(_ item: DownloadItem) -> String {
        switch item.status {
        case .done: return "完了"
        case .downloading: return "ダウンロード中"
        case .failed: return item.error.isEmpty ? "失敗" : item.error
        case .cancelled: return "キャンセル"
        case .unknown(let value): return value
        }
    }
}

extension URL: @retroactive Identifiable {
    public var id: String { absoluteString }
}

struct ShareSheet: UIViewControllerRepresentable {
    let items: [Any]
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController,
                                context: Context) {}
}

/// Hub のカード（写真・名前・概要）です。
struct HubEntryCard: View {
    @Environment(\.panelPalette) private var palette
    let entry: HubEntry
    var body: some View {
        HStack(spacing: 10) {
            Group {
                if let url = entry.iconURL {
                    AsyncImage(url: url) { image in
                        image.resizable().scaledToFill()
                    } placeholder: {
                        placeholder
                    }
                } else {
                    placeholder
                }
            }
            .frame(width: 48, height: 48)
            .clipShape(RoundedRectangle(cornerRadius: 8))
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.name).font(.headline).foregroundStyle(palette.text).lineLimit(1)
                Text(entry.summaryText).font(.caption)
                    .foregroundStyle(palette.muted).lineLimit(2)
                Text("\(entry.auditLabel)・対応OS: \(entry.platformsText)")
                    .font(.caption2).foregroundStyle(palette.muted).lineLimit(1)
            }
            Spacer()
        }
        .padding(10)
        .background(palette.tileBackground, in: RoundedRectangle(cornerRadius: 8))
        .contentShape(Rectangle())
    }

    private var placeholder: some View {
        ZStack {
            palette.accent2
            Text(entry.placeholderInitial).font(.title3.bold())
                .foregroundStyle(.white)
        }
    }
}

/// 拡張機能パネルです。インストール済みと Hub 一覧（カード＋詳細＋検索）。
struct ExtensionsPanel: View {
    @Environment(\.panelPalette) private var palette
    @ObservedObject var extensions: ExtensionStore
    var onClose: () -> Void
    @State private var hubEntries: [HubEntry] = []
    @State private var query = ""
    @State private var selected: HubEntry?
    @State private var message: String?
    @State private var busy = false
    @State private var pageURL: URL?
    @State private var pageReadAccess: URL?

    var body: some View {
        VStack(spacing: 12) {
            PanelHeader(title: "拡張機能", onClose: onClose)
            if let message {
                Text(message).font(.caption).foregroundStyle(palette.text)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    installedSection
                    hubSection
                }
            }
        }
        .padding(16)
        .task { await loadHub() }
        .sheet(item: $pageURL) { url in
            ExtensionPageView(fileURL: url, readAccessURL: pageReadAccess ?? url)
        }
    }

    private var installedSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("インストール済み").font(.subheadline.bold())
                .foregroundStyle(palette.text)
            if extensions.installed.isEmpty {
                Text("インストール済みの拡張機能はありません。")
                    .font(.caption).foregroundStyle(palette.muted)
            }
            ForEach(extensions.installed) { ext in
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(ext.name).font(.subheadline.bold()).lineLimit(1)
                            Text(ext.version).font(.caption)
                                .foregroundStyle(palette.muted)
                        }
                        Spacer()
                        Toggle("", isOn: Binding(
                            get: { ext.enabled },
                            set: { value in
                                try? extensions.setEnabled(id: ext.id, enabled: value)
                            }))
                            .labelsHidden()
                    }
                    HStack(spacing: 8) {
                        if !ext.popup.isEmpty {
                            Button("開く") { openPage(id: ext.id, popup: true) }
                                .foregroundStyle(palette.accent2)
                        }
                        if !ext.options.isEmpty {
                            Button("設定") { openPage(id: ext.id, popup: false) }
                                .foregroundStyle(palette.accent2)
                        }
                        Spacer()
                        Button("削除", role: .destructive) {
                            try? extensions.uninstall(id: ext.id)
                        }
                    }
                    .font(.caption)
                }
                .padding(10)
                .background(palette.tileBackground,
                            in: RoundedRectangle(cornerRadius: 8))
            }
        }
    }

    private var filteredHub: [HubEntry] {
        hubEntries.filter { $0.matches(query: query) }
    }

    private var hubSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Hubから追加").font(.subheadline.bold()).foregroundStyle(palette.text)
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass").foregroundStyle(palette.muted)
                TextField("拡張機能を検索", text: $query,
                          prompt: Text("拡張機能を検索")
                            .foregroundStyle(palette.muted)).autocorrectionDisabled()
                    .foregroundStyle(palette.text)
            }
            .padding(.horizontal, 12).frame(height: 38)
            .background(palette.tileBackground, in: Capsule())
            if hubEntries.isEmpty {
                Text(busy ? "読み込み中です。" : "Hubに拡張機能がありません。")
                    .font(.caption).foregroundStyle(palette.muted)
            }
            ForEach(filteredHub) { entry in
                VStack(alignment: .leading, spacing: 6) {
                    HubEntryCard(entry: entry)
                        .onTapGesture {
                            selected = selected?.id == entry.id ? nil : entry
                        }
                    if selected?.id == entry.id {
                        detail(entry)
                    }
                }
            }
        }
    }

    private func detail(_ entry: HubEntry) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if !entry.description.isEmpty {
                Text(entry.description).font(.caption)
            }
            Text("作者: \(entry.author)　バージョン: \(entry.version)")
                .font(.caption2).foregroundStyle(palette.muted)
            Text("対応OS: \(entry.platformsText)　\(entry.auditLabel)")
                .font(.caption2).foregroundStyle(palette.muted)
            if let reason = ExtensionStore.blockReason(entry: entry) {
                Text(reason).font(.caption).foregroundStyle(.orange)
            } else if extensions.isInstalled(id: entry.id) {
                Text("インストール済みです。").font(.caption)
                    .foregroundStyle(palette.muted)
            } else {
                if !entry.auditVerified {
                    Text("未監査の拡張機能です。内容を確認のうえ追加してください。")
                        .font(.caption).foregroundStyle(.orange)
                }
                Button(busy ? "追加中です" : "追加する") {
                    Task { await install(entry) }
                }
                .buttonStyle(.borderedProminent)
                .disabled(busy)
            }
            Text("background・通信遮断系は未対応です。")
                .font(.caption2).foregroundStyle(palette.muted)
        }
        .padding(10)
        .background(palette.tileBackground,
                    in: RoundedRectangle(cornerRadius: 8))
    }

    private func loadHub() async {
        busy = true
        defer { busy = false }
        do {
            let entries = try await HubClient().fetchEntries(category: .extension)
            hubEntries = HubClient.sortedExtensions(entries)
        } catch {
            message = "Hubを取得できませんでした。"
        }
    }

    private func install(_ entry: HubEntry) async {
        busy = true
        defer { busy = false }
        do {
            let prepared = try await extensions.prepareInstall(entry: entry)
            let summary = ExtensionStore.permissionSummary(
                manifest: prepared.manifest)
            _ = summary
            _ = try extensions.install(prepared: prepared)
            message = "「\(entry.name)」を追加しました。"
        } catch {
            message = "追加できませんでした: \(error.localizedDescription)"
        }
    }

    private func openPage(id: String, popup: Bool) {
        do {
            let page = popup ? try extensions.popupPage(id: id)
                             : try extensions.optionsPage(id: id)
            pageReadAccess = page.readAccessURL
            pageURL = page.fileURL
        } catch {
            message = "ページを開けませんでした。"
        }
    }
}

/// 拡張機能の popup／options ページ表示です。
struct ExtensionPageView: UIViewRepresentable {
    let fileURL: URL
    let readAccessURL: URL
    func makeUIView(context: Context) -> WKWebView {
        let webView = WKWebView()
        webView.loadFileURL(fileURL, allowingReadAccessTo: readAccessURL)
        return webView
    }
    func updateUIView(_ webView: WKWebView, context: Context) {}
}

/// ウィジェット追加パネルです。内蔵9種と Hub（公式／コミュニティ）。
struct WidgetPickerPanel: View {
    @Environment(\.panelPalette) private var palette
    @EnvironmentObject private var store: BrowserStore
    var onClose: () -> Void
    @State private var hubEntries: [HubEntry] = []
    @State private var query = ""
    @State private var message: String?
    @State private var busy = false

    var body: some View {
        VStack(spacing: 12) {
            PanelHeader(title: "ウィジェット", onClose: onClose)
            if let message {
                Text(message).font(.caption).foregroundStyle(palette.text)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    builtinSection
                    hubSection
                }
            }
        }
        .padding(16)
        .task { await loadHub() }
    }

    private var builtinSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("公式").font(.subheadline.bold()).foregroundStyle(palette.text)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 100), spacing: 8)],
                      spacing: 8) {
                ForEach(WidgetCatalog.builtinDefinitions, id: \.type) { definition in
                    Button {
                        store.addHomeWidget(
                            type: definition.type,
                            size: definition.defaultSize)
                        onClose()
                    } label: {
                        VStack(spacing: 4) {
                            Text(definition.symbol).font(.title3)
                            Text(definition.title).font(.caption).lineLimit(1)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 14)
                        .background(palette.tileBackground,
                                    in: RoundedRectangle(cornerRadius: 8))
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(palette.text)
                }
            }
        }
    }

    private var hubSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Hubから追加").font(.subheadline.bold()).foregroundStyle(palette.text)
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass").foregroundStyle(palette.muted)
                TextField("ウィジェットを検索", text: $query,
                          prompt: Text("ウィジェットを検索")
                            .foregroundStyle(palette.muted))
                    .autocorrectionDisabled()
                    .foregroundStyle(palette.text)
            }
            .padding(.horizontal, 12).frame(height: 38)
            .background(palette.tileBackground, in: Capsule())
            ForEach(hubEntries.filter { $0.matches(query: query) }) { entry in
                VStack(alignment: .leading, spacing: 4) {
                    HubEntryCard(entry: entry)
                    HStack {
                        Text(entry.originLabel).font(.caption2)
                            .foregroundStyle(palette.muted)
                        Spacer()
                        if let reason = WidgetCatalog.blockReason(entry: entry) {
                            Text(reason).font(.caption2).foregroundStyle(.orange)
                        } else {
                            Button("追加する") {
                                Task { await addHubWidget(entry) }
                            }
                            .font(.caption.bold())
                            .foregroundStyle(palette.text)
                            .disabled(busy)
                        }
                    }
                }
            }
        }
    }

    private func loadHub() async {
        do {
            let entries = try await HubClient().fetchEntries(category: .widget)
            hubEntries = HubClient.sortedWidgets(entries)
        } catch {
            message = "Hubを取得できませんでした。標準ウィジェットはそのまま追加できます。"
        }
    }

    private func addHubWidget(_ entry: HubEntry) async {
        busy = true
        defer { busy = false }
        do {
            let widget = try await WidgetCatalog.fetchWidget(entry: entry)
            store.addHomeWidget(type: widget.type, size: widget.size)
            onClose()
        } catch {
            message = "追加できませんでした: \(error.localizedDescription)"
        }
    }
}


/// 書庫項目の編集画面です。リンクとメモを変更できます。
struct ArchiveEditView: View {
    @EnvironmentObject private var store: BrowserStore
    @Environment(\.dismiss) private var dismiss
    let item: ArchivedPage
    @State private var urlString = ""
    @State private var memo = ""

    var body: some View {
        NavigationStack {
            Form {
                Section("タイトル") {
                    Text(item.title)
                }
                Section("リンク") {
                    TextField("URL", text: $urlString)
                        .keyboardType(.URL)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                }
                Section("メモ") {
                    TextField("メモ", text: $memo, axis: .vertical)
                        .lineLimit(3...6)
                }
            }
            .navigationTitle("書庫を編集")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("キャンセル") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        let resolved = AddressInput.resolve(urlString)?
                            .absoluteString ?? urlString
                        store.updateArchive(item, urlString: resolved,
                                            memo: memo)
                        dismiss()
                    }
                    .disabled(urlString.trimmingCharacters(
                        in: .whitespaces).isEmpty)
                }
            }
            .onAppear {
                urlString = item.urlString
                memo = item.memo
            }
        }
        .presentationDetents([.medium])
    }
}
