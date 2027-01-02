import SwiftUI

/// 十字ジェスチャーの選択方向です。割り当ては Android 版
/// （`finishCross`）と同じです。
///
/// - 上: 新しいタブ
/// - 左: 書庫へ追加
/// - 右: ブックマーク
/// - 下: タブ削除（誤削除対策のため判定は厳しめです）
/// - 中央: ツリー（そのまま指を離すと成立します）
enum CrossGestureDirection: String, CaseIterable {
    case up
    case left
    case right
    case down
    case center

    /// 十字に表示するラベルです（Android 版と同じ文言です）。
    var label: String {
        switch self {
        case .up: return "新しいタブ"
        case .left: return "書庫へ追加"
        case .right: return "ブックマーク"
        case .down: return "タブ削除"
        case .center: return "ツリー"
        }
    }

    /// 十字に表示する矢印です。中央は矢印ではなくドットを表示します。
    var arrow: String? {
        switch self {
        case .up: return "↑"
        case .left: return "←"
        case .right: return "→"
        case .down: return "↓"
        case .center: return nil
        }
    }
}

/// 十字の選択状態です。斜め帯まで引くと「解除」になります
/// （Android 版の `diagonal` で、離しても何も実行しません）。
enum CrossGestureSelection: Equatable {
    case direction(CrossGestureDirection)
    case diagonal
}

/// 円判定と十字の方向判定です。Android 版（スペース版仕様）の
/// `isCircleDrawn` / `windowLooksLikeLoop` / `crossSelectionAt` を
/// 閾値ごと移しています。単位は pt です（Android の dp と等価に扱います）。
enum CrossGestureDetector {
    /// 軌跡が円らしいかを判定します。
    ///
    /// 形そのものではなく累積回転量で見るため、雑な円・開いた弧・
    /// 尾付きループも通ります。合格条件は、外接 40x40 以上・
    /// 経路長 125 以上・縦横比 0.3〜3.3・累積回転 4.05 rad 以上かつ
    /// 絶対回転の 45% 以上が同方向、です。16 点以上の接尾ウィンドウを
    /// 6 点刻みで試し、どれか合格すれば円とみなします。
    static func isCircleDrawn(points: [CGPoint]) -> Bool {
        let size = points.count
        guard size >= 16 else { return false }
        var start = 0
        while start + 16 <= size {
            if windowLooksLikeLoop(points: points, start: start, end: size) {
                return true
            }
            start += 6
        }
        return windowLooksLikeLoop(points: points,
                                   start: max(0, size - 16), end: size)
    }

    private static func windowLooksLikeLoop(points: [CGPoint],
                                            start: Int, end: Int) -> Bool {
        var minX = CGFloat.greatestFiniteMagnitude
        var maxX = -CGFloat.greatestFiniteMagnitude
        var minY = CGFloat.greatestFiniteMagnitude
        var maxY = -CGFloat.greatestFiniteMagnitude
        var pathLength: CGFloat = 0
        for index in start..<end {
            let point = points[index]
            minX = min(minX, point.x)
            maxX = max(maxX, point.x)
            minY = min(minY, point.y)
            maxY = max(maxY, point.y)
            if index > start {
                let previous = points[index - 1]
                pathLength += hypot(point.x - previous.x, point.y - previous.y)
            }
        }
        let width = maxX - minX
        let height = maxY - minY
        guard width >= 40, height >= 40, pathLength >= 125 else { return false }
        let aspect = width / height
        guard aspect >= 0.3, aspect <= 3.3 else { return false }

        // 11pt 以上離れた点間の進行方向の回転を累積します。
        var signed: Double = 0
        var absolute: Double = 0
        var anchor = points[start]
        var previousHeading: Double?
        for index in (start + 1)..<end {
            let point = points[index]
            guard hypot(point.x - anchor.x, point.y - anchor.y) >= 11 else {
                continue
            }
            let heading = atan2(Double(point.y - anchor.y),
                                Double(point.x - anchor.x))
            if let previous = previousHeading {
                var diff = heading - previous
                while diff > Double.pi { diff -= 2 * Double.pi }
                while diff < -Double.pi { diff += 2 * Double.pi }
                signed += diff
                absolute += abs(diff)
            }
            previousHeading = heading
            anchor = point
        }
        return abs(signed) >= 4.05
            && absolute > 0
            && abs(signed) >= absolute * 0.45
    }

