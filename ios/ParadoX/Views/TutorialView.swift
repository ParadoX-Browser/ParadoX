import SwiftUI

/// Android 版と同じ考え方の実践形式チュートリアルです。
/// 説明を読むだけでなく、実際にその操作をすると次へ進みます
/// （操作を検知できない場合に備え「次へ」でも進めます）。
/// 対象は iOS 版で実装済みの機能だけです。キャラ絵は使いません。
struct TutorialOverlay: View {
    @EnvironmentObject private var store: BrowserStore
    /// シート表示状態など、操作検知に使う現在の画面状態です。
    let showingTree: Bool
    let showingMenu: Bool
    let showingSections: Bool
    @Binding var step: Int
    var onFinish: () -> Void

    @State private var baselineURL: String?
    @State private var baselineNodeID: UUID?
    @State private var baselineTabID: UUID?
    @State private var baselineTabCount = 0
    @State private var baselineMode: BrowserMode = .normal
    @State private var baselineSectionID: UUID?

    private struct Step {
        var title: String
        var body: String
        var symbol: String
        var art: String?
        /// 案内カードを下側に置くかどうか（対象が上部バーのとき）。
        var cardAtBottom: Bool
    }

    private let steps: [Step] = [
        Step(title: "検索欄から開いてみましょう",
             body: "下の検索欄に言葉やアドレスを入力して開いてください。ページ表示中はタイトルだけが出て、タップするとアドレスを編集できます。ダブルタップで全選択、右端のボタンで再読み込みもできます。",
             symbol: "magnifyingglass", art: "LineArtWelcome", cardAtBottom: false),
        Step(title: "世界線ツリーを開いてみましょう",
             body: "下部バーの中央「・」を押してください。戻って別のページへ進んでも、元の分岐はツリーに残ります。",
             symbol: "point.3.connected.trianglepath.dotted", art: nil, cardAtBottom: false),
        Step(title: "戻る・進むを試してみましょう",
             body: "「←」で戻り、「→」で進めます。進む先は最後に開いた分岐です。分岐が増えたらツリーから行き来できます。",
             symbol: "arrow.left.arrow.right", art: nil, cardAtBottom: false),
        Step(title: "新しいタブを開いてみましょう",
             body: "下部バーの右端「＋」で新しいタブが開きます。タブ数はその左の数字ボタンから一覧でき、長押しすると新しいタブやタブを閉じるメニューも出ます。",
             symbol: "plus.square.on.square", art: nil, cardAtBottom: false),
        Step(title: "端スワイプで戻る・進むを試してみましょう",
             body: "画面の左端から右へスワイプすると戻り、右端から左へスワイプすると進みます。分岐があっても元の流れはツリーに残ります。",
             symbol: "hand.draw", art: nil, cardAtBottom: false),
        Step(title: "モードを切り替えてみましょう",
             body: "左上のボタンでシークレット／通常／一時を切り替えられます。シークレットは背景が少し暗くなり、記録が残りません。一時は期限でタブが消えます。",
             symbol: "eye.slash", art: nil, cardAtBottom: true),
        Step(title: "セクションを見てみましょう",
             body: "上部のセクション名を押してください。セクションごとにCookieとログイン状態が分かれるので、同じサイトで別アカウントを使い分けられます。",
             symbol: "square.grid.2x2", art: nil, cardAtBottom: true),
        Step(title: "メニューは右上です",
             body: "右上のボタンからブックマーク・履歴・テーマ・チュートリアルの再表示ができます。ホームのタイルもブックマークとして使えます。",
             symbol: "line.3.horizontal", art: "LineArtDone", cardAtBottom: true),
    ]

    var body: some View {
        let current = steps[min(step, steps.count - 1)]
        VStack {
            if current.cardAtBottom { Spacer() }
            card(current)
            if !current.cardAtBottom { Spacer() }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 64)
        .animation(.easeInOut(duration: 0.1), value: step)
        .onAppear { captureBaseline() }
        .onChange(of: step) { _, _ in captureBaseline() }
        .onChange(of: store.activeTab?.currentURLString) { _, _ in checkProgress() }
        .onChange(of: store.activeTab?.tree.currentID) { _, _ in checkProgress() }
        .onChange(of: store.activeTabID) { _, _ in checkProgress() }
        .onChange(of: store.tabs.count) { _, _ in checkProgress() }
        .onChange(of: store.activeMode) { _, _ in checkProgress() }
        .onChange(of: showingTree) { _, _ in checkProgress() }
        .onChange(of: showingMenu) { _, _ in checkProgress() }
        .onChange(of: showingSections) { _, _ in checkProgress() }
    }

    private func card(_ current: Step) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: current.symbol)
                    .foregroundStyle(store.colorTheme.accent)
                Text(current.title)
                    .font(.headline)
                Spacer()
                Text("\(step + 1) / \(steps.count)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if let art = current.art {
                Image(art)
                    .resizable()
                    .scaledToFit()
                    .frame(height: 92)
                    .frame(maxWidth: .infinity)
            }
            Text(current.body)
                .font(.subheadline)
            HStack(spacing: 6) {
                ForEach(steps.indices, id: \.self) { index in
                    Circle()
                        .fill(index == step
                              ? store.colorTheme.accent
                              : Color.secondary.opacity(0.35))
                        .frame(width: 6, height: 6)
                }
                Spacer()
                Button("スキップ") { onFinish() }
                    .font(.subheadline)
                Button(step == steps.count - 1 ? "完了" : "次へ") {
                    advance()
                }
                .buttonStyle(.borderedProminent)
                .tint(store.colorTheme.accent)
            }
            Text(current.cardAtBottom
                 ? "↑ 上のバーを操作してみてください"
                 : "↓ 下のバーを操作してみてください")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .padding(14)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
        .shadow(color: .black.opacity(0.25), radius: 12, y: 4)
    }

    private func captureBaseline() {
        baselineURL = store.activeTab?.currentURLString
        baselineNodeID = store.activeTab?.tree.currentID
        baselineTabID = store.activeTabID
        baselineTabCount = store.tabs.count
        baselineMode = store.activeMode
        baselineSectionID = store.activeSection(for: store.activeMode).id
    }

    /// 実際に操作できたら自動で次へ進みます。
    private func checkProgress() {
        let done: Bool
        switch step {
        case 0:
            done = store.activeTab?.currentURLString != nil
                && store.activeTab?.currentURLString != baselineURL
        case 1:
            done = showingTree
        case 2:
            done = store.activeTab?.tree.currentID != baselineNodeID
                && baselineNodeID != nil
        case 3:
            done = store.tabs.count > baselineTabCount
        case 4:
            // 端スワイプの戻る／進むで現在ノードが変われば完了です。
            done = store.activeTab?.tree.currentID != baselineNodeID
                && baselineNodeID != nil
        case 5:
            done = store.activeMode != baselineMode
        case 6:
            done = showingSections
                || store.activeSection(for: store.activeMode).id != baselineSectionID
        case 7:
            done = showingMenu
        default:
            done = false
        }
        if done {
            // シートが開いた場合は閉じた後に進んだことが分かるよう少し待ちます。
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                advance()
            }
        }
    }

    private func advance() {
        withAnimation(.easeInOut(duration: 0.1)) {
            if step >= steps.count - 1 {
                onFinish()
            } else {
                step += 1
            }
        }
    }
}
