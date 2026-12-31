import SwiftUI

/// 世界線ツリーの簡易表示です。
///
/// PC 版ミニツリー／Android 版魚眼と同じ固定スロット思想で、
/// 左＝前（親）とその兄弟、中央＝今とその兄弟、右＝次（子）を
/// 固定高さのセルに並べます。ノードの位置が動くアニメーションは付けません。
struct TreeView: View {
    @EnvironmentObject private var store: BrowserStore
    @Environment(\.dismiss) private var dismiss

    private let rowHeight: CGFloat = 56
    private let visibleRows = 4

    var body: some View {
        NavigationStack {
            Group {
                if let tab = store.activeTab, let current = tab.tree.currentNode {
                    columns(tab: tab, current: current)
                } else {
                    ContentUnavailableView(
                        "まだページを開いていません",
                        systemImage: "point.3.connected.trianglepath.dotted",
                        description: Text("ページを開くと、ここに世界線が記録されます。"))
                }
            }
            .navigationTitle("ツリー")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("閉じる") { dismiss() }
                }
            }
        }
    }

    private func columns(tab: BrowserTab, current: WorldlineNode) -> some View {
        let tree = tab.tree
        let parent = tree.parent(of: current.id)
        let leftColumn = parent.map { tree.siblings(of: $0.id) } ?? []
        let centerColumn = tree.siblings(of: current.id)
        let rightColumn = tree.children(of: current.id)

        return VStack(spacing: 8) {
            HStack {
                columnHeader("前")
                columnHeader("今")
                columnHeader("次")
            }
            HStack(alignment: .top, spacing: 8) {
                column(nodes: windowed(leftColumn, focusing: parent?.id),
                       highlightedID: parent?.id, tab: tab)
                column(nodes: windowed(centerColumn, focusing: current.id),
                       highlightedID: current.id, tab: tab)
                column(nodes: Array(rightColumn.prefix(visibleRows)),
                       highlightedID: nil, tab: tab)
            }
            Spacer()
            Text("戻って別のページへ進んでも、元の分岐はここに残ります。")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
        .padding()
    }

    private func columnHeader(_ title: String) -> some View {
        Text(title)
            .font(.caption.bold())
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity)
    }

    /// 注目ノードが 2 行目に来るよう、固定行数の窓で切り取ります。
    private func windowed(_ nodes: [WorldlineNode], focusing id: UUID?) -> [WorldlineNode] {
        guard nodes.count > visibleRows else { return nodes }
        guard let id, let index = nodes.firstIndex(where: { $0.id == id }) else {
            return Array(nodes.prefix(visibleRows))
        }
        let start = min(max(index - 1, 0), nodes.count - visibleRows)
        return Array(nodes[start..<(start + visibleRows)])
    }

    private func column(nodes: [WorldlineNode], highlightedID: UUID?,
                        tab: BrowserTab) -> some View {
        VStack(spacing: 8) {
            ForEach(nodes) { node in
                Button {
                    store.jump(toNode: node.id)
                    dismiss()
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(node.displayTitle)
                            .font(.caption.weight(node.id == highlightedID ? .bold : .regular))
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                        Text(node.host)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 8)
                    .frame(height: rowHeight)
                    .background(
                        node.id == highlightedID
                            ? store.colorTheme.accent.opacity(0.25)
                            : Color.secondary.opacity(0.12),
                        in: RoundedRectangle(cornerRadius: 6))
                }
                .buttonStyle(.plain)
                .contextMenu {
                    Button {
                        togglePin(node: node, tab: tab)
                    } label: {
                        Label(node.isPinned ? "固定を外す" : "固定する",
                              systemImage: node.isPinned ? "pin.slash" : "pin")
                    }
                }
            }
            if nodes.isEmpty {
                Text("—")
                    .foregroundStyle(.secondary)
                    .frame(height: rowHeight)
            }
        }
        .frame(maxWidth: .infinity)
    }

    private func togglePin(node: WorldlineNode, tab: BrowserTab) {
        guard let index = store.tabs.firstIndex(where: { $0.id == tab.id }) else { return }
        store.tabs[index].tree.setPinned(!node.isPinned, nodeID: node.id)
        store.save()
    }
}
