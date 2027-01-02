import Foundation
import WebKit

// popup／options ページ向けの橋です。Android 版
// （extensionBridgeScript＋ExtensionBridge＋extApiCall）と同じ形で、
// `window.paradox`（version／tabs／tree／sections／library／events）と
// `chrome.storage.local`（get／set／remove）を提供します。
// 権限は manifest の permissions だけが有効で、タブ・ツリー・
// セクションは開いたモードの範囲だけ（一時モードは開いた元の
// タブだけ）、書庫は単一リストを返します（PC 版 API 仕様どおり）。
// content script（ページ文脈）にはこの橋を渡しません。

extension BrowserMode {
    /// 拡張 API 上のモード名です。PC 版・Android 版は一時モードを
    /// `temp` と呼ぶため、内部の `temporary` を変換します。
    var extensionAPIName: String {
        self == .temporary ? "temp" : rawValue
    }
}

/// 拡張向けイベントのリングバッファです（メモリ内 500 件、
/// Android 版・PC 版と同じ上限。永続化も同期もしません）。
@MainActor
final class ExtensionEventLog {
    private(set) var events: [[String: Any]] = []
    private var sequence: Int64 = 0
    /// 起動時の復元でイベントを出さないための印です。
    /// BrowserStore の初期化完了後に true になります。
    var isReady = false

    func emit(type: String, mode: BrowserMode, tabID: UUID?,
              payload: [String: Any]) {
        guard isReady else { return }
        sequence += 1
        var event: [String: Any] = [
            "id": sequence,
            "type": type,
            "at": Int64(Date().timeIntervalSince1970 * 1000),
            "mode": mode.extensionAPIName,
            "payload": payload,
        ]
        if let tabID {
            event["tabId"] = tabID.uuidString.lowercased()
        }
        events.append(event)
        while events.count > 500 { events.removeFirst() }
    }
}

struct ExtensionAPIError: Error, LocalizedError {
    var message: String
    var errorDescription: String? { message }
}

/// popup／options ページに注入する橋スクリプトです。
/// `postMessage` の Promise 応答（WKScriptMessageHandlerWithReply）を
/// Android 版と同じ `call(method, args)` の形に包みます。
enum ExtensionBridgeScript {
    static let source = """
    (function(){
    function call(method,args){
      return window.webkit.messageHandlers.paradoxExtBridge
        .postMessage({method:method,args:args||null})
        .then(function(res){
          if(res&&res.__error)throw new Error(res.__error);
          return res?res.value:undefined;
        });
    }
    window.paradox={
      version:function(){return call('version');},
      tabs:{
        list:function(){return call('tabs.list');},
        current:function(){return call('tabs.current');},
        open:function(url,opts){return call('tabs.open',[url,opts||{}]);},
        activate:function(id){return call('tabs.activate',[id]);},
        close:function(id){return call('tabs.close',[id]);}
      },
      tree:{
        get:function(id){return call('tree.get',[id||null]);},
        jump:function(tabId,nodeId){
          return call('tree.jump',[tabId,nodeId]);}
      },
      sections:{
        list:function(){return call('sections.list');},
        activate:function(id){return call('sections.activate',[id]);}
      },
      library:{list:function(opts){
        return call('library.list',[opts||{}]);}},
      events:{poll:function(opts){
        return call('events.poll',[opts||{}]);}}
    };
    window.chrome=window.chrome||{};
    chrome.storage={local:{
      get:function(keys,cb){
        var p=call('storage.get',[keys]);
        if(cb)p.then(cb);
        return p;
      },
      set:function(obj,cb){
        var p=call('storage.set',[obj]);
        if(cb)p.then(function(){cb();});
        return p;
      },
      remove:function(keys,cb){
        var p=call('storage.remove',[keys]);
        if(cb)p.then(function(){cb();});
        return p;
      }
    }};
    chrome.runtime={
      id:'paradox-extension',
      getURL:function(p){return new URL(p,location.href).href;}
    };
    window.close=function(){call('__close');};
    })();
    """
}

/// 橋の受け口です。開いた時点のモードとタブを保持し、以後の
/// 呼び出しはその範囲で判定します（Android 版 ExtensionBridge と同じ）。
final class ExtensionBridgeHandler: NSObject,
    WKScriptMessageHandlerWithReply {
    private weak var store: BrowserStore?
    private let extensionID: String
    private let openMode: BrowserMode
    private let openTabID: UUID?
    var onClose: (@MainActor () -> Void)?

    init(store: BrowserStore, extensionID: String,
         openMode: BrowserMode, openTabID: UUID?) {
        self.store = store
        self.extensionID = extensionID
        self.openMode = openMode
        self.openTabID = openTabID
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        let body = message.body as? [String: Any]
        let method = body?["method"] as? String ?? ""
        let args = body?["args"] as? [Any] ?? []
        Task { @MainActor [weak self] in
            guard let self, let store = self.store else {
                replyHandler(["__error": "ブラウザが終了しています"], nil)
                return
            }
            if method == "__close" {
                self.onClose?()
                replyHandler(["value": NSNull()], nil)
                return
            }
            do {
                let value = try store.extensionAPICall(
                    extensionID: self.extensionID,
                    openMode: self.openMode, openTabID: self.openTabID,
                    method: method, args: args)
                replyHandler(["value": value], nil)
            } catch {
                replyHandler(
                    ["__error": error.localizedDescription], nil)
            }
        }
    }
}

