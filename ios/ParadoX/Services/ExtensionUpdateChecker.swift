import Foundation

/// 拡張機能のアップデート案内です。起動時に Hub を確認し、
/// インストール済みより新しい版があれば
/// 「拡張機能のアップデートが来ました！」を出します。
/// 「あとで」は本体のアップデート案内と同じく同日中は出さず、
/// 翌日（日を越えたあとの再起動・復帰）に改めて出します。
/// 別の拡張・別の版が増えた場合は同日でも改めて出します。
/// 通常モード以外では自動確認の通信をしません（本体と同じ）。
@MainActor
final class ExtensionUpdateChecker: ObservableObject {
    struct Available: Identifiable, Hashable {
        var id: String
        var name: String
        var currentVersion: String
        var newVersion: String
    }

    @Published var available: [Available] = []

    private let defaults = UserDefaults.standard
    private var checkedThisLaunch = false
    private var lastCheckedDay: Date?
    private var checking = false

    /// 起動時・復帰時の自動確認です。同じ起動中は、確認した日と
    /// 今日が違うとき（日を越えたとき）だけ改めて確認します。
    func checkIfNeeded(mode: BrowserMode,
                       extensions: ExtensionStore) async {
        guard mode == .normal, !extensions.installed.isEmpty else { return }
        if checkedThisLaunch,
           let lastCheckedDay,
           Calendar.current.isDateInToday(lastCheckedDay) {
            return
        }
        guard !checking else { return }
        checking = true
        defer { checking = false }
        do {
            let entries = try await HubClient()
                .fetchEntries(category: .extension)
            checkedThisLaunch = true
            lastCheckedDay = Date()
            let updates = entries.compactMap { entry -> Available? in
                guard let current = extensions.extension(id: entry.id),
                      let newVersion = extensions.availableUpdate(
                          entry: entry) else { return nil }
                return Available(
                    id: entry.id, name: current.name,
                    currentVersion: current.version,
                    newVersion: newVersion)
            }.sorted { $0.name < $1.name }
            if updates.isEmpty {
                available = []
                return
            }
            if isSnoozed(updates: updates) { return }
            available = updates
        } catch {
            // 通信失敗時は黙って起動を邪魔しません。
            // 確認済みにはしないので、次回の復帰・再起動で再試行します。
        }
    }

    /// 「あとで」です。同日中は出さず、翌日に改めて出します。
    func snooze() {
        defaults.set(Self.signature(available),
                     forKey: "extensionUpdateSnoozedSignature")
        defaults.set(Date(), forKey: "extensionUpdateSnoozedAt")
        available = []
    }

    /// 案内から拡張機能画面へ行くときです。更新しなかった分は
    /// 次回起動時に改めて案内します（同日中の再表示はしません）。
    func dismissForOpeningPanel() {
        snooze()
    }

    static func signature(_ updates: [Available]) -> String {
        updates.map { "\($0.id)@\($0.newVersion)" }
            .sorted().joined(separator: ",")
    }

    private func isSnoozed(updates: [Available]) -> Bool {
        guard defaults.string(
                forKey: "extensionUpdateSnoozedSignature")
                == Self.signature(updates),
              let snoozedAt = defaults.object(
                forKey: "extensionUpdateSnoozedAt") as? Date
        else { return false }
        return Calendar.current.isDateInToday(snoozedAt)
    }
}
