import SwiftUI

/// 世界線ツリーの表示です。PC 版の全体ツリー（「・」で開くパネル）に
/// 合わせています。
///
/// - 深さでインデントした行を上から下へ並べ、親子をエルボー線で結びます。
/// - 現在地までの経路は太い線で示し、現在地の行を強調します。
/// - 各行に favicon・タイトル・ホスト・開いた時刻を出します。
/// - 分岐のない一直線区間は「…n件」に畳み、押すと展開できます。
/// - 枝は ▸／▾ で折りたためます。固定は長押しメニューから行います。
/// - ツリー全体は指で上下左右にドラッグして動かせます（パン）。
///   ノードが勝手にアニメーションで動く表示はしません。
/// - シートの高さは画面の中ほどまでです。
struct TreeView: View {
    @EnvironmentObject private var store: BrowserStore
    @Environment(\.dismiss) private var dismiss

    /// PC 版と同じ行高・インデントです。
    private let rowHeight: CGFloat = 46
    private let indent: CGFloat = 18

    @State private var collapsed: Set<UUID> = []
    @State private var expandedFolds: Set<String> = []

    var body: some View {
        NavigationStack {
            Group {
                if let tab = store.activeTab, let current = tab.tree.currentNode {
                    treeCanvas(tab: tab, current: current)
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
        // 画面の上端までではなく、中ほどまでの高さで出します。
        .presentationDetents([.medium])
        .presentationDragIndicator(.visible)
    }

    // MARK: - 行データ（PC 版 flattenTree + foldStraightRows 相当）

    private struct Row: Identifiable {
        var id: String
        var nodeID: UUID?
        var depth: Int
        var parentRowID: String?
        var hasChildren = false
        var isCollapsed = false
        var hiddenCount = 0
        /// 一直線区間の畳み行（…n件）かどうか。
        var foldKey: String?
        var foldCount = 0
        /// 展開した畳みを戻す行かどうか。
        var isFoldBack = false
        /// 畳み行が含むノード（現在経路の判定用）。
        var containedIDs: [UUID] = []
    }

    private func makeRows(tree: WorldlineTree, current: WorldlineNode) -> [Row] {
        guard let rootID = tree.rootID else { return [] }
        var flat: [Row] = []
        var seen: Set<UUID> = []
        func walk(_ id: UUID, depth: Int) {
            guard let node = tree.node(id), !seen.contains(id) else { return }
            seen.insert(id)
            let kids = tree.children(of: id)
            let isCollapsed = !kids.isEmpty && collapsed.contains(id)
            flat.append(Row(
                id: id.uuidString,
                nodeID: id,
                depth: depth,
                parentRowID: node.parentID?.uuidString,
                hasChildren: !kids.isEmpty,
                isCollapsed: isCollapsed,
                hiddenCount: isCollapsed ? subtreeCount(tree: tree, id: id) - 1 : 0))
            if !isCollapsed {
                for kid in kids { walk(kid.id, depth: depth + 1) }
            }
        }
        walk(rootID, depth: 0)

        // 分岐点・葉・ルート・現在地・固定ノードは常に残し、
        // それ以外の一直線区間（2件以上）を「…n件」に畳みます。
        func isKeep(_ row: Row) -> Bool {
            guard let nodeID = row.nodeID, let node = tree.node(nodeID) else {
                return true
            }
            return nodeID == current.id || nodeID == rootID || node.isPinned
                || row.depth == 0 || tree.children(of: nodeID).count != 1
        }
        var out: [Row] = []
        var i = 0
        while i < flat.count {
            let row = flat[i]
            if isKeep(row) {
                out.append(row)
                i += 1
                continue
            }
            var run = [row]
            while i + run.count < flat.count,
                  !isKeep(flat[i + run.count]),
                  flat[i + run.count].parentRowID == run[run.count - 1].id {
                run.append(flat[i + run.count])
            }
            if run.count < 2 {
                out.append(row)
                i += 1
                continue
            }
            let key = "fold:" + run[0].id
            if expandedFolds.contains(key) {
                out.append(Row(
                    id: key, nodeID: nil, depth: run[0].depth,
                    parentRowID: run[0].parentRowID,
                    foldKey: key, foldCount: run.count, isFoldBack: true,
                    containedIDs: run.compactMap(\.nodeID)))
                out.append(contentsOf: run)
            } else {
                out.append(Row(
                    id: key, nodeID: nil, depth: run[0].depth,
                    parentRowID: run[0].parentRowID,
                    foldKey: key, foldCount: run.count,
                    containedIDs: run.compactMap(\.nodeID)))
                // 畳んだ先の行の線が畳み行につながるようにします。
                let nextIndex = i + run.count
                if nextIndex < flat.count {
                    flat[nextIndex].parentRowID = key
                }
            }
            i += run.count
        }
        return out
    }

    private func subtreeCount(tree: WorldlineTree, id: UUID) -> Int {
        1 + tree.children(of: id).reduce(0) { $0 + subtreeCount(tree: tree, id: $1.id) }
    }

    private func currentPathIDs(tree: WorldlineTree, current: WorldlineNode) -> Set<UUID> {
        var ids: Set<UUID> = []
        var cursor: WorldlineNode? = current
        while let node = cursor {
            ids.insert(node.id)
            cursor = tree.parent(of: node.id)
        }
        return ids
    }

    // MARK: - 描画

    private func treeCanvas(tab: BrowserTab, current: WorldlineNode) -> some View {
        let tree = tab.tree
        let rows = makeRows(tree: tree, current: current)
        let pathIDs = currentPathIDs(tree: tree, current: current)
        let maxDepth = rows.map(\.depth).max() ?? 0
        let contentWidth = max(340, 320 + CGFloat(maxDepth) * indent)
        let contentHeight = CGFloat(rows.count) * rowHeight + 16

        return VStack(spacing: 0) {
            Text("戻って別のページへ進んでも、元の分岐は消えずに残ります。行を押すとそのページへ移動します。指でドラッグするとツリー全体を動かせます。")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal)
                .padding(.vertical, 8)

            // 上下左右どちらへも指でドラッグして動かせるパン表示です。
            ScrollView([.vertical, .horizontal]) {
                ZStack(alignment: .topLeading) {
                    connectorLines(rows: rows, pathIDs: pathIDs)
                    VStack(spacing: 0) {
                        ForEach(rows) { row in
                            rowView(row: row, tab: tab, current: current,
                                    pathIDs: pathIDs)
                                .id(row.id)
                        }
                    }
                    .padding(.vertical, 8)
                }
                .frame(width: contentWidth, height: contentHeight,
                       alignment: .topLeading)
            }
            .scrollIndicators(.visible)
        }
    }

    /// favicon の中心 x 座標です（PC 版 wlIconCenterX 相当）。
    private func iconCenterX(depth: Int) -> CGFloat {
        8 + CGFloat(depth) * indent + 20 + 4 + 9
    }

    /// 親子を結ぶエルボー線です。現在地までの経路は太く描きます。
    private func connectorLines(rows: [Row], pathIDs: Set<UUID>) -> some View {
        let indexByID = Dictionary(uniqueKeysWithValues:
            rows.enumerated().map { ($0.element.id, $0.offset) })
        let accent = store.colorTheme.accent
        return Canvas { context, _ in
            func edge(_ row: Row, current: Bool) {
                guard let parentRowID = row.parentRowID,
                      let parentIndex = indexByID[parentRowID],
                      let rowIndex = indexByID[row.id] else { return }
                let parent = rows[parentIndex]
                let px = iconCenterX(depth: parent.depth)
                let py = CGFloat(parentIndex) * rowHeight + rowHeight / 2 + 8
                let cx = iconCenterX(depth: row.depth)
                let cy = CGFloat(rowIndex) * rowHeight + rowHeight / 2 + 8
                var path = Path()
                path.move(to: CGPoint(x: px, y: py))
                path.addLine(to: CGPoint(x: px, y: cy))
                path.addLine(to: CGPoint(x: cx, y: cy))
                context.stroke(
                    path,
                    with: .color(current ? accent : Color.secondary.opacity(0.45)),
                    lineWidth: current ? 3 : 1.2)
            }
            for row in rows where row.parentRowID != nil {
                edge(row, current: false)
            }
            for row in rows where row.parentRowID != nil {
                let onPath = row.nodeID.map { pathIDs.contains($0) } ?? false
                let parentOnPath = rows.first { $0.id == row.parentRowID }
                    .flatMap(\.nodeID).map { pathIDs.contains($0) } ?? false
                if onPath && parentOnPath {
                    edge(row, current: true)
                }
            }
        }
    }

    @ViewBuilder
    private func rowView(row: Row, tab: BrowserTab, current: WorldlineNode,
                         pathIDs: Set<UUID>) -> some View {
        if let foldKey = row.foldKey {
            Button {
                if row.isFoldBack {
                    expandedFolds.remove(foldKey)
                } else {
                    expandedFolds.insert(foldKey)
                }
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: row.isFoldBack
                          ? "chevron.down" : "chevron.right")
                        .font(.caption2)
                        .frame(width: 20)
                    Text(row.isFoldBack ? "畳む" : "…\(row.foldCount)件")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    Spacer(minLength: 0)
                }
                .padding(.leading, 8 + CGFloat(row.depth) * indent)
                .frame(height: rowHeight)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(row.isFoldBack
                                ? "一直線区間を畳む"
                                : "一直線区間\(row.foldCount)件を展開する")
        } else if let nodeID = row.nodeID, let node = tab.tree.node(nodeID) {
            nodeRow(row: row, node: node, tab: tab, current: current,
                    pathIDs: pathIDs)
        }
    }

    private func nodeRow(row: Row, node: WorldlineNode, tab: BrowserTab,
                         current: WorldlineNode, pathIDs: Set<UUID>) -> some View {
        let isCurrent = node.id == current.id
        let onPath = pathIDs.contains(node.id)
        return HStack(spacing: 4) {
            if row.hasChildren {
                Button {
                    if collapsed.contains(node.id) {
                        collapsed.remove(node.id)
                    } else {
                        collapsed.insert(node.id)
                    }
                } label: {
                    Image(systemName: row.isCollapsed
                          ? "chevron.right" : "chevron.down")
                        .font(.caption2)
                        .frame(width: 20, height: rowHeight)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(row.isCollapsed ? "枝を開く" : "枝を折りたたむ")
            } else {
                Color.clear.frame(width: 20)
            }

            NodeFavicon(host: node.host,
                        allowFetch: tab.mode.keepsPersistentTraces)

            VStack(alignment: .leading, spacing: 1) {
                Text(node.displayTitle)
                    .font(.subheadline.weight(isCurrent ? .bold : .regular))
                    .lineLimit(1)
                HStack(spacing: 6) {
                    Text(node.host)
                        .lineLimit(1)
                    Text(openedTimeLabel(node.lastOpenedAt))
                    if row.isCollapsed && row.hiddenCount > 0 {
                        Text("+\(row.hiddenCount)\(onPath && !isCurrent ? "・現在地" : "")")
                    }
                }
                .font(.caption2)
                .foregroundStyle(.secondary)
            }

            Spacer(minLength: 4)

            if node.isPinned {
                Image(systemName: "pin.fill")
                    .font(.caption)
                    .foregroundStyle(.yellow)
            } else if !isCurrent, !row.hasChildren,
                      let expiresAt = node.expiresAt {
                Text(remainingLabel(expiresAt))
                    .font(.caption2)
                    .foregroundStyle(store.colorTheme.accent)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(store.colorTheme.accent.opacity(0.14),
                                in: Capsule())
            }
            if isCurrent {
                Text("現在地")
                    .font(.caption2.bold())
                    .foregroundStyle(.white)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(store.colorTheme.accent, in: Capsule())
            }
        }
        .padding(.leading, 8 + CGFloat(row.depth) * indent)
        .padding(.trailing, 10)
        .frame(height: rowHeight)
        .background(
            isCurrent
                ? store.colorTheme.accent.opacity(0.22)
                : (onPath ? store.colorTheme.accent.opacity(0.08) : Color.clear),
            in: RoundedRectangle(cornerRadius: 6))
        .overlay(
            RoundedRectangle(cornerRadius: 6)
                .stroke(isCurrent ? store.colorTheme.accent.opacity(0.6) : .clear,
                        lineWidth: 1))
        .contentShape(Rectangle())
        .onTapGesture {
            store.jump(toNode: node.id)
            dismiss()
        }
        .contextMenu {
            Button {
                togglePin(node: node, tab: tab)
            } label: {
                Label(node.isPinned ? "固定を外す" : "固定する",
                      systemImage: node.isPinned ? "pin.slash" : "pin")
            }
        }
        .accessibilityLabel("\(node.displayTitle)\(isCurrent ? "、現在地" : "")")
    }

    /// PC 版 formatOpenedTime 相当の表示です。
    private func openedTimeLabel(_ date: Date) -> String {
        let calendar = Calendar.current
        let formatter = DateFormatter()
        if calendar.isDateInToday(date) {
            formatter.dateFormat = "HH:mm"
        } else if calendar.component(.year, from: date)
                    == calendar.component(.year, from: Date()) {
            formatter.dateFormat = "M/d HH:mm"
        } else {
            formatter.dateFormat = "yyyy/M/d"
        }
        return formatter.string(from: date)
    }

    private func remainingLabel(_ expiresAt: Date) -> String {
        let days = Calendar.current.dateComponents(
            [.day], from: Calendar.current.startOfDay(for: Date()),
            to: Calendar.current.startOfDay(for: expiresAt)).day ?? 0
        return days <= 0 ? "残り今日" : "残り\(days)日"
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
                    .frame(width: 18, height: 18)
                    .clipShape(RoundedRectangle(cornerRadius: 4))
            } else {
                Image(systemName: "globe")
                    .font(.caption)
                    .frame(width: 18, height: 18)
            }
        }
        .task(id: host) {
            favicon = await FaviconLoader.shared.image(
                forHost: host, allowFetch: allowFetch)
        }
    }
}
