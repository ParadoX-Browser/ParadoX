import SwiftUI

/// 世界線ツリーの表示です。
///
/// PC 版ミニツリー／Android 版と同じ固定スロット思想で、
/// 左＝前（親とその兄弟）、中央＝今とその兄弟（＝同じ親から分かれた分岐）、
/// 右＝次（今の子）を固定高さのセルに並べます。ノードの位置が動く
/// アニメーションは付けません。列の意味・現在地・分岐の関係が
/// 一目で分かるよう、見出し・流れの矢印・現在地の強調を付けています。
struct TreeView: View {
    @EnvironmentObject private var store: BrowserStore
    @Environment(\.dismiss) private var dismiss

    private let rowHeight: CGFloat = 46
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

        return VStack(alignment: .leading, spacing: 10) {
            pathBreadcrumb(tree: tree, current: current)

            Text("戻って別のページへ進んでも、元の分岐は消えずに残ります。ノードを押すとそのページへ移動します。")
                .font(.footnote)
                .foregroundStyle(.secondary)

            HStack(alignment: .top, spacing: 4) {
                columnSection(
                    header: "前", subheader: "戻る先",
                    nodes: windowed(leftColumn, focusing: parent?.id),
                    highlightedID: parent?.id, currentID: current.id,
                    emptyText: "最初のページです", tab: tab)
                flowArrow
                columnSection(
                    header: "今", subheader: "分岐の一覧",
                    nodes: windowed(centerColumn, focusing: current.id),
                    highlightedID: current.id, currentID: current.id,
                    emptyText: "—", tab: tab)
                flowArrow
                columnSection(
                    header: "次", subheader: "進む先",
                    nodes: Array(rightColumn.prefix(visibleRows)),
                    highlightedID: nil, currentID: current.id,
                    emptyText: "まだ分岐がありません", tab: tab)
            }

            Text("中央の列は、同じ「前」のページから分かれた分岐です。濃い色が現在地です。")
                .font(.caption)
                .foregroundStyle(.secondary)

            Spacer()
        }
        .padding()
    }

    /// ルートから現在地までの経路です。今どの流れの上にいるかを示します。
    private func pathBreadcrumb(tree: WorldlineTree, current: WorldlineNode) -> some View {
        var path: [WorldlineNode] = []
        var cursor: WorldlineNode? = current
        while let node = cursor {
            path.append(node)
            cursor = tree.parent(of: node.id)
        }
        path.reverse()
        let shown = path.count > 4 ? Array(path.suffix(4)) : path
        return HStack(spacing: 4) {
            Image(systemName: "point.3.connected.trianglepath.dotted")
                .font(.caption)
                .foregroundStyle(.secondary)
            if path.count > 4 {
                Text("… ›")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            ForEach(Array(shown.enumerated()), id: \.element.id) { index, node in
                Text(node.host)
                    .font(.caption.weight(node.id == current.id ? .bold : .regular))
                    .foregroundStyle(node.id == current.id ? .primary : .secondary)
                    .lineLimit(1)
                if index < shown.count - 1 {
                    Text("›")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 0)
        }
    }

    private var flowArrow: some View {
        Image(systemName: "chevron.right")
            .font(.caption.bold())
            .foregroundStyle(.secondary)
            .frame(width: 14)
            .padding(.top, 52)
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

    private func columnSection(header: String, subheader: String,
                               nodes: [WorldlineNode], highlightedID: UUID?,
                               currentID: UUID, emptyText: String,
                               tab: BrowserTab) -> some View {
        VStack(spacing: 6) {
            VStack(spacing: 0) {
                Text(header)
                    .font(.subheadline.bold())
                Text(subheader)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            .frame(height: 34)

            if nodes.isEmpty {
                Text(emptyText)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .frame(height: rowHeight)
                    .background(Color.secondary.opacity(0.08),
                                in: RoundedRectangle(cornerRadius: 6))
            } else {
                ForEach(nodes) { node in
                    nodeCard(node: node, isHighlighted: node.id == highlightedID,
                             isCurrent: node.id == currentID, tab: tab)
                }
                // 固定スロット: 行数が少なくても位置がずれないよう空きを埋めます。
                ForEach(0..<max(0, visibleRows - nodes.count), id: \.self) { _ in
                    Color.clear.frame(height: rowHeight)
                }
            }
        }
        .frame(maxWidth: .infinity)
    }

    private func nodeCard(node: WorldlineNode, isHighlighted: Bool,
                          isCurrent: Bool, tab: BrowserTab) -> some View {
        Button {
            store.jump(toNode: node.id)
            dismiss()
        } label: {
            HStack(spacing: 6) {
                NodeFavicon(host: node.host,
                            allowFetch: tab.mode.keepsPersistentTraces)
                VStack(alignment: .leading, spacing: 1) {
                    Text(node.displayTitle)
                        .font(.caption.weight(isCurrent ? .bold : .regular))
                        .lineLimit(1)
                    Text(node.host)
                        .font(.caption2)
                        .opacity(0.75)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
                if node.isPinned {
                    Image(systemName: "pin.fill")
                        .font(.caption2)
                }
                if isCurrent {
                    Text("現在地")
                        .font(.caption2.bold())
                        .padding(.horizontal, 5)
                        .padding(.vertical, 2)
                        .background(.white.opacity(0.28), in: Capsule())
                }
            }
            .foregroundStyle(isCurrent ? Color.white : Color.primary)
            .padding(.horizontal, 7)
            .frame(maxWidth: .infinity, alignment: .leading)
            .frame(height: rowHeight)
            .background(
                isCurrent
                    ? store.colorTheme.accent
                    : (isHighlighted
                       ? store.colorTheme.accent.opacity(0.22)
                       : Color.secondary.opacity(0.12)),
                in: RoundedRectangle(cornerRadius: 6))
            .overlay(
                RoundedRectangle(cornerRadius: 6)
                    .stroke(isHighlighted && !isCurrent
                            ? store.colorTheme.accent : .clear,
                            lineWidth: 1.5))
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

    private func togglePin(node: WorldlineNode, tab: BrowserTab) {
        guard let index = store.tabs.firstIndex(where: { $0.id == tab.id }) else { return }
        store.tabs[index].tree.setPinned(!node.isPinned, nodeID: node.id)
        store.save()
    }
}

/// ツリーノード用の小さな favicon です。取れない場合は地球アイコンです。
private struct NodeFavicon: View {
    let host: String
    let allowFetch: Bool
    @State private var favicon: UIImage?

    var body: some View {
        Group {
            if let favicon {
                Image(uiImage: favicon)
                    .resizable()
                    .frame(width: 20, height: 20)
                    .clipShape(RoundedRectangle(cornerRadius: 4))
            } else {
                Image(systemName: "globe")
                    .font(.caption)
                    .frame(width: 20, height: 20)
            }
        }
        .task(id: host) {
            favicon = await FaviconLoader.shared.image(
                forHost: host, allowFetch: allowFetch)
        }
    }
}
