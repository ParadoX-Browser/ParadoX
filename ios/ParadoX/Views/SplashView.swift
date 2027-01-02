import SwiftUI
import UIKit

/// 起動演出を「一日の最初の起動だけ」出すための判定ヘルパーです。
///
/// PC 版（`src/logic.js` の `shouldShowSplash` / `dateKeyLocal`）と
/// Android 版（`maybeShowSplash`、SharedPreferences の `splashDate`）に
/// 合わせ、端末の暦日で判定し、表示する日にちを UserDefaults の
/// `splashDate` へ記録します。PC / Android 版と同じく、記録は
/// アニメーションを切っている端末でも先に行われます（その日は
/// 出し直しません）。
///
/// 使い方です。初期設定（規約同意）が出ている間は呼ばず、完了後に
/// 呼んでください（Android 版も初期設定の完了後に判定します）。
///
/// ```swift
/// if SplashDailyGate.consumeShouldShowToday() {
///     // SplashView を重ねて表示し、onFinished で取り除きます
/// }
/// ```
enum SplashDailyGate {
    /// UserDefaults のキーです。Android 版の `splashDate` と同じ名前にしています。
    static let defaultsKey = "splashDate"

    /// 暦日のキー（`YYYY-MM-DD`、端末のタイムゾーン）です。
    /// PC 版 `dateKeyLocal` と同じ形式です（Android 版はゼロ埋めなしですが、
    /// 端末内だけの記録なので形式の違いは影響しません）。
    static func dateKey(for date: Date, calendar: Calendar = .current) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d",
                      parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    /// 今日まだ出していなければ `true` です。記録はしません。
    static func shouldShowToday(defaults: UserDefaults = .standard,
                                now: Date = Date(),
                                calendar: Calendar = .current) -> Bool {
        defaults.string(forKey: defaultsKey) != dateKey(for: now, calendar: calendar)
    }

    /// 今日出したものとして記録します。
    static func markShownToday(defaults: UserDefaults = .standard,
                               now: Date = Date(),
                               calendar: Calendar = .current) {
        defaults.set(dateKey(for: now, calendar: calendar), forKey: defaultsKey)
    }

    /// 判定と記録をまとめて行います。出してよければ `true` を返し、
    /// その時点で今日の分として記録済みになります（PC / Android 版と
    /// 同じく、途中で閉じてもその日は出し直しません）。
    @discardableResult
    static func consumeShouldShowToday(defaults: UserDefaults = .standard,
                                       now: Date = Date(),
                                       calendar: Calendar = .current) -> Bool {
        guard shouldShowToday(defaults: defaults, now: now, calendar: calendar) else {
            return false
        }
        markShownToday(defaults: defaults, now: now, calendar: calendar)
        return true
    }
}

/// 起動アニメーションです。PC 版（`styles.css` の `#splash` 一式）と
/// Android 版（`drawSplash`）の演出をそのまま移しています。
///
/// 輪の中から X が滑り出て右へ移り、左に「Parado」が現れて
/// ParadoX のワードマークになります（2.1 秒）。終わりはパッと消さず、
/// 背景ごと 550ms かけてフェードアウトします。タップで飛ばせます
/// （飛ばしたときも同じフェードアウトです）。
///
/// 表示の要否は `SplashDailyGate` で判定してください。本 View は
/// 表示されたら必ず再生し、終わったら `onFinished` を一度だけ呼びます。
/// 親は `onFinished` で本 View を取り除いてください。
/// 「視差効果を減らす」が有効な端末では再生せず、すぐに
/// `onFinished` を呼びます（PC 版の `prefers-reduced-motion`、
/// Android 版のアニメーション無効端末と同じ扱いです）。
struct SplashView: View {
    /// カラーテーマです。X のグラデーションと背景の光に使います。
    let theme: ColorTheme
    /// フェードアウトまで終わったときに一度だけ呼ばれます。
    let onFinished: () -> Void

    init(theme: ColorTheme = .purpleBlue,
         onFinished: @escaping () -> Void) {
        self.theme = theme
        self.onFinished = onFinished
    }

    /// 再生時間です（PC / Android 版とも 2.1 秒）。
    static let playDuration: TimeInterval = 2.1
    /// フェードアウト時間です（PC / Android 版とも 550ms）。
    static let fadeDuration: TimeInterval = 0.55

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var startDate = Date()
    @State private var overallOpacity: Double = 1
    @State private var fading = false
    @State private var finished = false
    @State private var fadeWorkItem: DispatchWorkItem?
    @State private var finishWorkItem: DispatchWorkItem?

