import Foundation

/// 同期ペイロードの組み立てと適用です。形式は Android 版
/// `buildSyncPayload` / `applySyncPayload` に合わせます。
/// シークレット／一時タブは載せません。ズームは対象外です。
extension BrowserStore {
    func buildSyncPayload(vault: VaultStore) -> ParadoxJSONObject {
        var payload: ParadoxJSONObject = [:]
        payload["syncVersion"] = .int(1)
        payload["updatedAt"] = .int(Int64(Date().timeIntervalSince1970 * 1000))

        payload["bookmarks"] = .array(bookmarks.map { bookmark in
            .object([
                "id": .string(bookmark.id.uuidString.lowercased()),
                "title": .string(bookmark.title),
                "url": .string(bookmark.urlString),
                "wide": .bool(false),
            ])
        })

        payload["library"] = .array(archive.map { item in
            .object([
                "id": .string("lib-" + item.id.uuidString.lowercased()),
                "title": .string(item.title),
                "url": .string(item.urlString),
                "memo": .string(item.memo),
                "description": .string(""),
                "sectionPath": .string(""),
                "savedAt": .int(Int64(item.createdAt.timeIntervalSince1970 * 1000)),
            ])
        })

        var sectionsObject: ParadoxJSONObject = [:]
        for mode in [BrowserMode.normal, BrowserMode.temporary] {
            let key = mode == .normal ? "normal" : "temp"
            sectionsObject[key] = .array(sections(in: mode).map { section in
                var object: ParadoxJSONObject = [
                    "id": .string(section.isMain ? "main"
                                  : section.id.uuidString.lowercased()),
                    "name": .string(section.name),
                ]
                let sharing = sections(in: mode).first {
                    $0.cookieGroupID == section.cookieGroupID && $0.id != section.id
                }
                if let sharing {
                    object["cookieGroup"] = .string(
                        sharing.isMain ? "main"
                                       : sharing.id.uuidString.lowercased())
                }
                return .object(object)
            })
        }
        payload["sections"] = .object(sectionsObject)

        payload["widgets"] = .array(homeWidgets.map { widget in
            var object: ParadoxJSONObject = [
                "id": .string("widget-" + widget.id.uuidString.lowercased()),
                "type": .string(widget.type),
                "size": .string(widget.size),
            ]
            for (key, value) in widget.config {
                // 時計のアナログ表示は PC / Android 版の
                // 真偽値 analog に合わせて送ります。
                if key == "display" {
                    object["analog"] = .bool(value == "analog")
                } else if key == "analog" {
                    object["analog"] = .bool(value == "true")
                } else {
                    object[key] = .string(value)
                }
            }
            return .object(object)
        })
        payload["tileOrder"] = .array(
            bookmarks.map { .string($0.id.uuidString.lowercased()) }
                + homeWidgets.map {
                    .string("widget-" + $0.id.uuidString.lowercased())
                })

        payload["settings"] = .object([
            "theme": .string(appearance == .light ? "light" : "dark"),
            "colorTheme": .string(colorTheme.rawValue),
        ])

        payload["history"] = .array(history.map { entry in
            .object([
                "id": .string(Self.historySyncID(entry.urlString)),
                "title": .string(entry.title),
                "url": .string(entry.urlString),
                "visitedAt": .int(Int64(entry.visitedAt.timeIntervalSince1970 * 1000)),
                "section": .string("main"),
            ])
        })
        payload["historyTombstones"] = .array(historyTombstones)
        payload["historyClearedAt"] = .int(historyClearedAtMs)

        var order = 0
        payload["openTabs"] = .array(tabs.compactMap { tab in
            guard tab.mode == .normal, let url = tab.currentURLString else {
                return nil
            }
            defer { order += 1 }
            let nodes: [ParadoxJSONValue] = tab.tree.nodes.values
                .sorted { $0.createdAt < $1.createdAt }
                .prefix(300)
                .map { node in
                    .object([
                        "id": .string(node.id.uuidString.lowercased()),
                        "parentId": node.parentID.map {
                            .string($0.uuidString.lowercased())
                        } ?? .null,
                        "title": .string(node.title),
                        "url": .string(node.urlString),
                        "createdAt": .int(Int64(
                            node.createdAt.timeIntervalSince1970 * 1000)),
                    ])
                }
            return .object([
                "id": .string(tab.id.uuidString.lowercased()),
                "mode": .string("normal"),
                "sectionId": .string(sectionSyncID(tab.sectionID)),
                "title": .string(tab.title),
                "url": .string(url),
                "home": .bool(tab.isHome),
                "order": .int(Int64(order)),
                "createdAt": .int(Int64(tab.createdAt.timeIntervalSince1970 * 1000)),
                "updatedAt": .int(Int64(Date().timeIntervalSince1970 * 1000)),
                "currentNodeId": tab.tree.currentID.map {
                    .string($0.uuidString.lowercased())
                } ?? .null,
                "nodes": .array(nodes),
            ])
        })
        payload["openTabTombstones"] = .array(openTabTombstones)

        if let vaultObject = vault.exportForSync() {
            payload["passwordVault"] = .object(vaultObject)
            payload["passwordVaultUpdatedAt"] = .int(vault.vaultUpdatedAt)
        } else {
            payload["passwordVault"] = .null
            payload["passwordVaultUpdatedAt"] = .int(0)
        }
        payload["passwordVaultTombstones"] = .array(vault.tombstonesForSync())
        return payload
    }