extension BrowserStore {
    /// 拡張向けイベントを 1 件積みます。
    func emitExtensionEvent(type: String, mode: BrowserMode,
                            tabID: UUID?, payload: [String: Any]) {
        extensionEvents.emit(
            type: type, mode: mode, tabID: tabID, payload: payload)
    }

    /// 書庫項目の API 形式です（PC 版・Android 版と同じ項目）。
    func libraryItemJSON(_ item: ArchivedPage,
                         mode: BrowserMode? = nil) -> [String: Any] {
        var obj: [String: Any] = [
            "id": item.id.uuidString.lowercased(),
            "title": item.title,
            "url": item.urlString,
            "description": "",
            "sectionPath": "",
            "memo": item.memo,
            "savedAt": Int64(item.createdAt.timeIntervalSince1970 * 1000),
        ]
        if let mode { obj["mode"] = mode.extensionAPIName }
        return obj
    }

    private func extensionTabJSON(_ tab: BrowserTab) -> [String: Any] {
        [
            "id": tab.id.uuidString.lowercased(),
            "mode": tab.mode.extensionAPIName,
            "sectionId": tab.sectionID.uuidString.lowercased(),
            "active": tab.id == activeTabID,
            "currentNodeId": tab.tree.currentID.map {
                $0.uuidString.lowercased()
            } ?? NSNull(),
            "title": tab.title,
            "url": tab.currentURLString ?? "",
        ]
    }

    /// 開いたモードの範囲で見えるタブです。一時モードは
    /// 開いた元のタブだけです（PC 版 API 仕様どおり）。
    private func visibleExtensionTabs(openMode: BrowserMode,
                                      openTabID: UUID?) -> [BrowserTab] {
        if openMode == .temporary {
            return tabs.filter { $0.id == openTabID }
        }
        return tabs.filter { $0.mode == openMode }
    }

    private func findExtensionTab(id: String, openMode: BrowserMode,
                                  openTabID: UUID?) -> BrowserTab? {
        visibleExtensionTabs(openMode: openMode, openTabID: openTabID)
            .first { $0.id.uuidString.lowercased() == id.lowercased() }
    }

