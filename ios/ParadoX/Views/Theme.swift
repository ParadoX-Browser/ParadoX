import SwiftUI

/// カラーテーマの色定義です。既定は PC 版と同じ紫〜青です。
extension ColorTheme {
    var gradientColors: [Color] {
        switch self {
        case .purpleBlue:
            return [Color(red: 0.36, green: 0.16, blue: 0.72),
                    Color(red: 0.10, green: 0.32, blue: 0.85)]
        case .blueCyan:
            return [Color(red: 0.05, green: 0.35, blue: 0.85),
                    Color(red: 0.05, green: 0.75, blue: 0.85)]
        case .greenBlue:
            return [Color(red: 0.05, green: 0.65, blue: 0.45),
                    Color(red: 0.08, green: 0.35, blue: 0.80)]
        case .warm:
            return [Color(red: 0.85, green: 0.35, blue: 0.20),
                    Color(red: 0.95, green: 0.65, blue: 0.15)]
        case .monochrome:
            return [Color(red: 0.25, green: 0.25, blue: 0.28),
                    Color(red: 0.55, green: 0.55, blue: 0.60)]
        }
    }

    var accent: Color { gradientColors[0] }

    var backgroundGradient: LinearGradient {
        LinearGradient(colors: gradientColors,
                       startPoint: .topLeading, endPoint: .bottomTrailing)
    }

    /// PC 版壁紙の「深い地色」側です。テーマ色を暗く沈めた色を返します。
    var deepColors: [Color] {
        gradientColors.map { $0.opacity(0.55) }
    }
}

/// PC 版ホームのオーロラ壁紙（深い地色に光のリボンが流れる背景）を
/// SwiftUI で再現した背景です。単色グラデーションだけだった表示を
/// PC 版の見た目へ寄せます。
struct AuroraBackground: View {
    let theme: ColorTheme
    /// シークレットモード用に背景だけを少し暗くします（テーマ色は維持）。
    var dimmed: Bool = false

    var body: some View {
        GeometryReader { geometry in
            let width = geometry.size.width
            let height = geometry.size.height
            ZStack {
                LinearGradient(
                    colors: [theme.deepColors[0], theme.gradientColors[1].opacity(0.8),
                             theme.deepColors[0]],
                    startPoint: .topLeading, endPoint: .bottomTrailing)

                // 斜めに流れる光のリボン（PC 版 #home::before の帯に相当）
                ribbon(color: theme.gradientColors[1], width: width * 1.6,
                       height: height * 0.34, rotation: -24,
                       offset: CGSize(width: -width * 0.18, height: -height * 0.22),
                       opacity: 0.55)
                ribbon(color: theme.gradientColors[0], width: width * 1.7,
                       height: height * 0.30, rotation: -18,
                       offset: CGSize(width: width * 0.22, height: height * 0.05),
                       opacity: 0.50)
                ribbon(color: .white, width: width * 1.5,
                       height: height * 0.16, rotation: -28,
                       offset: CGSize(width: -width * 0.05, height: -height * 0.05),
                       opacity: 0.18)

                // 下部のほのかな発光
                Ellipse()
                    .fill(theme.gradientColors[0].opacity(0.45))
                    .frame(width: width * 1.3, height: height * 0.45)
                    .blur(radius: 60)
                    .offset(y: height * 0.55)

                if dimmed {
                    Color.black.opacity(0.22)
                }
            }
            .frame(width: width, height: height)
            .clipped()
        }
        .ignoresSafeArea()
    }

    private func ribbon(color: Color, width: CGFloat, height: CGFloat,
                        rotation: Double, offset: CGSize, opacity: Double) -> some View {
        Capsule()
            .fill(LinearGradient(
                colors: [.clear, color.opacity(opacity), .clear],
                startPoint: .leading, endPoint: .trailing))
            .frame(width: width, height: height)
            .rotationEffect(.degrees(rotation))
            .blur(radius: 36)
            .offset(offset)
    }
}

extension AppearanceChoice {
    var colorScheme: ColorScheme? {
        switch self {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }
}

/// ホームのタイル色です。PC / Android 版と同じ既知サイト色の表と
/// 紫〜青パレットを使います（色相ハッシュだと Discord や Slack が
/// くすんだ色になってしまうため）。favicon が取れたタイルは
/// サンプリングした色を優先します（BookmarkTile 側）。
enum TileTint {
    private static let siteColors: [(String, (Double, Double, Double))] = [
        ("archlinux", (0x17, 0x93, 0xD1)), ("wikipedia", (0x78, 0x80, 0x91)),
        ("wikimedia", (0x78, 0x80, 0x91)), ("github", (0x6E, 0x76, 0xA0)),
        ("youtube", (0xE6, 0x3C, 0x3C)), ("youtu.be", (0xE6, 0x3C, 0x3C)),
        ("pixiv", (0x00, 0x96, 0xFA)), ("x.com", (0x5A, 0x64, 0x82)),
        ("twitter", (0x5A, 0x64, 0x82)), ("google", (0x42, 0x85, 0xF4)),
        ("amazon", (0xFF, 0x99, 0x00)), ("nicovideo", (0x50, 0x5A, 0x78)),
        ("niconico", (0x50, 0x5A, 0x78)), ("steam", (0x2A, 0x6E, 0xB4)),
        ("line.me", (0x06, 0xC7, 0x55)), ("discord.com", (0x58, 0x65, 0xF2)),
        ("slack.com", (0x61, 0x1F, 0x69)), ("telegram.org", (0x2A, 0xAB, 0xEE)),
        ("whatsapp.com", (0x25, 0xD3, 0x66)), ("instagram.com", (0xD6, 0x29, 0x76)),
    ]
    private static let palette: [(Double, Double, Double)] = [
        (0x8B, 0x5C, 0xF6), (0x3B, 0x82, 0xF6), (0xA8, 0x55, 0xF7),
        (0x63, 0x66, 0xF1), (0x0E, 0xA5, 0xE9), (0xA7, 0x8B, 0xFA),
        (0x60, 0xA5, 0xFA), (0xD9, 0x46, 0xEF),
    ]

    static func color(forHost host: String) -> Color {
        let lowered = host.lowercased()
        for (needle, rgb) in siteColors where lowered.contains(needle) {
            return Color(red: rgb.0 / 255, green: rgb.1 / 255, blue: rgb.2 / 255)
        }
        var hash: UInt64 = 0
        for byte in lowered.utf8 {
            hash = hash &* 31 &+ UInt64(byte)
        }
        let rgb = palette[Int(hash % UInt64(palette.count))]
        return Color(red: rgb.0 / 255, green: rgb.1 / 255, blue: rgb.2 / 255)
    }
}

/// 文字ロゴ「ParadoX」です。X だけ PC / Android 版と同じ
/// グラデーション（淡色→アクセント→空色、165 度）にします。
struct ParadoXWordmark: View {
    var theme: ColorTheme = .purpleBlue
    var fontSize: CGFloat = 36
    var baseColor: Color = .white

    var body: some View {
        HStack(spacing: 0) {
            Text("Parado")
                .foregroundStyle(baseColor)
            Text("X")
                .foregroundStyle(LinearGradient(
                    stops: [
                        .init(color: .white.opacity(0.95), location: 0),
                        .init(color: theme.gradientColors[0], location: 0.55),
                        .init(color: theme.gradientColors[1], location: 1),
                    ],
                    startPoint: UnitPoint(x: 0.25, y: 0),
                    endPoint: UnitPoint(x: 0.75, y: 1)))
        }
        .font(.system(size: fontSize, weight: .semibold))
        .accessibilityLabel("ParadoX")
    }
}
