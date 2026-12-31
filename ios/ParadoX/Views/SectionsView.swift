import SwiftUI

/// セクションの一覧と追加・削除です。
/// Cookie 共有枠の編集（ドラッグで枠を移す操作）は今後追加します。
/// モデル側は `cookieGroupID` の共有で対応済みです。
struct SectionsView: View {
    @EnvironmentObject private var store: BrowserStore
    @Environment(\.dismiss) private var dismiss
    @State private var mode: BrowserMode = .normal
    @State private var newSectionName = ""

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Picker("モード", selection: $mode) {
                        ForEach(BrowserMode.allCases) { mode in
                            Text(mode.title).tag(mode)
                        }
                    }
                    .pickerStyle(.segmented)
                }

                Section("セクション") {
                    ForEach(store.sections(in: mode)) { section in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(section.name)
                                Text(section.isMain ? "メイン（固定）" : "Cookie 独立")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            if store.activeSection(for: mode).id == section.id {
                                Image(systemName: "checkmark")
                                    .foregroundStyle(store.colorTheme.accent)
                            }
                        }
                        .contentShape(Rectangle())
                        .onTapGesture {
                            store.selectSection(section)
                            dismiss()
                        }
                        .swipeActions(edge: .trailing) {
                            if !section.isMain {
                                Button(role: .destructive) {
                                    store.deleteSection(section)
                                } label: {
                                    Label("削除", systemImage: "trash")
                                }
                            }
                        }
                    }
                }

                Section("新しいセクション") {
                    HStack {
                        TextField("名前（空欄で自動命名）", text: $newSectionName)
                        Button("追加") {
                            let section = store.addSection(name: newSectionName, mode: mode)
                            newSectionName = ""
                            store.selectSection(section)
                            dismiss()
                        }
                    }
                }

                Section {
                    Text("セクションごとに Cookie とログイン状態が分かれます。削除すると中のタブと保存領域も一緒に消えます。")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            .navigationTitle("セクション")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("閉じる") { dismiss() }
                }
            }
            .onAppear { mode = store.activeMode }
        }
    }
}