    /// マージ済みペイロードをローカルへ適用します。
    func applySyncPayload(_ merged: ParadoxJSONObject, vault: VaultStore) {
        if let items = merged["bookmarks"]?.arrayValue {
            bookmarks = items.compactMap { value in
                guard let object = value.objectValue,
                      let url = object["url"]?.stringValue, !url.isEmpty
                else { return nil }
                return Bookmark(
                    id: UUID(uuidString: object["id"]?.stringValue ?? "") ?? UUID(),
                    title: object["title"]?.stringValue ?? url,
                    urlString: url)
            }
        }
        if let items = merged["library"]?.arrayValue {
            archive = items.compactMap { value in
                guard let object = value.objectValue,
                      let url = object["url"]?.stringValue, !url.isEmpty
                else { return nil }
                let rawID = (object["id"]?.stringValue ?? "")
                    .replacingOccurrences(of: "lib-", with: "")
                let savedAt = object["savedAt"]?.int64Value ?? 0
                return ArchivedPage(
                    id: UUID(uuidString: rawID) ?? UUID(),
                    title: object["title"]?.stringValue ?? url,
                    urlString: url,
                    memo: object["memo"]?.stringValue ?? "",
                    createdAt: savedAt > 0
                        ? Date(timeIntervalSince1970: Double(savedAt) / 1000)
                        : Date())
            }
        }
        if let items = merged["history"]?.arrayValue {
            history = items.compactMap { value in
                guard let object = value.objectValue,
                      let url = object["url"]?.stringValue, !url.isEmpty
                else { return nil }
                let visitedAt = object["visitedAt"]?.int64Value ?? 0
                return HistoryEntry(
                    urlString: url,
                    title: object["title"]?.stringValue ?? "",
                    visitedAt: visitedAt > 0
                        ? Date(timeIntervalSince1970: Double(visitedAt) / 1000)
                        : Date())
            }.sorted { $0.visitedAt > $1.visitedAt }
        }
        historyTombstones = merged["historyTombstones"]?.arrayValue ?? []
        historyClearedAtMs = merged["historyClearedAt"]?.int64Value ?? 0
        openTabTombstones = merged["openTabTombstones"]?.arrayValue ?? []

        if let sectionsObject = merged["sections"]?.objectValue {
            for (key, mode) in [("normal", BrowserMode.normal),
                                ("temp", BrowserMode.temporary)] {
                guard let list = sectionsObject[key]?.arrayValue else { continue }
                for value in list {
                    guard let object = value.objectValue,
                          let id = object["id"]?.stringValue,
                          let name = object["name"]?.stringValue
                    else { continue }
                    if id == "main" {
                        if let index = sections.firstIndex(where: {
                            $0.mode == mode && $0.isMain
                        }) {
                            sections[index].name = name
                        }
                        continue
                    }
                    guard let uuid = UUID(uuidString: id) else { continue }
                    if let index = sections.firstIndex(where: { $0.id == uuid }) {
                        sections[index].name = name
                    } else {
                        sections.append(BrowserSection(
                            id: uuid, name: name, mode: mode))
                    }
                }
            }
        }

        if let items = merged["widgets"]?.arrayValue {
            homeWidgets = items.compactMap { value in
                guard let object = value.objectValue,
                      let type = object["type"]?.stringValue
                else { return nil }
                let rawID = (object["id"]?.stringValue ?? "")
                    .replacingOccurrences(of: "widget-", with: "")
                var config: [String: String] = [:]
                for (key, field) in object
                where !["id", "type", "size"].contains(key) {
                    if key == "analog", let flag = field.boolValue {
                        config["display"] = flag ? "analog" : "digital"
                    } else if let string = field.stringValue {
                        config[key] = string
                    }
                }
                return HomeWidget(
                    id: UUID(uuidString: rawID) ?? UUID(),
                    type: type,
                    size: object["size"]?.stringValue ?? "1x1",
                    config: config)
            }
        }

        if let settings = merged["settings"]?.objectValue {
            if let raw = settings["colorTheme"]?.stringValue,
               let theme = ColorTheme(rawValue: raw) {
                colorTheme = theme
            }
            if let theme = settings["theme"]?.stringValue {
                appearance = theme == "light" ? .light : .dark
            }
        }

        // 開いているタブは、知らないものだけ追加します
        // （手元のタブを勝手に閉じません。削除は墓標で伝播します）。
        let tombstoned = Set(openTabTombstones.compactMap {
            $0.objectValue?["id"]?.stringValue
        })
        if let items = merged["openTabs"]?.arrayValue {
            for value in items {
                guard let object = value.objectValue,
                      let id = object["id"]?.stringValue,
                      !tombstoned.contains(id),
                      let uuid = UUID(uuidString: id),
                      !tabs.contains(where: { $0.id == uuid }),
                      let url = object["url"]?.stringValue, !url.isEmpty
                else { continue }
                var tree = WorldlineTree()
                tree.recordNavigation(
                    urlString: url,
                    title: object["title"]?.stringValue ?? "")
                let sectionID = resolveSectionSyncID(
                    object["sectionId"]?.stringValue, mode: .normal)
                tabs.append(BrowserTab(
                    id: uuid, sectionID: sectionID, mode: .normal, tree: tree))
            }
        }
        tabs.removeAll {
            $0.mode == .normal
                && tombstoned.contains($0.id.uuidString.lowercased())
                && $0.id != activeTabID
        }

        if let vaultObject = merged["passwordVault"]?.objectValue {
            vault.importFromSync(
                vaultObject,
                updatedAt: merged["passwordVaultUpdatedAt"]?.int64Value ?? 0,
                tombstones: merged["passwordVaultTombstones"]?.arrayValue ?? [])
        }
        save()
    }

    private func sectionSyncID(_ sectionID: UUID) -> String {
        guard let section = section(id: sectionID) else { return "main" }
        return section.isMain ? "main" : section.id.uuidString.lowercased()
    }

    private func resolveSectionSyncID(_ raw: String?, mode: BrowserMode) -> UUID {
        guard let raw, raw != "main", let uuid = UUID(uuidString: raw),
              sections.contains(where: { $0.id == uuid && $0.mode == mode })
        else { return mainSection(for: mode).id }
        return uuid
    }

    /// 履歴の安定 id です（Android 版 `historyId` と同じ考え方で、
    /// URL のハッシュを使います）。
    static func historySyncID(_ urlString: String) -> String {
        var hash: UInt64 = 0xcbf2_9ce4_8422_2325
        for byte in urlString.utf8 {
            hash ^= UInt64(byte)
            hash = hash &* 0x0000_0100_0000_01b3
        }
        return "hist-" + String(hash, radix: 16)
    }
}
