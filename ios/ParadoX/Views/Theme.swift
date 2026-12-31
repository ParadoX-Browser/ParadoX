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

/// ホームのタイル色をホスト名から安定して決めます（favicon 色の代わりの簡易版）。
enum TileTint {
    static func color(forHost host: String) -> Color {
        var hash: UInt64 = 0xcbf2_9ce4_8422_2325
        for byte in host.utf8 {
            hash ^= UInt64(byte)
            hash = hash &* 0x0000_0100_0000_01b3
        }
        let hue = Double(hash % 360) / 360.0
        return Color(hue: hue, saturation: 0.55, brightness: 0.75)
    }
}