    var body: some View {
        TimelineView(.animation) { context in
            content(now: context.date)
        }
        .opacity(overallOpacity)
        .contentShape(Rectangle())
        .onTapGesture { beginFade() }
        .onAppear { scheduleAutoFade() }
        .onDisappear {
            fadeWorkItem?.cancel()
            finishWorkItem?.cancel()
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("ParadoX")
        .accessibilityHint("タップで起動アニメーションを飛ばせます")
    }

    // MARK: - 描画

    private func content(now: Date) -> some View {
        let palette = SplashPalette(theme: theme)
        // 再生位置 0...1 です。フェード中も進み続けます（Android 版と同じ）。
        let t = min(1, max(0, now.timeIntervalSince(startDate) / Self.playDuration))

        return GeometryReader { geometry in
            let width = geometry.size.width
            let height = geometry.size.height
            let textSize = fittedTextSize(containerWidth: width)

            // キーフレームは PC 版 CSS / Android 版 drawSplash と同じ値です。
            let ringAlpha = Self.key(t, [(0, 0), (0.16, 1), (0.42, 1),
                                         (0.68, 0), (1, 0)])
            let ringScale = Self.key(t, [(0, 0.72), (0.16, 1), (0.42, 1.02),
                                         (0.68, 1.28), (1, 1.32)])
            let paradoAlpha = Self.key(t, [(0, 0), (0.46, 0), (0.76, 1), (1, 1)])
            let paradoOffsetX = Self.key(t, [(0, 22), (0.46, 22), (0.76, 0), (1, 0)])
            let xAlpha = Self.key(t, [(0, 0), (0.16, 1), (0.42, 1),
                                      (0.74, 1), (1, 1)])
            let xOffsetX = Self.key(t, [(0, -1.42), (0.16, -1.42), (0.42, -1.42),
                                        (0.74, 0), (1, 0)]) * textSize
            let xScale = Self.key(t, [(0, 0.55), (0.16, 0.7), (0.42, 0.72),
                                      (0.74, 1), (1, 1)])

            ZStack {
                background(palette: palette, width: width, height: height)

                ZStack {
                    // 輪です。X が出ていくにつれて広がりながら消えます。
                    if ringAlpha > 0 {
                        let diameter: CGFloat = 136 * (textSize / 76) * CGFloat(ringScale)
                        Circle()
                            .fill(RadialGradient(
                                colors: [Color.white.opacity(0.28),
                                         palette.accent2.opacity(0.14),
                                         Color.clear],
                                center: UnitPoint(x: 0.36, y: 0.30),
                                startRadius: 0,
                                endRadius: diameter * 0.72))
                            .frame(width: diameter, height: diameter)
                            .opacity(ringAlpha)
                        Circle()
                            .stroke(palette.pale.opacity(0.9), lineWidth: 3)
                            .frame(width: diameter, height: diameter)
                            .shadow(color: palette.accent.opacity(0.75 * ringAlpha),
                                    radius: 21)
                            .opacity(ringAlpha)
                    }

                    // ワードマークです。「Parado」は右から滑り込み、
                    // X は輪の中（中央寄り）から右端の定位置へ移ります。
                    HStack(spacing: 0) {
                        Text("Parado")
                            .tracking(-0.02 * textSize)
                            .foregroundStyle(LinearGradient(
                                stops: [
                                    .init(color: .white, location: 0.1),
                                    .init(color: palette.pale, location: 0.55),
                                    .init(color: palette.pale, location: 1),
                                ],
                                startPoint: UnitPoint(x: 0.5, y: 0),
                                endPoint: UnitPoint(x: 0.45, y: 1)))
                            .opacity(paradoAlpha)
                            .offset(x: paradoOffsetX)
                        Text("X")
                            .tracking(-0.02 * textSize)
                            .foregroundStyle(LinearGradient(
                                stops: [
                                    .init(color: palette.xGradientStart, location: 0),
                                    .init(color: palette.accent, location: 0.5),
                                    .init(color: palette.accent2, location: 1),
                                ],
                                startPoint: .topLeading,
                                endPoint: .bottomTrailing))
                            .opacity(xAlpha)
                            .scaleEffect(xScale)
                            .offset(x: xOffsetX)
                    }
                    .font(.system(size: textSize, weight: .medium))
                    .lineLimit(1)
                    .shadow(color: palette.deep.opacity(0.55), radius: 3, y: 3)
                }
                // 中心は画面の 46% の高さです（PC / Android 版と同じ）。
                .position(x: width / 2, y: height * 0.46)
            }
            .frame(width: width, height: height)
        }
        .ignoresSafeArea()
    }

    /// 深い地色のグラデーションに、中央のアクセントの光を重ねた背景です。
    private func background(palette: SplashPalette,
                            width: CGFloat, height: CGFloat) -> some View {
        ZStack {
            LinearGradient(
                colors: [palette.deep.opacity(0.95), palette.deep.opacity(0.97)],
                startPoint: UnitPoint(x: 0, y: 0),
                endPoint: UnitPoint(x: 0.3, y: 1))
            RadialGradient(
                colors: [palette.accent2.opacity(0.34), Color.clear],
                center: UnitPoint(x: 0.5, y: 0.46),
                startRadius: 0,
                endRadius: max(width, height) * 0.55)
        }
    }

    /// 文字サイズです。画面幅に合わせ、ワードマークが幅の 92% に
    /// 収まるよう実測で縮めます（Android 版 `drawSplash` と同じ考え方です）。
    private func fittedTextSize(containerWidth: CGFloat) -> CGFloat {
        var textSize = min(92, max(44, containerWidth * 0.16))
        let font = UIFont.systemFont(ofSize: textSize, weight: .medium)
        let wordWidth = ("ParadoX" as NSString)
            .size(withAttributes: [.font: font]).width
        if wordWidth > containerWidth * 0.92 {
            textSize *= (containerWidth * 0.92) / wordWidth
        }
        return textSize
    }

    /// キーフレーム補間です。区間内は smoothstep でなめらかにつなぎます
    /// （Android 版 `splashKey` と同じです）。
    private static func key(_ t: Double, _ keys: [(Double, Double)]) -> Double {
        if t <= keys[0].0 { return keys[0].1 }
        for index in 1..<keys.count {
            if t <= keys[index].0 {
                let span = keys[index].0 - keys[index - 1].0
                var progress = span <= 0 ? 1 : (t - keys[index - 1].0) / span
                progress = progress * progress * (3 - 2 * progress)
                return keys[index - 1].1
                    + (keys[index].1 - keys[index - 1].1) * progress
            }
        }
        return keys[keys.count - 1].1
    }

    // MARK: - 終了処理

    private func scheduleAutoFade() {
        if reduceMotion {
            finish()
            return
        }
        startDate = Date()
        let item = DispatchWorkItem { beginFade() }
        fadeWorkItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.playDuration,
                                      execute: item)
    }