    /// 判定原点からのずれ（dx, dy）で選択方向を決めます。
    ///
    /// 水平寄り（35°以下）は 48pt で左右、垂直寄り（55°以上）は
    /// 上 52pt で成立します。下（タブ削除）は誤削除を避けるため、
    /// ほぼ真下（60°以上）へ 72pt 以上引いたときだけ成立します。
    /// 斜め帯は 96pt で解除、80pt で最寄りの腕へ救済します
    /// （ただし下方向の救済はしません）。
    static func selection(dx: CGFloat, dy: CGFloat) -> CrossGestureSelection {
        let phi: CGFloat = atan2(abs(dy), abs(dx)) * 180 / .pi
        let distance = hypot(dx, dy)
        if phi <= 35 {
            if abs(dx) >= 48 {
                return .direction(dx > 0 ? .right : .left)
            }
            return .direction(.center)
        }
        if phi >= 55 {
            if dy < 0 {
                return abs(dy) >= 52 ? .direction(.up) : .direction(.center)
            }
            if phi >= 60 && dy >= 72 {
                return .direction(.down)
            }
            return .direction(.center)
        }
        // 斜め帯です。解除は狭く遠く（96pt）、80pt で最寄りの腕へ救済します。
        if distance >= 96 { return .diagonal }
        if distance >= 80 {
            if phi <= 40 {
                return .direction(dx > 0 ? .right : .left)
            }
            if phi >= 50 && dy < 0 {
                return .direction(.up)
            }
        }
        return .direction(.center)
    }
}

/// 円ジェスチャーの状態機械です。指の軌跡を受け取り、円が成立したら
/// 十字表示へ移り、離した時点で選択結果を返します。
/// 描いている間の軌跡線は出しません（Android 版の指定と同じです）。
private struct CrossGestureTracker {
    /// 円判定用の軌跡点です（4pt 超移動ごとに記録、最大 240 点）。
    private(set) var points: [CGPoint] = []
    /// 十字が出ているかどうかです。
    private(set) var isActive = false
    /// 現在の選択状態です。
    private(set) var selection: CrossGestureSelection = .direction(.center)
    /// 下部バー上など、判定対象外の場所から始まった指かどうかです。
    private var ignored = false
    private var activeAt: Date?
    private var anchor: CGPoint = .zero

    /// 指が触れている最中かどうかです。
    var isTracking: Bool { isActive || ignored || !points.isEmpty }

    /// 成立後、判定原点が指に追従する時間です（描き終わりの弧で
    /// 誤選択しないための 120ms です）。
    private static let anchorFollowDuration: TimeInterval = 0.12

    mutating func handleChanged(location: CGPoint, viewSize: CGSize,
                                isEnabled: Bool, now: Date = Date()) {
        guard isEnabled else { return }
        if isActive {
            if let activeAt,
               now.timeIntervalSince(activeAt) < Self.anchorFollowDuration {
                anchor = location
                selection = .direction(.center)
            } else {
                selection = CrossGestureDetector.selection(
                    dx: location.x - anchor.x, dy: location.y - anchor.y)
            }
            return
        }
        if ignored { return }
        if points.isEmpty {
            // 下部バー（下端 64pt）から始まった指は判定しません
            // （Android 版と同じ除外です）。
            if location.y >= viewSize.height - 64 {
                ignored = true
                return
            }
            points.append(location)
            return
        }
        guard let last = points.last,
              hypot(location.x - last.x, location.y - last.y) > 4 else {
            return
        }
        points.append(location)
        while points.count > 240 { points.removeFirst() }
        if CrossGestureDetector.isCircleDrawn(points: points) {
            isActive = true
            activeAt = now
            anchor = location
            selection = .direction(.center)
            points.removeAll()
        }
    }

