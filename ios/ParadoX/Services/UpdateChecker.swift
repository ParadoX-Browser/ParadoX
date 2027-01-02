import Foundation

/// アップデート案内です。Android 版と同じ文言・挙動に合わせます。
/// 起動時に確認し、新しい版があれば「アップデートが来ました！」を
/// 出します。「あとで」は同日中は出さず、翌日に改めて出します。
/// 設定で自動確認を切れ、手動確認もできます。
///
/// iOS は TestFlight 配布のため、最新ビルドの判定にはサイト側の
/// バージョン情報ファイルを使います。次回ビルド提出時は
/// `site/ios-version.json` の build を更新してください
/// （手順は ios/README.md）。
@MainActor
final class UpdateChecker: ObservableObject {
    struct LatestVersion: Decodable {
        var version: String
        var build: Int
        var testFlightURL: String
    }

    @Published var availableUpdate: LatestVersion?
    @Published var checking = false

    static let versionInfoURL = URL(
        string: "https://paradox-browser.github.io/ParadoX/ios-version.json")!

    private let defaults = UserDefaults.standard
    private var checkedThisLaunch = false

    var autoCheckEnabled: Bool {
        get { defaults.object(forKey: "updateCheckEnabled") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "updateCheckEnabled") }
    }

    var currentBuild: Int {
        Int(Bundle.main.object(
            forInfoDictionaryKey: "CFBundleVersion") as? String ?? "") ?? 0
    }

    var currentVersion: String {
        Bundle.main.object(
            forInfoDictionaryKey: "CFBundleShortVersionString") as? String
            ?? "1.0.0"
    }

    /// 起動時の自動確認です。通常モード以外では通信しません
    /// （Android 版と同じ）。
    func checkOnLaunch(mode: BrowserMode) async {
        guard autoCheckEnabled, !checkedThisLaunch, mode == .normal
        else { return }
        checkedThisLaunch = true
        _ = await check(manual: false)
    }

    /// 確認を実行します。新しい版があれば `availableUpdate` に入ります。
    /// 戻り値は手動確認時の表示文です。
    @discardableResult
    func check(manual: Bool) async -> String? {
        guard !checking else { return "アップデートを確認しています…" }
        checking = true
        defer { checking = false }
        do {
            var request = URLRequest(url: Self.versionInfoURL)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.timeoutInterval = 15
            let (data, response) = try await URLSession.shared.data(
                for: request)
            guard (response as? HTTPURLResponse)?.statusCode == 200 else {
                return manual ? "アップデートを確認できませんでした" : nil
            }
            let latest = try JSONDecoder().decode(
                LatestVersion.self, from: data)
            if latest.build > currentBuild {
                if !manual, isSnoozed(build: latest.build) {
                    return nil
                }
                availableUpdate = latest
                return nil
            }
            return manual
                ? "最新版です（I\(currentVersion) (\(currentBuild))）"
                : nil
        } catch {
            return manual ? "アップデートを確認できませんでした" : nil
        }
    }

    /// 「あとで」です。同日中は出さず、翌日に改めて出します。
    func snooze() {
        guard let update = availableUpdate else { return }
        defaults.set(update.build, forKey: "updateSnoozedBuild")
        defaults.set(Date(), forKey: "updateSnoozedAt")
        availableUpdate = nil
    }

    private func isSnoozed(build: Int) -> Bool {
        guard defaults.integer(forKey: "updateSnoozedBuild") == build,
              let snoozedAt = defaults.object(
                forKey: "updateSnoozedAt") as? Date
        else { return false }
        return Calendar.current.isDateInToday(snoozedAt)
    }
}
