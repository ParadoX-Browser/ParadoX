import SwiftUI

/// 右からスライドインするパネルです。Android 版の右半分メニュー
/// （`showRightPanel` / `panelShell` / `panelBackground`）に合わせ、
/// 画面右半分を埋め、240ms の減速イージングで出入りします。
/// 左側の角だけ半径 18 で丸め、半透明グラデーションの地に
/// 細い縁取りを付けます。外側（暗幕）タップで閉じます。
/// iOS 標準シートや contextMenu は使いません。
///
/// 使い方は、画面の ZStack に常駐させてバインディングで開閉します。
/// `if` で出し入れすると閉じるアニメーションが途中で消えるため、
/// 条件分岐で囲まないでください。閉じている間は中身を
/// 階層から外すので、開くたびに中身は作り直されます
/// （Android 版が毎回組み立てるのと同じです）。
///
/// ```swift
/// ZStack {
///     browserContent
///     SlideInPanel(isPresented: $showingMenu,
///                  theme: store.colorTheme) {
///         SlideInPanelTileGrid {
///             SlideInPanelTile(systemImage: "gearshape",
///                              title: "設定", theme: store.colorTheme) { ... }
///             // ...
///         }
///     }
/// }
/// ```
///
/// Android 版は閉じるとき即座に消えますが、本 View は開くときと
/// 対称に 240ms で右へ戻ってから消えます。
struct SlideInPanel<Content: View>: View {
    /// 開閉状態です。外側タップで `false` に戻ります。
    @Binding var isPresented: Bool
    /// カラーテーマです。地のグラデーションと文字色に使います。
    let theme: ColorTheme
    /// 画面幅に対するパネルの幅の割合です（既定は右半分です）。
    let widthFraction: CGFloat
    /// 見出しです。`nil` なら見出し行を出しません
    /// （Android 版メニューも見出しなしです）。
    let title: String?
    /// 見出し右端の文字ボタンです（履歴の「削除」など）。
    let actionLabel: String?
    /// 見出し右端ボタンの動作です。
    let action: (() -> Void)?
    /// 中身を縦スクロールさせるかどうかです。
    let scrollable: Bool
    let content: () -> Content

    init(isPresented: Binding<Bool>,
         theme: ColorTheme = .purpleBlue,
         widthFraction: CGFloat = 0.5,
         title: String? = nil,
         actionLabel: String? = nil,
         action: (() -> Void)? = nil,
         scrollable: Bool = true,
         @ViewBuilder content: @escaping () -> Content) {
        self._isPresented = isPresented
        self.theme = theme
        self.widthFraction = widthFraction
        self.title = title
        self.actionLabel = actionLabel
        self.action = action
        self.scrollable = scrollable
        self.content = content
    }

    /// 出入りの時間です（Android 版と同じ 240ms です）。
    static var slideDuration: TimeInterval { 0.24 }

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var mounted = false
    @State private var shown = false
    @State private var unmountWorkItem: DispatchWorkItem?

    var body: some View {
        GeometryReader { geometry in
            let panelWidth = geometry.size.width * widthFraction
            let panelHeight = geometry.size.height
                + geometry.safeAreaInsets.top
                + geometry.safeAreaInsets.bottom
            let palette = PanelPalette(theme: theme, colorScheme: colorScheme)

            ZStack(alignment: .trailing) {
                if mounted {
                    // 暗幕です（Android 版の 0x99000000、160ms フェード）。
                    Color.black
                        .opacity(shown ? 0.6 : 0)
                        .ignoresSafeArea()
                        .onTapGesture { isPresented = false }
                        .animation(reduceMotion
                                   ? nil
                                   : .easeOut(duration: 0.16),
                                   value: shown)
                        .accessibilityLabel("閉じる")
                        .accessibilityAddTraits(.isButton)
                        .accessibilityAction { isPresented = false }

                    panel(palette: palette,
                          safeAreaTop: geometry.safeAreaInsets.top)
                        .frame(width: panelWidth, height: panelHeight)
                        // 安全領域込みの高さで、画面の上下端に揃えます。
                        .offset(x: shown ? 0 : panelWidth,
                                y: (geometry.safeAreaInsets.bottom
                                    - geometry.safeAreaInsets.top) / 2)
                        .animation(reduceMotion
                                   ? nil
                                   : .easeOut(duration: Self.slideDuration),
                                   value: shown)
                }
            }
            .frame(width: geometry.size.width, height: geometry.size.height)
        }
        .onAppear {
            if isPresented { mountAndShow() }
        }
        .onChange(of: isPresented) { _, presented in
            if presented {
                mountAndShow()
            } else {
                hideAndUnmount()
            }
        }
        .onDisappear {
            unmountWorkItem?.cancel()
        }
    }