    /// 指を離したときの結果です。円が成立していなければ `nil`、
    /// 斜め解除なら `.diagonal`、それ以外は選択方向を返します。
    mutating func handleEnded(location: CGPoint,
                              now: Date = Date()) -> CrossGestureSelection? {
        defer { reset() }
        guard isActive else { return nil }
        // 離す瞬間も実際の指位置から再計算します。
        if let activeAt,
           now.timeIntervalSince(activeAt) >= Self.anchorFollowDuration {
            return CrossGestureDetector.selection(
                dx: location.x - anchor.x, dy: location.y - anchor.y)
        }
        return .direction(.center)
    }

    mutating func reset() {
        points.removeAll()
        isActive = false
        ignored = false
        activeAt = nil
        selection = .direction(.center)
    }
}

/// 円描きジェスチャーと十字表示を、既存の View に重ねる修飾子です。
///
/// ページの上で指で円を描くと、画面下部中央に大きな十字が現れます。
/// そのまま上下左右へ引いて離すと方向が決まり、引かずに離すと
/// 中央（ツリー）です。斜め遠くへ引いて離すと解除になります。
/// 描いている間の軌跡線は出しません。
///
/// ```swift
/// content
///     .crossGesture(theme: store.colorTheme) { direction in
///         // direction ごとに新しいタブ／書庫へ追加などを実行します
///     }
/// ```
///
/// 注意です。判定面の大きさを知るために GeometryReader を使うため、
/// 付けた View は親いっぱいに広がります。ブラウザ画面全体のような
/// 全画面の View に付けてください。また SwiftUI の
/// `simultaneousGesture` で受けるため、WKWebView 上でスクロールや
/// リンク操作と競合しないかは実機未検証です。
/// 円を描く間のページスクロール巻き戻し（Android 版にあります）も
/// 本修飾子では行いません。
struct CrossGestureModifier: ViewModifier {
    /// カラーテーマです。十字の点灯色と背後の円盤に使います。
    let theme: ColorTheme
    /// `false` の間は円判定をしません（オーバーレイ表示中など）。
    let isEnabled: Bool
    /// 方向が決まって指を離したときに呼ばれます。
    let onSelect: (CrossGestureDirection) -> Void
    /// 斜め解除で離したときに呼ばれます（任意です）。
    let onCancel: (() -> Void)?

    @State private var tracker = CrossGestureTracker()

    func body(content: Content) -> some View {
        GeometryReader { geometry in
            content
                .frame(width: geometry.size.width, height: geometry.size.height)
                .overlay {
                    if tracker.isActive {
                        CrossGestureOverlay(theme: theme,
                                            selection: tracker.selection)
                    }
                }
                .simultaneousGesture(
                    DragGesture(minimumDistance: 0, coordinateSpace: .local)
                        .onChanged { value in
                            tracker.handleChanged(location: value.location,
                                                  viewSize: geometry.size,
                                                  isEnabled: isEnabled)
                        }
                        .onEnded { value in
                            guard let result = tracker.handleEnded(
                                location: value.location) else { return }
                            switch result {
                            case .direction(let direction):
                                onSelect(direction)
                            case .diagonal:
                                onCancel?()
                            }
                        })
        }
    }
}

extension View {
    /// 円描きジェスチャー（十字）を付けます。詳細は
    /// `CrossGestureModifier` の説明をご覧ください。
    func crossGesture(theme: ColorTheme = .purpleBlue,
                      isEnabled: Bool = true,
                      onCancel: (() -> Void)? = nil,
                      onSelect: @escaping (CrossGestureDirection) -> Void)
        -> some View {
        modifier(CrossGestureModifier(theme: theme, isEnabled: isEnabled,
                                      onSelect: onSelect, onCancel: onCancel))
    }
}

/// 円描きジェスチャーの単体 View です。透明な判定面として
/// ZStack に重ねて使えます。
///
/// 注意です。本 View の判定面は下の View へのタッチを遮ります。
/// ブラウザ画面全体へ付ける場合は、下の操作と両立する
/// `View.crossGesture(theme:isEnabled:onCancel:onSelect:)` を
/// お使いください。本 View は判定面を限定できる場所向けです。
struct CrossGestureView: View {
    let theme: ColorTheme
    let isEnabled: Bool
    let onSelect: (CrossGestureDirection) -> Void
    let onCancel: (() -> Void)?