    /// `window.paradox`／`chrome.storage.local` の本体です。
    /// 権限不足・対象なしはエラーで返します（events.poll の
    /// 権限外タイプ除外だけは例外で、空として返します）。
    func extensionAPICall(extensionID: String, openMode: BrowserMode,
                          openTabID: UUID?, method: String,
                          args: [Any]) throws -> Any {
        guard let ext = extensionStore.`extension`(id: extensionID) else {
            throw ExtensionAPIError(message: "インストールされていません")
        }
        guard ext.enabled else {
            throw ExtensionAPIError(
                message: "無効になっている拡張機能です")
        }
        func require(_ permission: String) throws {
            let ok = ext.hasPermission(permission)
                || (permission == "paradoxRead"
                    && ext.hasPermission("paradoxWrite"))
            if !ok {
                throw ExtensionAPIError(
                    message: "権限がありません: \(permission)")
            }
        }
        func openTab() throws -> BrowserTab {
            guard let openTabID,
                  let tab = tabs.first(where: { $0.id == openTabID })
            else {
                throw ExtensionAPIError(message: "タブがありません")
            }
            return tab
        }

        switch method {
        case "version":
            return [
                "api": 1,
                "app": BrowserStore.displayVersion,
                "mode": openMode.extensionAPIName,
            ] as [String: Any]

        case "tabs.list":
            try require("paradoxRead")
            return visibleExtensionTabs(
                openMode: openMode, openTabID: openTabID
            ).map { extensionTabJSON($0) }

        case "tabs.current":
            try require("paradoxRead")
            return extensionTabJSON(try openTab())

        case "tree.get":
            try require("paradoxRead")
            let tab: BrowserTab
            if let tabID = args.first as? String {
                guard let found = findExtensionTab(
                    id: tabID, openMode: openMode,
                    openTabID: openTabID) else {
                    throw ExtensionAPIError(
                        message: "タブが見つかりません")
                }
                tab = found
            } else {
                tab = try openTab()
            }
            let nodes: [[String: Any]] = tab.tree.nodes.values
                .sorted { $0.createdAt < $1.createdAt }
                .map { node in
                    [
                        "id": node.id.uuidString.lowercased(),
                        "parentId": node.parentID.map {
                            $0.uuidString.lowercased()
                        } ?? NSNull(),
                        "children": tab.tree.children(of: node.id).map {
                            $0.id.uuidString.lowercased()
                        },
                        "title": node.title,
                        "url": node.urlString,
                        "createdAt": Int64(
                            node.createdAt.timeIntervalSince1970 * 1000),
                        "lastOpenedAt": Int64(
                            node.lastOpenedAt.timeIntervalSince1970 * 1000),
                        "pinned": node.isPinned,
                        "permanent": node.isPinned,
                    ] as [String: Any]
                }
            return [
                "tabId": tab.id.uuidString.lowercased(),
                "rootId": tab.tree.rootID.map {
                    $0.uuidString.lowercased()
                } ?? NSNull(),
                "currentNodeId": tab.tree.currentID.map {
                    $0.uuidString.lowercased()
                } ?? NSNull(),
                "nodes": nodes,
            ] as [String: Any]

        case "sections.list":
            try require("paradoxRead")
            let list: [[String: Any]] = sections(in: openMode)
                .map { section in
                    [
                        "id": section.id.uuidString.lowercased(),
                        "name": section.name,
                        "active": openMode == activeMode
                            && activeSectionByMode[openMode] == section.id,
                        "tabCount": tabs.filter {
                            $0.mode == openMode
                                && $0.sectionID == section.id
                        }.count,
                    ] as [String: Any]
                }
            return list

        case "library.list":
            try require("paradoxLibrary")
            let opts = args.first as? [String: Any]
            let requested = (opts?["limit"] as? NSNumber)?.intValue ?? 100
            let limit = max(1, min(500, requested))
            return archive
                .sorted { $0.createdAt > $1.createdAt }
                .prefix(limit)
                .map { libraryItemJSON($0) }

        case "events.poll":
            let opts = args.first as? [String: Any]
            let since = (opts?["since"] as? NSNumber)?.int64Value ?? 0
            let requested = (opts?["limit"] as? NSNumber)?.intValue ?? 100
            let limit = max(1, min(500, requested))
            let types = (opts?["types"] as? [Any])?.compactMap {
                $0 as? String
            }
            var out: [[String: Any]] = []
            var cursor = since
            for event in extensionEvents.events {
                guard let id = event["id"] as? Int64, id > since else {
                    continue
                }
                if let types,
                   !types.contains(event["type"] as? String ?? "") {
                    continue
                }
                guard extensionEventVisible(
                    ext: ext, openMode: openMode,
                    openTabID: openTabID, event: event) else { continue }
                out.append(event)
                cursor = id
                if out.count >= limit { break }
            }
            return ["events": out, "cursor": cursor] as [String: Any]

        case "storage.get":
            try require("storage")
            let stored = extensionStore.storageObject(id: extensionID)
            let keys = args.first
            if let key = keys as? String {
                var out: [String: Any] = [:]
                if let value = stored[key] {
                    out[key] = ExtensionJSON.any(from: value)
                }
                return out
            }
            if let list = keys as? [Any] {
                var out: [String: Any] = [:]
                for case let key as String in list {
                    if let value = stored[key] {
                        out[key] = ExtensionJSON.any(from: value)
                    }
                }
                return out
            }
            if let defaults = keys as? [String: Any] {
                var out: [String: Any] = [:]
                for (key, fallback) in defaults {
                    out[key] = stored[key].map {
                        ExtensionJSON.any(from: $0)
                    } ?? fallback
                }
                return out
            }
            return stored.mapValues { ExtensionJSON.any(from: $0) }

        case "storage.set":
            try require("storage")
            var stored = extensionStore.storageObject(id: extensionID)
            if let object = args.first as? [String: Any] {
                for (key, value) in object {
                    stored[key] = ExtensionJSON.value(from: value)
                }
            }
            extensionStore.saveStorageObject(id: extensionID, stored)
            return NSNull()

        case "storage.remove":
            try require("storage")
            var stored = extensionStore.storageObject(id: extensionID)
            if let key = args.first as? String {
                stored.removeValue(forKey: key)
            } else if let list = args.first as? [Any] {
                for case let key as String in list {
                    stored.removeValue(forKey: key)
                }
            }
            extensionStore.saveStorageObject(id: extensionID, stored)
            return NSNull()

        case "tree.jump":
            try require("paradoxWrite")
            guard let tabID = args.first as? String,
                  let tab = findExtensionTab(
                      id: tabID, openMode: openMode,
                      openTabID: openTabID) else {
                throw ExtensionAPIError(message: "タブが見つかりません")
            }
            guard args.count > 1,
                  let nodeIDText = args[1] as? String,
                  let nodeID = UUID(uuidString: nodeIDText),
                  tab.tree.node(nodeID) != nil else {
                throw ExtensionAPIError(
                    message: "ノードが見つかりません")
            }
            selectTab(tab)
            jump(toNode: nodeID)
            guard let updated = tabs.first(where: { $0.id == tab.id })
            else {
                throw ExtensionAPIError(message: "タブが見つかりません")
            }
            return extensionTabJSON(updated)

        case "tabs.open":
            try require("paradoxWrite")
            guard let url = args.first as? String,
                  url.hasPrefix("https://") || url.hasPrefix("http://")
            else {
                throw ExtensionAPIError(
                    message: "開けるのはhttp／httpsだけです")
            }
            let opts = args.count > 1 ? args[1] as? [String: Any] : nil
            var sectionID = activeSection(for: openMode).id
            if let requested = opts?["sectionId"] as? String,
               let found = sections(in: openMode).first(where: {
                   $0.id.uuidString.lowercased()
                       == requested.lowercased()
               }) {
                sectionID = found.id
            }
            let tab = newTab(
                mode: openMode, sectionID: sectionID, urlString: url)
            return extensionTabJSON(tab)

        case "tabs.activate":
            try require("paradoxWrite")
            guard let tabID = args.first as? String,
                  let tab = findExtensionTab(
                      id: tabID, openMode: openMode,
                      openTabID: openTabID) else {
                throw ExtensionAPIError(message: "タブが見つかりません")
            }
            selectTab(tab)
            return extensionTabJSON(tab)

        case "tabs.close":
            try require("paradoxWrite")
            guard let tabID = args.first as? String,
                  let tab = findExtensionTab(
                      id: tabID, openMode: openMode,
                      openTabID: openTabID) else {
                throw ExtensionAPIError(message: "タブが見つかりません")
            }
            closeTab(tab)
            return ["closed": true] as [String: Any]

        case "sections.activate":
            try require("paradoxWrite")
            guard let sectionID = args.first as? String,
                  let section = sections(in: openMode).first(where: {
                      $0.id.uuidString.lowercased()
                          == sectionID.lowercased()
                  }) else {
                throw ExtensionAPIError(
                    message: "セクションが見つかりません")
            }
            selectSection(section)
            return ["sectionId": section.id.uuidString.lowercased()]
                as [String: Any]

        default:
            throw ExtensionAPIError(
                message: "未対応のメソッドです: \(method)")
        }
    }

