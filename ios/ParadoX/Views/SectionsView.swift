import SwiftUI

/// セクションの一覧です。iOS 標準の表示機能は使わず自前 UI で、
/// 長押しドラッグで並び替え、長押し（動かさず離す）で改名・削除・
/// Cookie 共有枠の変更ができます。
struct SectionsView: View {
    @Environment(\.panelPalette) private var palette
    @EnvironmentObject private var store: BrowserStore
    var onClose: () -> Void = {}
    @State private var mode: BrowserMode = .normal
    @State private var newSectionName = ""
    @State private var draggingID: UUID?
    @State private var dragOffsetY: CGFloat = 0
    @State private var actionSection: BrowserSection?
    @State private var renameText = ""

    var body: some View {
        ZStack {
            VStack(spacing: 12) {
                HStack {
                    Text("セクション").font(.headline).foregroundStyle(palette.text)
                    Spacer()
                    Button("閉じる") { onClose() }.foregroundStyle(palette.text)
                }
                HStack(spacing: 6) {
                    ForEach(BrowserMode.allCases) { candidate in
                        Button { mode = candidate } label: {
                            Text(candidate.title)
                                .font(.subheadline.bold())
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 8)
                                .background(mode == candidate
                                            ? store.colorTheme.accent
                                            : palette.tileBackground,
                                            in: Capsule())
                                .foregroundStyle(mode == candidate
                                                 ? Color.white : palette.text)
                        }
                        .buttonStyle(.plain)
                    }
                }
                ScrollView {
                    VStack(spacing: 8) {
                        ForEach(store.sections(in: mode)) { section in
                            sectionRow(section)
                        }
                    }
                }
                HStack(spacing: 8) {
                    TextField("名前（空欄で自動命名）", text: $newSectionName)
                        .foregroundStyle(palette.text)
                        .padding(.horizontal, 12)
                        .frame(height: 40)
                        .background(palette.tileBackground, in: Capsule())
                    Button("追加") {
                        let section = store.addSection(name: newSectionName, mode: mode)
                        newSectionName = ""
                        store.selectSection(section)
                        onClose()
                    }
                    .font(.subheadline.bold())
                    .foregroundStyle(palette.text)
                    .padding(.horizontal, 14).padding(.vertical, 10)
                    .background(palette.tileBackground, in: Capsule())
                    .buttonStyle(.plain)
                }
            }
            .padding(16)

            if let section = actionSection {
                actionPopup(section)
            }
        }
        .onAppear { mode = store.activeMode }
    }

    private func cookieLabel(_ section: BrowserSection) -> String {
        let sharing = store.sections(in: section.mode)
            .filter { $0.cookieGroupID == section.cookieGroupID && $0.id != section.id }
        if sharing.isEmpty { return "Cookie 独立" }
        return "Cookie 共有: " + sharing.map(\.name).joined(separator: "、")
    }

    private func sectionRow(_ section: BrowserSection) -> some View {
        let isDragging = draggingID == section.id
        return HStack(spacing: 10) {
            Image(systemName: "line.3.horizontal")
                .foregroundStyle(palette.muted)
            VStack(alignment: .leading, spacing: 2) {
                Text(section.name).font(.subheadline.bold())
                Text(section.isMain ? "メイン（固定）" : cookieLabel(section))
                    .font(.caption).foregroundStyle(palette.muted)
            }
            Spacer()
            Text("\(store.tabs(in: section.mode, sectionID: section.id).count) タブ")
                .font(.caption).foregroundStyle(palette.muted)
            if store.activeSection(for: mode).id == section.id {
                Image(systemName: "checkmark")
                    .foregroundStyle(palette.accent2)
            }
        }
        .padding(12)
        .background(palette.tileBackground,
                    in: RoundedRectangle(cornerRadius: 8))
        .scaleEffect(isDragging ? 1.03 : 1)
        .offset(y: isDragging ? dragOffsetY : 0)
        .zIndex(isDragging ? 2 : 0)
        .shadow(color: .black.opacity(isDragging ? 0.3 : 0), radius: 8, y: 3)
        .onTapGesture {
            guard draggingID == nil else { return }
            store.selectSection(section)
            onClose()
        }
        .gesture(longPressDrag(section))
    }

    private func longPressDrag(_ section: BrowserSection) -> some Gesture {
        LongPressGesture(minimumDuration: 0.35)
            .sequenced(before: DragGesture(minimumDistance: 0))
            .onChanged { value in
                if case .second(true, let drag) = value {
                    draggingID = section.id
                    dragOffsetY = drag?.translation.height ?? 0
                }
            }
            .onEnded { value in
                defer { draggingID = nil; dragOffsetY = 0 }
                guard case .second(true, let drag) = value, let drag else { return }
                let dy = drag.translation.height
                if abs(dy) > 36, !section.isMain {
                    let steps = Int((dy / 64).rounded())
                    if let current = store.sections.firstIndex(where: { $0.id == section.id }) {
                        withAnimation(.easeInOut(duration: 0.1)) {
                            store.moveSection(section.id, toIndex: current + steps)
                        }
                    }
                } else if abs(dy) < 12 {
                    renameText = section.name
                    actionSection = section
                }
            }
    }

    private func actionPopup(_ section: BrowserSection) -> some View {
        ZStack {
            Color.black.opacity(0.35).ignoresSafeArea()
                .onTapGesture { actionSection = nil }
            VStack(alignment: .leading, spacing: 8) {
                Text(section.name).font(.headline)
                HStack(spacing: 8) {
                    TextField("名前", text: $renameText)
                        .textFieldStyle(.roundedBorder)
                    Button("改名") {
                        store.renameSection(section, name: renameText)
                        actionSection = nil
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(store.colorTheme.accent)
                }
                Text("Cookie 共有枠").font(.caption).foregroundStyle(palette.muted)
                popupRow("独立させる",
                         checked: cookieLabel(section) == "Cookie 独立") {
                    store.setCookieGroup(section, groupID: UUID())
                    actionSection = nil
                }
                ForEach(store.sections(in: section.mode).filter { $0.id != section.id }) { other in
                    popupRow("「\(other.name)」と共有",
                             checked: other.cookieGroupID == section.cookieGroupID) {
                        store.setCookieGroup(section, groupID: other.cookieGroupID)
                        actionSection = nil
                    }
                }
                if !section.isMain {
                    Divider()
                    Button(role: .destructive) {
                        store.deleteSection(section)
                        actionSection = nil
                    } label: {
                        Label("セクションを削除", systemImage: "trash")
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.vertical, 6)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(16)
            .frame(maxWidth: 340)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
            .shadow(color: .black.opacity(0.3), radius: 16, y: 6)
            .padding(.horizontal, 24)
        }
    }

    private func popupRow(_ title: String, checked: Bool,
                          action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Text(title)
                Spacer()
                if checked { Image(systemName: "checkmark") }
            }
            .padding(.vertical, 6)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(palette.text)
    }
}
