import SwiftUI

/// 実践形式チュートリアルです。サンプルのタブ・履歴・書庫を生成し、
/// その中で実際に操作して試せます。終了時にサンプルは片付けます
/// （実データは汚しません）。テーマは Android 版現行に寄せています。
struct TutorialOverlay: View {
    @EnvironmentObject private var store: BrowserStore
    let showingTree: Bool
    let showingMenu: Bool
    let showingSections: Bool
    @Binding var step: Int
    var onFinish: () -> Void

    @State private var baselineNodeID: UUID?
    @State private var baselineTabCount = 0
    @State private var baselineArchiveCount = 0

    private struct Step {
        var title: String
        var body: String
        var symbol: String
        var cardAtBottom: Bool
    }

    private let steps: [Step] = [
        Step(title: "世界線ツリー",
             body: "サンプルのタブを開きました。下部バー中央の「・」でツリーを開いてください。戻って別のページへ進んでも、さっきの分岐が消えません。",
             symbol: "point.3.connected.trianglepath.dotted", cardAtBottom: false),
        Step(title: "戻る・進む",
             body: "「←」「→」や画面端スワイプで世界線を戻る／進むできます。サンプルタブで試してください。",
             symbol: "arrow.left.arrow.right", cardAtBottom: false),
        Step(title: "十字ジェスチャー",
             body: "ページの上で指で円を描くと十字が出ます。右はブックマークバー、上は新しいタブ、下はタブ削除（元に戻せます）、左は書庫へ、そのまま離すとツリーです。",
             symbol: "hand.draw", cardAtBottom: false),
        Step(title: "セクションとCookie共有",
             body: "上部のセクション名から開けます。セクションごとにログイン状態が分かれ、長押しで並び替えやCookie共有枠の変更ができます。",
             symbol: "square.grid.2x2", cardAtBottom: true),
        Step(title: "ブックマークと書庫",
             body: "ホームの＋タイルからブックマークやウィジェットを追加できます。書庫はメモ付きで保存して検索できます。サンプルの書庫も入れてあります。",
             symbol: "books.vertical", cardAtBottom: false),
        Step(title: "同期の案内",
             body: "メニューの「同期設定」から自動登録できます。端末側で暗号化するので、サーバーには暗号文だけが置かれます。",
             symbol: "arrow.triangle.2.circlepath", cardAtBottom: true),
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
        .onAppear {
            store.installTutorialSamples()
            captureBaseline()
        }
        .onChange(of: step) { _, _ in captureBaseline() }
        .onChange(of: store.activeTab?.tree.currentID) { _, _ in checkProgress() }
        .onChange(of: store.tabs.count) { _, _ in checkProgress() }
        .onChange(of: store.archive.count) { _, _ in checkProgress() }
        .onChange(of: showingTree) { _, _ in checkProgress() }
        .onChange(of: showingMenu) { _, _ in checkProgress() }
        .onChange(of: showingSections) { _, _ in checkProgress() }
    }

    private func card(_ current: Step) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: current.symbol)
                    .foregroundStyle(store.colorTheme.accent)
                Text(current.title).font(.headline)
                Spacer()
                Text("\(step + 1) / \(steps.count)")
                    .font(.caption).foregroundStyle(.secondary)
            }
            Text(current.body).font(.subheadline)
            HStack(spacing: 6) {
                ForEach(steps.indices, id: \.self) { index in
                    Circle()
                        .fill(index == step ? store.colorTheme.accent
                                            : Color.secondary.opacity(0.35))
                        .frame(width: 6, height: 6)
                }
                Spacer()
                Button("スキップ") { finish() }.font(.subheadline)
                Button(step == steps.count - 1 ? "完了" : "次へ") { advance() }
                    .buttonStyle(.borderedProminent)
                    .tint(store.colorTheme.accent)
            }
        }
        .padding(14)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
        .shadow(color: .black.opacity(0.25), radius: 12, y: 4)
    }

    private func captureBaseline() {
        baselineNodeID = store.activeTab?.tree.currentID
        baselineTabCount = store.tabs.count
        baselineArchiveCount = store.archive.count
    }

    private func checkProgress() {
        let done: Bool
        switch step {
        case 0: done = showingTree
        case 1: done = store.activeTab?.tree.currentID != baselineNodeID
            && baselineNodeID != nil
        case 2: done = store.tabs.count != baselineTabCount
            || store.archive.count > baselineArchiveCount || showingTree
        case 3: done = showingSections
        case 4: done = store.archive.count > baselineArchiveCount
        case 5: done = showingMenu
        default: done = false
        }
        if done {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { advance() }
        }
    }

    private func advance() {
        withAnimation(.easeInOut(duration: 0.1)) {
            if step >= steps.count - 1 { finish() } else { step += 1 }
        }
    }

    private func finish() {
        store.removeTutorialSamples()
        onFinish()
    }
}
