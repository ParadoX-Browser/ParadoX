import SwiftUI
import UIKit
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
    @EnvironmentObject private var store: BrowserStore
    @ObservedObject var extensions: ExtensionStore
    var onClose: () -> Void
    @State private var hubEntries: [HubEntry] = []
    @State private var query = ""
    @State private var selected: HubEntry?
    @State private var message: String?
    @State private var busy = false
    @State private var pageRequest: ExtensionPageRequest?
    @State private var pendingInstall: PreparedExtensionInstall?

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
        .sheet(item: $pageRequest) { request in
            ExtensionPageView(
                store: store, extensionID: request.extensionID,
                fileURL: request.fileURL,
                readAccessURL: request.readAccessURL,
                openMode: request.openMode, openTabID: request.openTabID,
                onClose: { pageRequest = nil })
        }
        .alert(
            pendingInstall.map {
                extensions.isInstalled(id: $0.entry.id)
                    ? "拡張機能を更新" : "拡張機能を追加"
            } ?? "拡張機能を追加",
            isPresented: Binding(
                get: { pendingInstall != nil },
                set: { if !$0 { pendingInstall = nil } }),
            presenting: pendingInstall
        ) { prepared in
            Button(extensions.isInstalled(id: prepared.entry.id)
                   ? "更新" : "追加") { confirmInstall(prepared) }
            Button("やめる", role: .cancel) {}
        } message: { prepared in
            Text(confirmationText(prepared))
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
                    HStack(spacing: 10) {
                        installedLogo(ext)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(ext.name).font(.subheadline.bold()).lineLimit(1)
                            Text(ext.version).font(.caption)
                                .foregroundStyle(palette.muted)
                            if let update = hubEntries.first(
                                where: { $0.id == ext.id })
                                .flatMap({ extensions.availableUpdate(
                                    entry: $0) }) {
                                Text("更新あり: v\(update)")
                                    .font(.caption.bold())
                                    .foregroundStyle(palette.accent2)
                            }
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
                        if let entry = hubEntries.first(
                            where: { $0.id == ext.id }),
                           let update = extensions.availableUpdate(
                               entry: entry) {
                            Button(busy ? "更新中です"
                                   : "更新する（v\(ext.version)"
                                       + " → v\(update)）") {
                                Task { await install(entry) }
                            }
                            .font(.caption.bold())
                            .foregroundStyle(palette.accent2)
                            .disabled(busy)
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
        // インストール済みは「Hubから追加」に出しません。
        // 更新は「インストール済み」側の更新ボタンから行います。
        hubEntries.filter {
            !extensions.isInstalled(id: $0.id) && $0.matches(query: query)
        }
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
            if filteredHub.isEmpty {
                Text(busy ? "読み込み中です。"
                     : hubEntries.isEmpty
                         ? "Hubに拡張機能がありません。"
                         : "追加できる拡張機能はありません。")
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
            } else if let current = extensions.extension(id: entry.id),
                      let update = extensions.availableUpdate(entry: entry) {
                if !entry.auditVerified {
                    Text("未監査の拡張機能です。内容を確認のうえ更新してください。")
                        .font(.caption).foregroundStyle(.orange)
                }
                Text("インストール済み: v\(current.version)")
                    .font(.caption).foregroundStyle(palette.muted)
                Button(busy ? "更新中です"
                       : "更新する（v\(current.version) → v\(update)）") {
                    Task { await install(entry) }
                }
                .buttonStyle(.borderedProminent)
                .disabled(busy)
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

    /// zip 取得と検証まで済ませ、権限確認ダイアログを出します。
    /// 実際のインストールは確認後に行います（Android 版と同じ流れ）。
    private func install(_ entry: HubEntry) async {
        busy = true
        defer { busy = false }
        do {
            pendingInstall = try await extensions.prepareInstall(
                entry: entry)
        } catch {
            message = "追加できませんでした: \(error.localizedDescription)"
        }
    }

    private func confirmInstall(_ prepared: PreparedExtensionInstall) {
        pendingInstall = nil
        do {
            let wasInstalled = extensions.isInstalled(
                id: prepared.entry.id)
            _ = try extensions.install(prepared: prepared)
            message = wasInstalled
                ? "「\(prepared.entry.name)」を"
                    + "v\(prepared.manifest.version)に更新しました。"
                : "「\(prepared.entry.name)」を追加しました。"
        } catch {
            message = "追加できませんでした: \(error.localizedDescription)"
        }
    }

    /// 追加前確認の本文です（権限・対象サイト・未対応機能）。
    private func confirmationText(
        _ prepared: PreparedExtensionInstall) -> String {
        let summary = prepared.summary
        var lines: [String] = []
        if !prepared.manifest.description.isEmpty {
            lines.append(prepared.manifest.description)
            lines.append("")
        }
        if !prepared.entry.auditVerified {
            lines.append("⚠ 運営の監査を受けていません。ウイルス等が"
                + "含まれる可能性があります。")
            lines.append("")
        }
        lines.append("作者: \(prepared.entry.author)")
        if let current = extensions.extension(id: prepared.entry.id) {
            lines.append("バージョン: v\(current.version) → "
                + "v\(prepared.manifest.version)（更新）")
            lines.append("設定と有効・無効の状態は引き継がれます。")
        } else {
            lines.append("バージョン: \(prepared.manifest.version)")
        }
        if !prepared.hashVerified {
            lines.append("⚠ ハッシュ照合ができませんでした。")
        }
        lines.append("")
        lines.append("権限:")
        if summary.permissions.isEmpty {
            lines.append("・なし")
        } else {
            lines.append(contentsOf: summary.permissions.map { "・\($0)" })
        }
        lines.append("")
        lines.append("対象サイト:")
        if summary.sites.isEmpty {
            lines.append("・なし")
        } else {
            lines.append(contentsOf: summary.sites.map { "・\($0)" })
        }
        if !summary.warnings.isEmpty {
            lines.append("")
            lines.append("この端末では未対応の機能:")
            lines.append(contentsOf: summary.warnings.map { "・\($0)" })
            lines.append("未対応の機能に頼る部分は動きません。")
        }
        lines.append("")
        lines.append("全モードで使えます。タブ・ツリーは開いた"
            + "モードの範囲だけが見えます。")
        return lines.joined(separator: "\n")
    }

    /// インストール済み一覧のロゴです。拡張フォルダ内の画像を
    /// 優先し、無ければ Hub の写真、それも無ければ頭文字です。
    /// 旧版で入れた拡張は icon 未記録のため Hub 写真で補います。
    @ViewBuilder
    private func installedLogo(_ ext: InstalledExtension) -> some View {
        Group {
            if !ext.icon.isEmpty,
               let url = extensions.fileURL(
                   id: ext.id, relativePath: ext.icon),
               let image = UIImage(contentsOfFile: url.path) {
                Image(uiImage: image).resizable().scaledToFill()
            } else if let url = hubEntries.first(
                where: { $0.id == ext.id })?.iconURL {
                AsyncImage(url: url) { image in
                    image.resizable().scaledToFill()
                } placeholder: {
                    logoPlaceholder(ext)
                }
            } else {
                logoPlaceholder(ext)
            }
        }
        .frame(width: 40, height: 40)
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }

    private func logoPlaceholder(_ ext: InstalledExtension) -> some View {
        ZStack {
            palette.accent2
            Text(ext.name.isEmpty ? "?" : String(ext.name.prefix(1)))
                .font(.headline.bold()).foregroundStyle(.white)
        }
    }

    private func openPage(id: String, popup: Bool) {
        do {
            let page = popup ? try extensions.popupPage(id: id)
                             : try extensions.optionsPage(id: id)
            pageRequest = ExtensionPageRequest(
                extensionID: id, fileURL: page.fileURL,
                readAccessURL: page.readAccessURL,
                openMode: store.activeMode, openTabID: store.activeTabID)
        } catch {
            message = "ページを開けませんでした。"
        }
    }
}

/// popup／options ページを開くための一式です。開いた時点の
/// モードとタブを保持し、橋の判定範囲に使います。
struct ExtensionPageRequest: Identifiable {
    let id = UUID()
    var extensionID: String
    var fileURL: URL
    var readAccessURL: URL
    var openMode: BrowserMode
    var openTabID: UUID?
}

/// 拡張機能の popup／options ページ表示です。window.paradox と
/// chrome.storage.local の橋をページ読み込み前に注入します。
struct ExtensionPageView: UIViewRepresentable {
    let store: BrowserStore
    let extensionID: String
    let fileURL: URL
    let readAccessURL: URL
    let openMode: BrowserMode
    let openTabID: UUID?
    var onClose: () -> Void

    final class Coordinator {
        var handler: ExtensionBridgeHandler?
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        let handler = ExtensionBridgeHandler(
            store: store, extensionID: extensionID,
            openMode: openMode, openTabID: openTabID)
        handler.onClose = onClose
        context.coordinator.handler = handler
        let controller = configuration.userContentController
        controller.addScriptMessageHandler(
            handler, contentWorld: .page, name: "paradoxExtBridge")
        controller.addUserScript(WKUserScript(
            source: ExtensionBridgeScript.source,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true, in: .page))
        let webView = WKWebView(
            frame: .zero, configuration: configuration)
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
    /// シートを開いた時点（タグ事前入力後）のメモです。
    /// ユーザーが入力を始めたらタグで上書きしません。
    @State private var initialMemo: String?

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
                // 保存直後のスナップショットではなく最新の項目を
                // 読みます（タグ追記済みのメモを消さないため）。
                let latest = store.archive.first { $0.id == item.id }
                urlString = latest?.urlString ?? item.urlString
                memo = latest?.memo ?? item.memo
                initialMemo = memo
            }
            .task {
                // PC版と同じく、シートを開いた時点でタグを取得して
                // メモ欄へ事前入力します。取得中にユーザーが入力を
                // 始めたら上書きしません（保存時のフックで足ります）。
                let tags = await store.fetchLibraryTags(
                    urlString: item.urlString)
                guard !tags.isEmpty, memo == initialMemo else { return }
                memo = BrowserStore.memoAppendingLibraryTags(
                    memo, tags: tags)
                initialMemo = memo
            }
        }
        .presentationDetents([.medium])
    }
}