    init(theme: ColorTheme = .purpleBlue,
         isEnabled: Bool = true,
         onCancel: (() -> Void)? = nil,
         onSelect: @escaping (CrossGestureDirection) -> Void) {
        self.theme = theme
        self.isEnabled = isEnabled
        self.onSelect = onSelect
        self.onCancel = onCancel
    }

    var body: some View {
        Color.clear
            .contentShape(Rectangle())
            .crossGesture(theme: theme, isEnabled: isEnabled,
                          onCancel: onCancel, onSelect: onSelect)
    }
}

/// 十字そのものの表示です。画面下部中央固定、幅は画面の 90% と
/// 344pt の小さい方、3x3・セル高 96pt・間隔 8pt、背後に
/// 330pt の放射円盤を置きます（Android 版 `showCross` と同じ寸法です）。
/// 判定原点は指の位置で、見た目の中心とは一致しません。
private struct CrossGestureOverlay: View {
    let theme: ColorTheme
    let selection: CrossGestureSelection

    @State private var appeared = false

    var body: some View {
        let palette = CrossPalette(theme: theme)
        GeometryReader { geometry in
            let crossWidth = min(geometry.size.width * 0.9, 344)
            let cellWidth = (crossWidth - 16) / 3

            ZStack(alignment: .bottom) {
                // 背後の放射円盤です。
                Circle()
                    .fill(RadialGradient(
                        colors: [palette.disc.opacity(0.55), Color.clear],
                        center: .center, startRadius: 0, endRadius: 165))
                    .frame(width: 330, height: 330)
                    .padding(.bottom, 70)

                VStack(spacing: 8) {
                    HStack(spacing: 8) {
                        spacerCell(width: cellWidth)
                        arm(.up, palette: palette, width: cellWidth)
                        spacerCell(width: cellWidth)
                    }
                    HStack(spacing: 8) {
                        arm(.left, palette: palette, width: cellWidth)
                        arm(.center, palette: palette, width: cellWidth)
                        arm(.right, palette: palette, width: cellWidth)
                    }
                    HStack(spacing: 8) {
                        spacerCell(width: cellWidth)
                        arm(.down, palette: palette, width: cellWidth)
                        spacerCell(width: cellWidth)
                    }
                }
                .frame(width: crossWidth)
                .padding(.bottom, 96)
                // 0.3 秒のオーバーシュート付きポップです
                // （Android 版は OvershootInterpolator 1.2 です）。
                .scaleEffect(appeared ? 1 : 0.84)
                .offset(y: appeared ? 0 : 22)
            }
            .frame(width: geometry.size.width, height: geometry.size.height)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onAppear {
            withAnimation(.spring(response: 0.3, dampingFraction: 0.6)) {
                appeared = true
            }
        }
    }

    private func spacerCell(width: CGFloat) -> some View {
        Color.clear.frame(width: width, height: 96)
    }

    private func arm(_ direction: CrossGestureDirection,
                     palette: CrossPalette, width: CGFloat) -> some View {
        let isCenter = direction == .center
        let isCancel = isCenter && selection == .diagonal
        let isLit = isCenter
            ? selection == .direction(.center) || isCancel
            : selection == .direction(direction)

        return VStack(spacing: 0) {
            if let arrow = direction.arrow {
                Text(arrow)
                    .font(.system(size: 22))
                    .foregroundStyle(isLit ? Color.white : palette.accent2)
                    .frame(width: 44, height: 44)
                    .background(
                        Circle().fill(isLit
                                      ? Color.white.opacity(0.25)
                                      : palette.accent2.opacity(0.18)))
            } else {
                // 中央の発光ドットです。
                Circle()
                    .fill(isLit && !isCancel ? Color.white : palette.accent2)
                    .frame(width: 10, height: 10)
                    .padding(.bottom, 6)
                    .frame(height: 44)
            }
            Text(isCancel ? "解除" : direction.label)
                .font(.system(size: 13, weight: .bold))
                .foregroundStyle(labelColor(isLit: isLit, isCancel: isCancel))
                .padding(.top, 4)
        }
        .frame(width: width, height: 96)
        .background(
            RoundedRectangle(cornerRadius: isCenter ? 48 : 30)
                .fill(armGradient(isLit: isLit, isCenter: isCenter,
                                  isCancel: isCancel, palette: palette)))
        .overlay(
            RoundedRectangle(cornerRadius: isCenter ? 48 : 30)
                .stroke(Color.white.opacity(isLit ? 0.4 : 0.16), lineWidth: 1))
        .scaleEffect(isLit ? 1.09 : 1)
        .animation(.easeInOut(duration: 0.1), value: selection)
    }

    private func armGradient(isLit: Bool, isCenter: Bool, isCancel: Bool,
                             palette: CrossPalette) -> LinearGradient {
        let colors: [Color]
        if isCancel {
            // 解除は橙です（Android 版と同じです）。
            colors = [Color(red: 1, green: 0.63, blue: 0.48),
                      Color(red: 0.95, green: 0.46, blue: 0.25)]
        } else if isLit && isCenter {
            colors = [palette.accent, palette.accent2]
        } else if isLit {
            colors = [palette.accent2, palette.accent]
        } else {
            colors = [palette.deep2.opacity(0.9), palette.deep.opacity(0.9)]
        }
        return LinearGradient(colors: colors,
                              startPoint: .topLeading,
                              endPoint: .bottomTrailing)
    }

    private func labelColor(isLit: Bool, isCancel: Bool) -> Color {
        if isCancel {
            return Color(red: 0.29, green: 0.14, blue: 0.06)
        }
        return .white
    }
}

/// 十字用のテーマ色です。Android 版は点灯色が固定のティール／紫ですが、
/// iOS 版ではテーマ色を受け取る形にしています。地色は Android 版
/// `COLOR_THEMES` の deep / deep2 と同じ値です。
private struct CrossPalette {
    let deep: Color
    let deep2: Color
    let accent: Color
    let accent2: Color
    /// 背後の円盤の色です（Android 版は紫 0x241B5A 固定です）。
    let disc: Color