    private func extensionEventVisible(
        ext: InstalledExtension, openMode: BrowserMode,
        openTabID: UUID?, event: [String: Any]) -> Bool {
        let type = event["type"] as? String ?? ""
        let needed: String
        if type.hasPrefix("library.") {
            needed = "paradoxLibrary"
        } else if type.hasPrefix("bookmark.") {
            needed = "paradoxBookmarks"
        } else if type.hasPrefix("download.") {
            needed = "paradoxDownloads"
        } else {
            needed = "paradoxRead"
        }
        let permitted = ext.hasPermission(needed)
            || (needed == "paradoxRead"
                && ext.hasPermission("paradoxWrite"))
        guard permitted else { return false }
        if type.hasPrefix("library.") || type.hasPrefix("bookmark.") {
            return true  // 単一リスト（PC 版仕様）
        }
        if openMode == .temporary {
            return openTabID.map { $0.uuidString.lowercased() }
                == event["tabId"] as? String
        }
        return openMode.extensionAPIName == event["mode"] as? String
    }
}

/// `JSONValue` と橋を渡る `Any`（NSDictionary 等）の相互変換です。
enum ExtensionJSON {
    static func any(from value: JSONValue) -> Any {
        switch value {
        case .null: return NSNull()
        case .bool(let bool): return bool
        case .number(let number): return number
        case .string(let string): return string
        case .array(let array): return array.map { any(from: $0) }
        case .object(let object):
            return object.mapValues { any(from: $0) }
        }
    }

    static func value(from any: Any) -> JSONValue {
        switch any {
        case is NSNull:
            return .null
        case let string as String:
            return .string(string)
        case let number as NSNumber:
            if CFGetTypeID(number) == CFBooleanGetTypeID() {
                return .bool(number.boolValue)
            }
            return .number(number.doubleValue)
        case let array as [Any]:
            return .array(array.map { value(from: $0) })
        case let object as [String: Any]:
            return .object(object.mapValues { value(from: $0) })
        default:
            return .null
        }
    }
}