    private func panel(palette: PanelPalette, safeAreaTop: CGFloat) -> some View {
        // 左側の角だけ半径 18 で丸めます（Android 版と同じです）。
        let shape = UnevenRoundedRectangle(
            topLeadingRadius: 18, bottomLeadingRadius: 18,
            bottomTrailingRadius: 0, topTrailingRadius: 0)

        return VStack(spacing: 0) {
            if let title {
                HStack(alignment: .center, spacing: 0) {
                    Text(title)
                        .font(.system(size: 19, weight: .bold))
                        .foregroundStyle(palette.text)
                        .padding(.leading, 2)
                        .padding(.bottom, 14)
                    Spacer()
                    if let actionLabel, let action {
                        Button(action: action) {
                            Text(actionLabel)
                                .font(.system(size: 16, weight: .bold))
                                .foregroundStyle(palette.accent2)
                                // 当たり判定は 48pt 四方以上、見た目は文字だけです。
                                .frame(minWidth: 56, minHeight: 48)
                                .padding(.bottom, 14)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }

            if scrollable {
                ScrollView {
                    content()
                }
                .scrollIndicators(.hidden)
            } else {
                content()
            }
        }
        .padding(.horizontal, 18)
        .padding(.top, safeAreaTop + 20)
        .padding(.bottom, 16)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(
            shape.fill(LinearGradient(
                colors: [palette.backgroundTop, palette.backgroundBottom],
                startPoint: .topLeading, endPoint: .bottomTrailing)))
        .overlay(
            shape.stroke(palette.text.opacity(0.25), lineWidth: 1))
        // 中身の文字色の既定をパネルの地色に合わせ、
        // 配色そのものも環境経由で渡します（カードや検索欄が
        // 白固定背景＋外観依存の文字色になって読めなくなるのを防ぎます）。
        .foregroundStyle(palette.text)
        .environment(\.panelPalette, palette)
    }

    private func mountAndShow() {
        unmountWorkItem?.cancel()
        mounted = true
        // まず画面外の位置で一度描いてから、次周で滑り込ませます。
        DispatchQueue.main.async {
            shown = true
        }
    }

    private func hideAndUnmount() {
        shown = false
        unmountWorkItem?.cancel()
        let delay = reduceMotion ? 0 : Self.slideDuration
        let item = DispatchWorkItem { mounted = false }
        unmountWorkItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: item)
    }
}

/// 3 列タイルの並びです。Android 版 `menuRow` と同じく、
/// 項目の高さを 72pt に統一し、間隔は 8pt（余白 4pt ずつ）です。
/// 3 列に満たない最後の行も列幅は揃います。
struct SlideInPanelTileGrid<Content: View>: View {
    let content: () -> Content

    init(@ViewBuilder content: @escaping () -> Content) {
        self.content = content
    }

    var body: some View {
        LazyVGrid(
            columns: Array(repeating: GridItem(.flexible(), spacing: 8),
                           count: 3),
            spacing: 8) {
            content()
        }
        .padding(4)
    }
}

/// 3 列タイルメニューの 1 項目です。アイコン（30pt）と小ラベルを
/// 縦に並べ、高さは 72pt、角丸は 12pt です（Android 版 `menuItem`
/// と同じ寸法です）。ラベルが 7 文字以上なら文字を小さくします。
struct SlideInPanelTile: View {
    /// アイコンの種類です。SF Symbol か、文字マーク（「Aあ」など）です。
    enum Icon {
        case systemImage(String)
        case mark(String)
    }

    let icon: Icon
    let title: String
    let theme: ColorTheme
    let isEnabled: Bool
    let action: () -> Void

    init(systemImage: String, title: String,
         theme: ColorTheme = .purpleBlue, isEnabled: Bool = true,
         action: @escaping () -> Void) {
        self.icon = .systemImage(systemImage)
        self.title = title
        self.theme = theme
        self.isEnabled = isEnabled
        self.action = action
    }

    init(mark: String, title: String,
         theme: ColorTheme = .purpleBlue, isEnabled: Bool = true,
         action: @escaping () -> Void) {
        self.icon = .mark(mark)
        self.title = title
        self.theme = theme
        self.isEnabled = isEnabled
        self.action = action
    }

    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let palette = PanelPalette(theme: theme, colorScheme: colorScheme)
        Button(action: action) {
            VStack(spacing: 0) {
                iconView(palette: palette)
                    .frame(height: 30)
                Text(title)
                    .font(.system(size: title.count > 6 ? 9 : 11))
                    .foregroundStyle(palette.muted)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            .padding(.horizontal, 2)
            .padding(.top, 12)
            .padding(.bottom, 10)
            .frame(maxWidth: .infinity)
            .frame(height: 72)
            .background(
                RoundedRectangle(cornerRadius: 12)
                    .fill(palette.tileBackground))
            .contentShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
        .disabled(!isEnabled)
        .opacity(isEnabled ? 1 : 0.45)
        .accessibilityLabel(title)
    }

    @ViewBuilder
    private func iconView(palette: PanelPalette) -> some View {
        switch icon {
        case .systemImage(let name):
            Image(systemName: name)
                .font(.system(size: 24))
                .foregroundStyle(palette.text)
                .frame(width: 30, height: 30)
        case .mark(let mark):
            Text(mark)
                .font(.system(size: 24))
                .foregroundStyle(palette.text)
                .frame(height: 30)
        }
    }
}

/// パネル用のテーマ色です。地色・文字色は Android 版
/// `COLOR_THEMES` と `applyPalette` の値に合わせ、ライト／ダークで
/// 切り替えます。半透明度は地 0.95（0xF2）、タイルはダークで
/// 白 0.2（0x33FFFFFF）、ライトで地色系 0.22 です。
struct PanelPalette {
    let backgroundTop: Color
    let backgroundBottom: Color
    let tileBackground: Color
    let text: Color
    let muted: Color
    let accent2: Color

    init(theme: ColorTheme, colorScheme: ColorScheme) {
        let deep: (Double, Double, Double)
        let deep2: (Double, Double, Double)
        let panel: (Double, Double, Double)
        let accent: (Double, Double, Double)
        let accent2: (Double, Double, Double)
        let pale: (Double, Double, Double)
        switch theme {
        case .purpleBlue:
            deep = (0x10, 0x0A, 0x34); deep2 = (0x1C, 0x13, 0x50)
            panel = (0x34, 0x28, 0x80); accent = (0x8B, 0x5C, 0xF6)
            accent2 = (0x2F, 0x9B, 0xE0); pale = (0xEE, 0xF0, 0xFF)
        case .blueCyan:
            deep = (0x06, 0x1C, 0x3A); deep2 = (0x0A, 0x2A, 0x54)
            panel = (0x12, 0x4E, 0x8A); accent = (0x25, 0x63, 0xEB)
            accent2 = (0x0E, 0xA5, 0xE9); pale = (0xF0, 0xF9, 0xFF)
        case .greenBlue:
            deep = (0x06, 0x2A, 0x20); deep2 = (0x0A, 0x3C, 0x2E)
            panel = (0x12, 0x60, 0x48); accent = (0x10, 0xB9, 0x81)
            accent2 = (0x14, 0xB8, 0xA6); pale = (0xEC, 0xFD, 0xF5)
        case .warm:
            deep = (0x3A, 0x12, 0x0A); deep2 = (0x54, 0x20, 0x0E)
            panel = (0x8A, 0x30, 0x16); accent = (0xEA, 0x58, 0x0C)
            accent2 = (0xDC, 0x26, 0x26); pale = (0xFF, 0xF7, 0xED)
        case .monochrome:
            deep = (0x18, 0x18, 0x1B); deep2 = (0x27, 0x27, 0x2A)
            panel = (0x3F, 0x3F, 0x46); accent = (0x52, 0x52, 0x5B)
            accent2 = (0x73, 0x73, 0x73); pale = (0xF5, 0xF5, 0xF5)
        }
        self.accent2 = Self.color(accent2)
        if colorScheme == .light {
            // ライトでは淡色の地に深色の文字です（Android 版と同じです）。
            backgroundTop = Self.blend(pale, accent2, 0.16).opacity(0.95)
            backgroundBottom = Self.blend(pale, accent, 0.10).opacity(0.95)
            tileBackground = Self.color(panel).opacity(0.22)
            text = Self.color(deep)
            muted = Self.blend(deep, pale, 0.20)
        } else {
            backgroundTop = Self.color(deep2).opacity(0.95)
            backgroundBottom = Self.color(deep).opacity(0.95)
            tileBackground = Color.white.opacity(0.2)
            text = Self.color(pale)
            muted = Self.blend(pale, accent, 0.22)
        }
    }

    private static func color(_ rgb: (Double, Double, Double)) -> Color {
        Color(red: rgb.0 / 255, green: rgb.1 / 255, blue: rgb.2 / 255)
    }

    /// 2 色を ratioB の割合で混ぜます（Android 版 `blend` と同じです）。
    private static func blend(_ a: (Double, Double, Double),
                              _ b: (Double, Double, Double),
                              _ ratioB: Double) -> Color {
        color((a.0 + (b.0 - a.0) * ratioB,
               a.1 + (b.1 - a.1) * ratioB,
               a.2 + (b.2 - a.2) * ratioB))
    }
}

/// スライドインパネルの配色を中身へ渡す環境値です。
/// パネル外（ホームのシート等）で使われた場合は、
/// オーロラ背景に合わせたダーク配色を既定にします。
private struct PanelPaletteKey: EnvironmentKey {
    static let defaultValue = PanelPalette(theme: .purpleBlue,
                                           colorScheme: .dark)
}

extension EnvironmentValues {
    var panelPalette: PanelPalette {
        get { self[PanelPaletteKey.self] }
        set { self[PanelPaletteKey.self] = newValue }
    }
}
