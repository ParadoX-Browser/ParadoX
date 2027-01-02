import SwiftUI
import UIKit

/// ホーム画面です。角ばった半透明タイルのブックマークを並べます。
/// タイルの比率・角丸は PC 版（150×110・角丸 6px）に寄せています。
struct HomeView: View {
    @EnvironmentObject private var store: BrowserStore
    let tab: BrowserTab
    @State private var showingAddBookmark = false
    @State private var newBookmarkTitle = ""
    @State private var newBookmarkURL = ""
    @State private var deletingBookmark: Bookmark?
    @State private var showingAddChoice = false
    @State private var showingWidgetPicker = false
    @State private var editingWidget: HomeWidget?

    /// タイルは横3列です。ウィジェットの2列幅はこの中で成立させます。
    private enum TileItem: Identifiable {
        case add
        case widget(HomeWidget)
        case bookmark(Bookmark)
        var id: String {
            switch self {
            case .add: return "add"
            case .widget(let widget): return "widget-\(widget.id)"
            case .bookmark(let bookmark): return "bookmark-\(bookmark.id)"
            }
        }
        var columnSpan: Int {
            switch self {
            case .widget(let widget):
                return widget.size.hasPrefix("2") ? 2 : 1
            default:
                return 1
            }
        }
        var rowSpan: Int {
            switch self {
            case .widget(let widget):
                return widget.size.hasSuffix("x2") ? 2 : 1
            default:
                return 1
            }
        }
    }

    /// 3列グリッドへ詰めた配置です（PC 版 CSS grid と同じ
    /// 先頭から空きマスへ入れる詰め方。2x2 は2列×2行を占めます）。
    private struct PlacedTile: Identifiable {
        let item: TileItem
        let column: Int
        let row: Int
        var id: String { item.id }
    }

    private var placedTiles: (tiles: [PlacedTile], rows: Int) {
        var items: [TileItem] = [.add]
        items += store.homeWidgets.map(TileItem.widget)
        items += store.bookmarks.map(TileItem.bookmark)
        var occupied: Set<String> = []
        var placed: [PlacedTile] = []
        var maxRow = 0
        for item in items {
            var row = 0
            search: while true {
                for column in 0...(3 - item.columnSpan) {
                    let cells = (0..<item.rowSpan).flatMap { dr in
                        (0..<item.columnSpan).map { dc in
                            "\(row + dr)-\(column + dc)"
                        }
                    }
                    if cells.allSatisfy({ !occupied.contains($0) }) {
                        occupied.formUnion(cells)
                        placed.append(PlacedTile(item: item,
                                                 column: column, row: row))
                        maxRow = max(maxRow, row + item.rowSpan)
                        break search
                    }
                }
                row += 1
            }
        }
        return (placed, maxRow)
    }

