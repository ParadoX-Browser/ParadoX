import Foundation

/// 世界線ツリーのノード 1 つ分（開いたページ 1 枚）です。
struct WorldlineNode: Codable, Identifiable, Hashable {
    var id: UUID
    var parentID: UUID?
    var urlString: String
    var title: String
    var createdAt: Date
    var lastOpenedAt: Date
    /// 開かれていない枝の自動消去期限。固定したノードは対象外です。
    var expiresAt: Date?
    var isPinned: Bool

    init(id: UUID = UUID(), parentID: UUID?, urlString: String, title: String,
         createdAt: Date = Date(), retentionDays: Int = 3) {
        self.id = id
        self.parentID = parentID
        self.urlString = urlString
        self.title = title
        self.createdAt = createdAt
        self.lastOpenedAt = createdAt
        self.expiresAt = Calendar.current.date(byAdding: .day, value: retentionDays, to: createdAt)
        self.isPinned = false
    }

    var host: String {
        URL(string: urlString)?.host ?? urlString
    }

    var displayTitle: String {
        title.isEmpty ? host : title
    }
}

/// 戻って別ページへ進んでも元の分岐を失わない世界線モデルです。
///
/// - 遷移は「現在のノードの子」として記録します。戻ってから別のリンクへ
///   進むと兄弟ノードが増え、元の分岐はそのまま残ります。
/// - 戻るは親へ、進むは子の中で最後に開かれたものへ移動します。
/// - 表示側は固定スロットで描き、ノードの位置がアニメーションで
///   動くような表示はしません（PC 版の方針）。
struct WorldlineTree: Codable, Hashable {
    private(set) var nodes: [UUID: WorldlineNode] = [:]
    private(set) var rootID: UUID?
    private(set) var currentID: UUID?

    var currentNode: WorldlineNode? {
        guard let currentID else { return nil }
        return nodes[currentID]
    }

    var isEmpty: Bool { nodes.isEmpty }

    func node(_ id: UUID) -> WorldlineNode? { nodes[id] }

    func children(of id: UUID) -> [WorldlineNode] {
        nodes.values
            .filter { $0.parentID == id }
            .sorted { $0.createdAt < $1.createdAt }
    }

    func parent(of id: UUID) -> WorldlineNode? {
        guard let parentID = nodes[id]?.parentID else { return nil }
        return nodes[parentID]
    }

    /// 同じ親を持つ兄弟（自分を含む）を開いた順に返します。
    func siblings(of id: UUID) -> [WorldlineNode] {
        guard let node = nodes[id] else { return [] }
        guard let parentID = node.parentID else { return [node] }
        return children(of: parentID)
    }

    var canGoBack: Bool {
        guard let currentID else { return false }
        return parent(of: currentID) != nil
    }

    var canGoForward: Bool {
        guard let currentID else { return false }
        return !children(of: currentID).isEmpty
    }

    /// ページ遷移を記録します。同じ URL の再読み込みはタイトル更新だけにします。
    @discardableResult
    mutating func recordNavigation(urlString: String, title: String, now: Date = Date()) -> WorldlineNode {
        if let currentID, var current = nodes[currentID], current.urlString == urlString {
            if !title.isEmpty { current.title = title }
            current.lastOpenedAt = now
            nodes[currentID] = current
            return current
        }
        let node = WorldlineNode(parentID: currentID, urlString: urlString,
                                 title: title, createdAt: now)
        nodes[node.id] = node
        if rootID == nil { rootID = node.id }
        currentID = node.id
        return node
    }

    /// 現在ノードのタイトルだけを後から補います（読み込み完了時など）。
    mutating func updateCurrentTitle(_ title: String) {
        guard let currentID, var node = nodes[currentID], !title.isEmpty else { return }
        node.title = title
        nodes[currentID] = node
    }

    /// ツリー移動先がリダイレクトで別 URL になった場合などに、
    /// 新しいノードを作らず現在ノードの URL を実到達先へ寄せます。
    mutating func updateCurrentURL(_ urlString: String, title: String) {
        guard let currentID, var node = nodes[currentID] else { return }
        node.urlString = urlString
        if !title.isEmpty { node.title = title }
        node.lastOpenedAt = Date()
        nodes[currentID] = node
    }

    @discardableResult
    mutating func goBack(now: Date = Date()) -> WorldlineNode? {
        guard let currentID, let parent = parent(of: currentID) else { return nil }
        return jump(to: parent.id, now: now)
    }

    /// 進む先は、子の中で最後に開かれた枝です。
    @discardableResult
    mutating func goForward(now: Date = Date()) -> WorldlineNode? {
        guard let currentID else { return nil }
        let candidates = children(of: currentID)
        guard let next = candidates.max(by: { $0.lastOpenedAt < $1.lastOpenedAt }) else { return nil }
        return jump(to: next.id, now: now)
    }

    @discardableResult
    mutating func jump(to id: UUID, now: Date = Date()) -> WorldlineNode? {
        guard var node = nodes[id] else { return nil }
        node.lastOpenedAt = now
        nodes[id] = node
        currentID = id
        return node
    }

    /// 現在ノードがリダイレクト専用ページだった場合に、子を親へ
    /// つなぎ直して現在ノードだけを抜きます。現在地は親へ移ります。
    /// 抜いたノードの子（つなぎ直し後）を返します。
    @discardableResult
    mutating func spliceOutCurrent() -> [WorldlineNode] {
        guard let currentID, let current = nodes[currentID] else { return [] }
        let kids = children(of: currentID)
        for var kid in kids {
            kid.parentID = current.parentID
            nodes[kid.id] = kid
        }
        nodes.removeValue(forKey: currentID)
        if rootID == currentID {
            rootID = kids.first?.id
        }
        self.currentID = current.parentID ?? kids.first?.id
        return kids.compactMap { nodes[$0.id] }
    }

    mutating func setPinned(_ pinned: Bool, nodeID: UUID) {
        guard var node = nodes[nodeID] else { return }
        node.isPinned = pinned
        nodes[nodeID] = node
    }

    /// 期限切れの枝を掃除します。
    ///
    /// 子を持つノード、現在地とその祖先、固定したノードは消しません。
    /// 葉から順に消えるため、古い分岐は末端から少しずつ縮みます。
    mutating func pruneExpired(now: Date = Date()) {
        var protected: Set<UUID> = []
        var cursor = currentID
        while let id = cursor {
            protected.insert(id)
            cursor = nodes[id]?.parentID
        }
        var removedAny = true
        while removedAny {
            removedAny = false
            let childParentIDs = Set(nodes.values.compactMap { $0.parentID })
            let removable = nodes.values.filter { node in
                guard let expiresAt = node.expiresAt, expiresAt <= now else { return false }
                if node.isPinned || protected.contains(node.id) { return false }
                if childParentIDs.contains(node.id) { return false }
                return true
            }
            for node in removable {
                nodes.removeValue(forKey: node.id)
                removedAny = true
            }
        }
        if let rootID, nodes[rootID] == nil {
            self.rootID = nodes.values.first { $0.parentID == nil }?.id
        }
    }
}
