import SwiftUI

/// カード型タブ一覧です。モード切替とタブ検索をここに置きます。
struct TabsView: View {
    @EnvironmentObject private var store: BrowserStore
    @Environment(\.dismiss) private var dismiss
    @State private var mode: BrowserMode = .normal
    @State private var searchText = ""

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
                    LazyVGrid(columns: columns, spacing: 12) {
                        ForEach(filteredTabs) { tab in
                            tabCard(tab)
                        }
                        newTabCard
                    }
                    .padding(.horizontal)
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
            .onAppear { mode = store.activeMode }
        }
    }

    private var filteredTabs: [BrowserTab] {
        let base = store.tabs(in: mode)
        let query = searchText.trimmingCharacters(in: .whitespaces).lowercased()
        guard !query.isEmpty else { return base }
        return base.filter { tab in
            tab.title.lowercased().contains(query)
                || (tab.currentURLString ?? "").lowercased().contains(query)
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
                    store.closeTab(tab)
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(.secondary)
                }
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

    private var newTabCard: some View {
        Button {
            store.newTab(mode: mode)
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
