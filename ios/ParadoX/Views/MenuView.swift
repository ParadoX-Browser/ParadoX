import SwiftUI
import UIKit

/// ≡ メニューです。並びは Android 版の考え方に寄せ、
/// 未実装の項目は「準備中」と明示して無効化します。
struct MenuView: View {
    @EnvironmentObject private var store: BrowserStore
    @Environment(\.dismiss) private var dismiss
    @State private var showingSections = false
    @State private var showingHistory = false
    @State private var showingTerms = false
    @State private var showingHelp = false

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
                    LabeledContent("バージョン", value: versionLabel)
                }

                Section {
                    Button {
                        showingHelp = true
                    } label: {
                        Label("ヘルプ・問い合わせ", systemImage: "questionmark.circle")
                    }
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
            .sheet(isPresented: $showingHelp) {
                HelpContactView()
            }
        }
    }

    private var versionLabel: String {
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
        if let build, !build.isEmpty {
            return "\(BrowserStore.displayVersion) (\(build))"
        }
        return BrowserStore.displayVersion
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

/// ヘルプ・問い合わせです。PC 版と同じくメニューの一番下に置き、
/// 既定メーラーで paradoxbrowser@gmail.com 宛ての下書きを開きます。
/// メーラーを開けない場合は、宛先をコピーできる形で表示します。
struct HelpContactView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var mailOpenFailed = false
    @State private var copied = false

    private static let contactAddress = "paradoxbrowser@gmail.com"

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text("不具合のご報告やご意見は、メールでお寄せください。件名と本文のひな形を用意しますので、内容をご記入のうえ送信してください。")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    Button {
                        openMailer()
                    } label: {
                        Label("メールで問い合わせる", systemImage: "envelope")
                    }
                }

                Section("宛先") {
                    LabeledContent("メールアドレス", value: Self.contactAddress)
                    Button {
                        UIPasteboard.general.string = Self.contactAddress
                        copied = true
                    } label: {
                        Label(copied ? "コピーしました" : "アドレスをコピー",
                              systemImage: copied ? "checkmark" : "doc.on.doc")
                    }
                    if mailOpenFailed {
                        Text("メールアプリを開けませんでした。お手数ですが、上記のアドレス宛てに直接お送りください。")
                            .font(.footnote)
                            .foregroundStyle(.orange)
                    }
                }

                Section {
                    LabeledContent("バージョン", value: versionLabel)
                }
            }
            .navigationTitle("ヘルプ・問い合わせ")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("閉じる") { dismiss() }
                }
            }
        }
    }

    private var versionLabel: String {
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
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
            DispatchQueue.main.async {
                mailOpenFailed = !success
            }
        }
    }

    /// 本文のひな形です。個人情報は含めず、端末の種類と
    /// iOS バージョンだけを自動で記入します。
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