    /// グリッド全体の高さです（GeometryReader は中身から
    /// 高さを決められないため、画面幅から先に計算します）。
    private var tileGridHeight: CGFloat {
        let width = UIScreen.main.bounds.width - 32
        let cellWidth = (width - 20) / 3
        let cellHeight = cellWidth * 110 / 150
        let rows = placedTiles.rows
        return CGFloat(rows) * cellHeight + CGFloat(max(rows - 1, 0)) * 10
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 10) {
                VStack(spacing: 6) {
                    Image("Logo")
                        .resizable()
                        .scaledToFit()
                        .frame(width: 84, height: 84)
                        .shadow(color: .black.opacity(0.35), radius: 14, y: 8)
                    ParadoXWordmark(theme: store.colorTheme, fontSize: 36)
                        .shadow(color: .black.opacity(0.3), radius: 6, y: 3)
                    Text("\(tab.mode.title)モード")
                        .font(.subheadline)
                        .foregroundStyle(.white.opacity(0.85))
                }
                .padding(.top, 10)

                // タイルは3列グリッドのマス目どおりに置きます。
                // 2x2 ウィジェットの横でも＋タイルが浮かず、
                // 行の高さはマス（150:110）で揃います。
                GeometryReader { geometry in
                    let spacing: CGFloat = 10
                    let cellWidth = (geometry.size.width - spacing * 2) / 3
                    let cellHeight = cellWidth * 110 / 150
                    let layout = placedTiles
                    ZStack(alignment: .topLeading) {
                        ForEach(layout.tiles) { placed in
                            tileView(placed.item)
                                .frame(
                                    width: cellWidth * CGFloat(placed.item.columnSpan)
                                        + spacing * CGFloat(placed.item.columnSpan - 1),
                                    height: cellHeight * CGFloat(placed.item.rowSpan)
                                        + spacing * CGFloat(placed.item.rowSpan - 1))
                                // 中身の最小高さがマスを超えても
                                // 下の行へはみ出して重ならないよう、
                                // タイル境界で切ります。
                                .clipShape(RoundedRectangle(cornerRadius: 6))
                                .offset(
                                    x: CGFloat(placed.column) * (cellWidth + spacing),
                                    y: CGFloat(placed.row) * (cellHeight + spacing))
                        }
                    }
                    .frame(width: geometry.size.width,
                           height: CGFloat(layout.rows) * cellHeight
                               + CGFloat(max(layout.rows - 1, 0)) * spacing,
                           alignment: .topLeading)
                }
                .frame(height: tileGridHeight)
                .padding(.horizontal)
            }
            .padding(.bottom, 24)
        }
        // 端から端まで大きく横スワイプしたらモードを切り替えます
        // （左スワイプで次のモード、右スワイプで前のモード。
        // シークレット・通常・一時 の端で止まり、循環はしません）。
        // タイルのタップや縦スクロールと喧嘩しないよう、
        // 画面幅の半分以上の横移動でだけ判定します。
        .simultaneousGesture(
            DragGesture(minimumDistance: 80)
                .onEnded { value in
                    let width = UIScreen.main.bounds.width
                    let dx = value.translation.width
                    let dy = value.translation.height
                    guard abs(dx) > width * 0.5,
                          abs(dx) > abs(dy) * 2.5 else { return }
                    let modes = BrowserMode.allCases
                    guard let index = modes.firstIndex(
                        of: store.activeMode) else { return }
                    let next = dx < 0 ? index + 1 : index - 1
                    guard modes.indices.contains(next) else { return }
                    withAnimation(.easeInOut(duration: 0.1)) {
                        store.switchMode(modes[next])
                    }
                })
        .confirmationDialog("タイルを削除しますか？",
                            isPresented: Binding(
                                get: { deletingBookmark != nil },
                                set: { if !$0 { deletingBookmark = nil } }),
                            titleVisibility: .visible) {
            Button("削除", role: .destructive) {
                if let deletingBookmark { store.deleteBookmark(deletingBookmark) }
                deletingBookmark = nil
            }
            Button("やめる", role: .cancel) { deletingBookmark = nil }
        }
                .confirmationDialog("追加", isPresented: $showingAddChoice,
                            titleVisibility: .hidden) {
            Button("ブックマーク") { showingAddBookmark = true }
            Button("ウィジェット") { showingWidgetPicker = true }
            Button("やめる", role: .cancel) {}
        }
        .sheet(isPresented: $showingWidgetPicker) {
            // シートはスライドインパネルの配色環境の外なので、
            // オーロラ地に合わせたダーク配色を明示して渡します
            // （渡さないと白地に白文字のように読めなくなります）。
            let palette = PanelPalette(theme: store.colorTheme,
                                       colorScheme: .dark)
            ZStack {
                AuroraBackground(theme: store.colorTheme,
                                 dimmed: store.activeMode == .secret)
                WidgetPickerPanel { showingWidgetPicker = false }
                    .foregroundStyle(palette.text)
                    .environment(\.panelPalette, palette)
                    .environment(\.colorScheme, .dark)
            }
        }
        .confirmationDialog("ウィジェット", isPresented: Binding(
            get: { editingWidget != nil },
            set: { if !$0 { editingWidget = nil } }),
            titleVisibility: .hidden) {
            if editingWidget?.type == "clock" {
                Button(editingWidget?.config["display"] == "analog"
                       ? "デジタル表示" : "アナログ表示") {
                    if let editingWidget {
                        store.updateHomeWidgetConfig(
                            editingWidget, key: "display",
                            value: editingWidget.config["display"] == "analog"
                                ? "digital" : "analog")
                    }
                    editingWidget = nil
                }
            }
            ForEach(["1x1", "2x1", "1x2", "2x2"], id: \.self) { size in
                Button("大きさ \(size)") {
                    if let editingWidget {
                        store.resizeHomeWidget(editingWidget, size: size)
                    }
                    editingWidget = nil
                }
            }
            Button("削除", role: .destructive) {
                if let editingWidget { store.deleteHomeWidget(editingWidget) }
                editingWidget = nil
            }
            Button("やめる", role: .cancel) { editingWidget = nil }
        }
        .alert("ブックマークを追加", isPresented: $showingAddBookmark) {
            TextField("名前", text: $newBookmarkTitle)
            TextField("URL", text: $newBookmarkURL)
                .keyboardType(.URL)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
            Button("追加") {
                if let url = AddressInput.resolve(newBookmarkURL) {
                    store.addBookmark(title: newBookmarkTitle, urlString: url.absoluteString)
                }
                newBookmarkTitle = ""
                newBookmarkURL = ""
            }
            Button("やめる", role: .cancel) {
                newBookmarkTitle = ""
                newBookmarkURL = ""
            }
        }
    }

    @ViewBuilder
    private func tileView(_ item: TileItem) -> some View {
        switch item {
        case .add:
            addTile
        case .widget(let widget):
            HomeWidgetTile(widget: widget, tab: tab)
                .onLongPressGesture { editingWidget = widget }
        case .bookmark(let bookmark):
            BookmarkTile(bookmark: bookmark,
                         allowFaviconFetch: tab.mode.keepsPersistentTraces) {
                store.open(urlString: bookmark.urlString, in: tab)
            }
            .onLongPressGesture { deletingBookmark = bookmark }
        }
    }

    private var addTile: some View {
        Button {
            showingAddChoice = true
        } label: {
            ZStack {
                // プラス記号だけでなくタイル全体が当たり判定になるよう、
                // 透明な面をタイル全面に敷きます。
                RoundedRectangle(cornerRadius: 6)
                    .fill(Color.white.opacity(0.08))
                RoundedRectangle(cornerRadius: 6)
                    .strokeBorder(style: StrokeStyle(lineWidth: 1.5, dash: [6, 4]))
                    .foregroundStyle(.white.opacity(0.7))
                Image(systemName: "plus")
                    .font(.title2)
                    .foregroundStyle(.white.opacity(0.9))
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("ブックマークを追加")
    }
}

private struct BookmarkTile: View {
    let bookmark: Bookmark
    let allowFaviconFetch: Bool
    let action: () -> Void
    @State private var favicon: UIImage?
    @State private var faviconColor: Color?

    /// favicon から採れた色を優先し、取れなければ既知サイト色／
    /// パレット色を使います（灰色一色にはしません）。
    private var tint: Color {
        faviconColor ?? TileTint.color(forHost: bookmark.host)
    }

    var body: some View {
        Button(action: action) {
            ZStack(alignment: .bottomLeading) {
                // PC 版 tileBackground と同じ、薄い白膜＋サイト色の
                // グラデーションです。マテリアル地だと灰色に
                // くすんでしまうため使いません。
                RoundedRectangle(cornerRadius: 6)
                    .fill(LinearGradient(
                        colors: [tint.opacity(0.62), tint.opacity(0.42)],
                        startPoint: .topLeading, endPoint: .bottomTrailing))
                RoundedRectangle(cornerRadius: 6)
                    .fill(LinearGradient(
                        colors: [.white.opacity(0.30), .white.opacity(0.05),
                                 .clear],
                        startPoint: .topLeading, endPoint: .bottomTrailing))
                RoundedRectangle(cornerRadius: 6)
                    .strokeBorder(.white.opacity(0.35), lineWidth: 1)

                // マスの高さ（150:110 で約80〜86pt）に収まるよう
                // 中身を詰めます。ここがマスより高いとタイルが
                // 下の行へはみ出して重なってしまいます。
                VStack(alignment: .leading, spacing: 3) {
                    if let favicon {
                        Image(uiImage: favicon)
                            .resizable()
                            .frame(width: 20, height: 20)
                            .clipShape(RoundedRectangle(cornerRadius: 5))
                    } else {
                        Text(String(bookmark.title.prefix(1)))
                            .font(.footnote.bold())
                            .foregroundStyle(.white)
                            .frame(width: 20, height: 20)
                            .background(.white.opacity(0.25),
                                        in: RoundedRectangle(cornerRadius: 5))
                    }
                    Spacer(minLength: 0)
                    Text(bookmark.title)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.white)
                        .shadow(color: .black.opacity(0.35), radius: 2, y: 1)
                        .lineLimit(1)
                    Text(bookmark.host)
                        .font(.caption2)
                        .foregroundStyle(.white.opacity(0.85))
                        .shadow(color: .black.opacity(0.35), radius: 2, y: 1)
                        .lineLimit(1)
                }
                .padding(7)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .buttonStyle(.plain)
        .task(id: bookmark.host) {
            favicon = await FaviconLoader.shared.image(
                forHost: bookmark.host, allowFetch: allowFaviconFetch)
            if let favicon {
                faviconColor = Self.dominantColor(of: favicon)
            }
        }
    }

    /// favicon の代表色を採ります。彩度の高い画素だけを平均し、
    /// 白・黒・灰色ばかりのアイコンでは nil（既定色）に戻します。
    private static func dominantColor(of image: UIImage) -> Color? {
        guard let cgImage = image.cgImage else { return nil }
        let side = 16
        var pixels = [UInt8](repeating: 0, count: side * side * 4)
        guard let context = CGContext(
            data: &pixels, width: side, height: side,
            bitsPerComponent: 8, bytesPerRow: side * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return nil }
        context.draw(cgImage, in: CGRect(x: 0, y: 0,
                                         width: side, height: side))
        var r = 0.0, g = 0.0, b = 0.0, weight = 0.0
        for index in stride(from: 0, to: pixels.count, by: 4) {
            let alpha = Double(pixels[index + 3]) / 255
            guard alpha > 0.5 else { continue }
            let pr = Double(pixels[index]) / 255 / alpha
            let pg = Double(pixels[index + 1]) / 255 / alpha
            let pb = Double(pixels[index + 2]) / 255 / alpha
            let saturation = max(pr, pg, pb) - min(pr, pg, pb)
            guard saturation > 0.18 else { continue }
            let w = saturation * alpha
            r += pr * w; g += pg * w; b += pb * w; weight += w
        }
        guard weight > 0.5 else { return nil }
        return Color(red: r / weight, green: g / weight, blue: b / weight)
    }
}

/// ホームのウィジェットタイルです。内蔵9種を表示します。
/// 中身は PC 版と同じく中央に置き、タイルの大きさに合わせて
/// 文字・盤面を拡大します（2x2 でも左上に寄って空きません）。
private struct HomeWidgetTile: View {
    @EnvironmentObject private var store: BrowserStore
    let widget: HomeWidget
    let tab: BrowserTab
    @State private var now = Date()
    @State private var searchText = ""
    private let timer = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    var body: some View {
        GeometryReader { geometry in
            ZStack {
                RoundedRectangle(cornerRadius: 6)
                    .fill(LinearGradient(
                        colors: [.white.opacity(0.26), .white.opacity(0.08)],
                        startPoint: .topLeading, endPoint: .bottomTrailing))
                RoundedRectangle(cornerRadius: 6)
                    .fill(LinearGradient(
                        colors: [store.colorTheme.gradientColors[0].opacity(0.42),
                                 store.colorTheme.gradientColors[1].opacity(0.34)],
                        startPoint: .topLeading, endPoint: .bottomTrailing))
                RoundedRectangle(cornerRadius: 6)
                    .strokeBorder(.white.opacity(0.35), lineWidth: 1)

                content(size: geometry.size)
                    .padding(10)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)

                Text(WidgetCatalog.label(type: widget.type))
                    .font(.caption2.bold())
                    .foregroundStyle(.white.opacity(0.75))
                    .frame(maxWidth: .infinity, maxHeight: .infinity,
                           alignment: .topLeading)
                    .padding(8)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onReceive(timer) { now = $0 }
    }

    @ViewBuilder
    private func content(size: CGSize) -> some View {
        let unit = min(size.width, size.height)
        switch widget.type {
        case "clock":
            if widget.config["display"] == "analog"
                || widget.config["analog"] == "true" {
                HStack(spacing: 10) {
                    AnalogClockFace(now: now)
                        .frame(width: max(unit - 24, 40),
                               height: max(unit - 24, 40))
                    if size.width > size.height * 1.4 {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(now.formatted(date: .omitted,
                                               time: .shortened))
                                .font(.system(size: unit * 0.22,
                                              weight: .light))
                                .foregroundStyle(.white)
                            Text(dateText)
                                .font(.caption)
                                .foregroundStyle(.white.opacity(0.85))
                        }
                    }
                }
            } else {
                VStack(spacing: 2) {
                    Text(now.formatted(date: .omitted, time: .shortened))
                        .font(.system(size: max(unit * 0.34, 20),
                                      weight: .light))
                        .foregroundStyle(.white)
                        .lineLimit(1)
                        .minimumScaleFactor(0.5)
                    Text(dateText)
                        .font(.system(size: max(unit * 0.13, 11)))
                        .foregroundStyle(.white.opacity(0.9))
                        .lineLimit(1)
                }
            }
        case "calendar":
            VStack(spacing: 0) {
                Text(now.formatted(.dateTime.month().weekday()))
                    .font(.system(size: max(unit * 0.14, 11), weight: .semibold))
                    .foregroundStyle(.white.opacity(0.9))
                Text(now.formatted(.dateTime.day()))
                    .font(.system(size: max(unit * 0.42, 24), weight: .light))
                    .foregroundStyle(.white)
                Text(now.formatted(.dateTime.year()))
                    .font(.caption)
                    .foregroundStyle(.white.opacity(0.8))
            }
        case "memo":
            Text(widget.config["text"].flatMap { $0.isEmpty ? nil : $0 }
                 ?? "メモ")
                .font(.subheadline).foregroundStyle(.white)
                .frame(maxWidth: .infinity, maxHeight: .infinity,
                       alignment: .topLeading)
                .padding(.top, 14)
        case "todo":
            VStack(spacing: 4) {
                Image(systemName: "checklist")
                    .font(.system(size: max(unit * 0.3, 18)))
                    .foregroundStyle(.white)
                Text("今日の予定")
                    .font(.subheadline).foregroundStyle(.white)
            }
        case "stopwatch":
            VStack(spacing: 2) {
                Text("00:00")
                    .font(.system(size: max(unit * 0.3, 18), weight: .light,
                                  design: .monospaced))
                    .foregroundStyle(.white)
                Text("ストップウォッチ")
                    .font(.caption).foregroundStyle(.white.opacity(0.85))
            }
        case "timer":
            VStack(spacing: 2) {
                Text("5:00")
                    .font(.system(size: max(unit * 0.3, 18), weight: .light,
                                  design: .monospaced))
                    .foregroundStyle(.white)
                Text("タイマー")
                    .font(.caption).foregroundStyle(.white.opacity(0.85))
            }
        case "calculator":
            Text("＋−×÷")
                .font(.system(size: max(unit * 0.26, 16), weight: .light))
                .foregroundStyle(.white)
        case "links":
            VStack(spacing: 6) {
                Button("Wikipedia") {
                    store.open(urlString: "https://ja.wikipedia.org/", in: tab)
                }
                Button("YouTube") {
                    store.open(urlString: "https://www.youtube.com/", in: tab)
                }
            }
            .font(.subheadline).foregroundStyle(.white)
        case "search":
            TextField("検索", text: $searchText,
                      prompt: Text("検索")
                        .foregroundStyle(.black.opacity(0.45)))
                .font(.subheadline)
                .foregroundStyle(.black)
                .environment(\.colorScheme, .light)
                .padding(.horizontal, 12).frame(height: 36)
                .background(Color.white.opacity(0.92), in: Capsule())
                .onSubmit {
                    store.open(urlString: AddressInput.resolve(searchText)?.absoluteString ?? "", in: tab)
                }
        default:
            Text("未対応のウィジェット\n\(widget.type)")
                .font(.caption).foregroundStyle(.white.opacity(0.85))
                .multilineTextAlignment(.center)
        }
    }

    private var dateText: String {
        now.formatted(.dateTime.year().month().day().weekday(.abbreviated))
    }
}

/// アナログ時計の盤面です。針は1秒ごとに進みます
/// （PC 版 analogClockSvg と同じ目盛り・数字・秒針）。
private struct AnalogClockFace: View {
    let now: Date

    var body: some View {
        Canvas { context, size in
            let center = CGPoint(x: size.width / 2, y: size.height / 2)
            let radius = min(size.width, size.height) / 2 - 2
            let face = Path(ellipseIn: CGRect(
                x: center.x - radius, y: center.y - radius,
                width: radius * 2, height: radius * 2))
            context.fill(face, with: .color(.white.opacity(0.16)))
            context.stroke(face, with: .color(.white.opacity(0.55)),
                           lineWidth: 1.5)

            for tick in 0..<60 {
                let angle = Double(tick) * .pi / 30
                let major = tick % 5 == 0
                let inner = radius * (major ? 0.84 : 0.90)
                var path = Path()
                path.move(to: point(center, inner, angle))
                path.addLine(to: point(center, radius * 0.96, angle))
                context.stroke(
                    path,
                    with: .color(.white.opacity(major ? 0.9 : 0.45)),
                    lineWidth: major ? 2 : 1)
            }
            for hour in 1...12 {
                let angle = Double(hour) * .pi / 6
                let position = point(center, radius * 0.68, angle)
                context.draw(
                    Text("\(hour)")
                        .font(.system(size: max(radius * 0.20, 8),
                                      weight: .semibold))
                        .foregroundStyle(.white),
                    at: position)
            }

            let components = Calendar.current.dateComponents(
                [.hour, .minute, .second], from: now)
            let hour = Double(components.hour ?? 0)
            let minute = Double(components.minute ?? 0)
            let second = Double(components.second ?? 0)
            hand(context, center,
                 angle: ((hour.truncatingRemainder(dividingBy: 12))
                         + minute / 60) * .pi / 6,
                 length: radius * 0.50, width: max(radius * 0.07, 2.5),
                 color: .white)
            hand(context, center,
                 angle: (minute + second / 60) * .pi / 30,
                 length: radius * 0.74, width: max(radius * 0.05, 2),
                 color: .white)
            hand(context, center,
                 angle: second * .pi / 30,
                 length: radius * 0.82, width: 1.2,
                 color: Color(red: 1, green: 0.85, blue: 0.30))
            let pin = Path(ellipseIn: CGRect(
                x: center.x - 3, y: center.y - 3, width: 6, height: 6))
            context.fill(pin, with: .color(.white))
        }
    }

    private func point(_ center: CGPoint, _ distance: CGFloat,
                       _ angle: Double) -> CGPoint {
        CGPoint(x: center.x + distance * CGFloat(sin(angle)),
                y: center.y - distance * CGFloat(cos(angle)))
    }

    private func hand(_ context: GraphicsContext, _ center: CGPoint,
                      angle: Double, length: CGFloat, width: CGFloat,
                      color: Color) {
        var path = Path()
        path.move(to: center)
        path.addLine(to: point(center, length, angle))
        context.stroke(path, with: .color(color),
                       style: StrokeStyle(lineWidth: width,
                                          lineCap: .round))
    }
}