    init(theme: ColorTheme) {
        switch theme {
        case .purpleBlue:
            deep = Self.rgb(0x10, 0x0A, 0x34); deep2 = Self.rgb(0x1C, 0x13, 0x50)
            accent = Self.rgb(0x8B, 0x5C, 0xF6); accent2 = Self.rgb(0x2F, 0x9B, 0xE0)
            disc = Self.rgb(0x24, 0x1B, 0x5A)
        case .blueCyan:
            deep = Self.rgb(0x06, 0x1C, 0x3A); deep2 = Self.rgb(0x0A, 0x2A, 0x54)
            accent = Self.rgb(0x25, 0x63, 0xEB); accent2 = Self.rgb(0x0E, 0xA5, 0xE9)
            disc = deep2
        case .greenBlue:
            deep = Self.rgb(0x06, 0x2A, 0x20); deep2 = Self.rgb(0x0A, 0x3C, 0x2E)
            accent = Self.rgb(0x10, 0xB9, 0x81); accent2 = Self.rgb(0x14, 0xB8, 0xA6)
            disc = deep2
        case .warm:
            deep = Self.rgb(0x3A, 0x12, 0x0A); deep2 = Self.rgb(0x54, 0x20, 0x0E)
            accent = Self.rgb(0xEA, 0x58, 0x0C); accent2 = Self.rgb(0xDC, 0x26, 0x26)
            disc = deep2
        case .monochrome:
            deep = Self.rgb(0x18, 0x18, 0x1B); deep2 = Self.rgb(0x27, 0x27, 0x2A)
            accent = Self.rgb(0x52, 0x52, 0x5B); accent2 = Self.rgb(0x73, 0x73, 0x73)
            disc = deep2
        }
    }

    private static func rgb(_ red: Double, _ green: Double,
                            _ blue: Double) -> Color {
        Color(red: red / 255, green: green / 255, blue: blue / 255)
    }
}
