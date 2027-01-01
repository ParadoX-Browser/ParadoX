import SwiftUI

/// カード型タブ一覧です。現在のモード内の全セクションを縦断して、
/// セクションごとにグループ化して表示します。最初は今開いている
/// セクションだけを展開し、他は畳みます。見出しタップで開閉できます。
struct TabsView: View {
    @EnvironmentObject private var store: BrowserStore
    @Environment(\.dismiss) private var dismiss
    @State private var mode: BrowserMode = .normal
    @State private var searchText = ""
    @State private var expandedSectionIDs: Set<UUID> = []

    private let columns = [GridItem(.adaptive(minimum: 150), spacing: 12)]

    var body: some View {
        NavigationStack {
            VStack(spacing: 12) {
                Picker("モード", selection: $mode) {
                    ForEach(BrowserMode.allCases) { mode in
                        Text(mode.title).tag(mode)
                    }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal)

                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        ForEach(visibleSections) { section in
                            sectionGroup(section)
                        }
                    }
                    .padding(.horizontal)
                    .padding(.bottom, 16)
                }
            }
            .navigationTitle("タブ")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $searchText, prompt: "タブを検索")
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("閉じる") { dismiss() }
                }
            }
            .onAppear {
                mode = store.activeMode
                // 最初は今開いているセクションだけを全部表示します。
                expandedSectionIDs = [store.activeSection(for: mode).id]
            }
            .onChange(of: mode) { _, newMode in
                expandedSectionIDs = [store.activeSection(for: newMode).id]
            }
        }
    }


    private var isSearching: Bool {
        !searchText.trimmingCharacters(in: .whitespaces).isEmpty
    }

    /// 表示するセクションです。検索中は該当タブのあるセクションだけを
    /// 全部展開して見せ、通常時は全セクションを見出し付きで並べます。
    private var visibleSections: [BrowserSection] {
        let sections = store.sections(in: mode)
            .sorted { ($0.isMain ? 0 : 1) < ($1.isMain ? 0 : 1) }
        guard isSearching else { return sections }
        return sections.filter { !tabs(in: $0).isEmpty }
    }

    private func tabs(in section: BrowserSection) -> [BrowserTab] {
        let base = store.tabs(in: mode, sectionID: section.id)
        let query = searchText.trimmingCharacters(in: .whitespaces).lowercased()
        guard !query.isEmpty else { return base }
        return base.filter { tab in
            tab.title.lowercased().contains(query)
                || (tab.currentURLString ?? "").lowercased().contains(query)
        }
    }

    private func isExpanded(_ section: BrowserSection) -> Bool {
        // 検索中は折りたたみで該当タブが隠れないよう全部展開します。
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
                    Image(systemName: "square.grid.2x2")
                        .font(.caption)
                    Text(section.name)
                        .font(.subheadline.bold())
                        .lineLimit(1)
                    if isActiveSection {
                        Text("今開いている")
                            .font(.caption2.bold())
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(store.colorTheme.accent.opacity(0.25),
                                        in: Capsule())
                    }
                    Spacer()
                    Text("\(sectionTabs.count) タブ")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(
                "\(section.name)セクションを\(expanded ? "隠す" : "表示する")")

            if expanded {
                LazyVGrid(columns: columns, spacing: 12) {
                    // タブ削除・追加は 0.1 秒かけて急な消え方を和らげます。
                    ForEach(sectionTabs) { tab in
                        tabCard(tab)
                    }
                    if !isSearching {
                        newTabCard(section: section)
                    }
                }
                .animation(.easeInOut(duration: 0.1),
                           value: sectionTabs.map(\.id))
            }
        }
    }

    private func tabCard(_ tab: BrowserTab) -> some View {
        let isActive = tab.id == store.activeTabID
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Image(systemName: tab.mode.symbolName)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Text(store.section(id: tab.sectionID)?.name ?? "")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                Spacer()
                Button {
                    withAnimation(.easeInOut(duration: 0.1)) {
                        store.closeTab(tab)
                    }
                } label: {
                    // 見た目は小さいまま、44pt の当たり判定を確保します。
                    Image(systemName: "xmark.circle.fill")
                        .font(.body)
                        .foregroundStyle(.secondary)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .padding(.vertical, -12)
                .padding(.trailing, -12)
                .buttonStyle(.plain)
                .accessibilityLabel("タブを閉じる")
            }
            Text(tab.title)
                .font(.subheadline.weight(isActive ? .bold : .regular))
                .lineLimit(2)
            Text(tab.currentURLString ?? "ホーム")
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)
            if tab.mode == .temporary, let expiresAt = tab.expiresAt {
                Text("期限: \(expiresAt.formatted(date: .abbreviated, time: .shortened))")
                    .font(.caption2)
                    .foregroundStyle(.orange)
            }
            Spacer(minLength: 0)
        }
        .padding(10)
        .frame(height: 110)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            isActive ? store.colorTheme.accent.opacity(0.22) : Color.secondary.opacity(0.12),
            in: RoundedRectangle(cornerRadius: 6))
        .overlay(
            RoundedRectangle(cornerRadius: 6)
                .stroke(isActive ? store.colorTheme.accent : .clear, lineWidth: 2))
        .onTapGesture {
            store.selectTab(tab)
            dismiss()
        }
    }

    private func newTabCard(section: BrowserSection) -> some View {
        Button {
            store.newTab(mode: mode, sectionID: section.id)
            dismiss()
        } label: {
            VStack(spacing: 8) {
                Image(systemName: "plus")
                    .font(.title2)
                Text("新しいタブ")
                    .font(.caption)
            }
            .frame(height: 110)
            .frame(maxWidth: .infinity)
            .background(Color.secondary.opacity(0.08),
                        in: RoundedRectangle(cornerRadius: 6))
        }
        .buttonStyle(.plain)
    }
}