    /// フェードアウトを始めます。タップでも再生完了でも同じ消え方です。
    private func beginFade() {
        guard !fading, !finished else { return }
        fading = true
        fadeWorkItem?.cancel()
        withAnimation(.easeInOut(duration: Self.fadeDuration)) {
            overallOpacity = 0
        }
        let item = DispatchWorkItem { finish() }
        finishWorkItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.fadeDuration,
                                      execute: item)
    }

    private func finish() {
        guard !finished else { return }
        finished = true
        onFinished()
    }
}

/// 起動演出用のテーマ色です。Android 版 `COLOR_THEMES`（PC 版
/// `styles.css` のカラーテーマ）と同じ値をテーマごとに持ちます。
private struct SplashPalette {
    let deep: Color
    let accent: Color
    let accent2: Color
    let pale: Color
    /// X のグラデーションの始点です。淡色から始めると白く見えるため、
    /// アクセント寄り（淡色とアクセントの 55% 混合）から始めます。
    let xGradientStart: Color

    init(theme: ColorTheme) {
        let deep: (Double, Double, Double)
        let accent: (Double, Double, Double)
        let accent2: (Double, Double, Double)
        let pale: (Double, Double, Double)
        switch theme {
        case .purpleBlue:
            deep = (0x10, 0x0A, 0x34); accent = (0x8B, 0x5C, 0xF6)
            accent2 = (0x2F, 0x9B, 0xE0); pale = (0xEE, 0xF0, 0xFF)
        case .blueCyan:
            deep = (0x06, 0x1C, 0x3A); accent = (0x25, 0x63, 0xEB)
            accent2 = (0x0E, 0xA5, 0xE9); pale = (0xF0, 0xF9, 0xFF)
        case .greenBlue:
            deep = (0x06, 0x2A, 0x20); accent = (0x10, 0xB9, 0x81)
            accent2 = (0x14, 0xB8, 0xA6); pale = (0xEC, 0xFD, 0xF5)
        case .warm:
            deep = (0x3A, 0x12, 0x0A); accent = (0xEA, 0x58, 0x0C)
            accent2 = (0xDC, 0x26, 0x26); pale = (0xFF, 0xF7, 0xED)
        case .monochrome:
            deep = (0x18, 0x18, 0x1B); accent = (0x52, 0x52, 0x5B)
            accent2 = (0x73, 0x73, 0x73); pale = (0xF5, 0xF5, 0xF5)
        }
        self.deep = Self.color(deep)
        self.accent = Self.color(accent)
        self.accent2 = Self.color(accent2)
        self.pale = Self.color(pale)
        self.xGradientStart = Self.color((
            pale.0 + (accent.0 - pale.0) * 0.55,
            pale.1 + (accent.1 - pale.1) * 0.55,
            pale.2 + (accent.2 - pale.2) * 0.55))
    }

    private static func color(_ rgb: (Double, Double, Double)) -> Color {
        Color(red: rgb.0 / 255, green: rgb.1 / 255, blue: rgb.2 / 255)
    }
}
