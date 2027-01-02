import SwiftUI

/// タブ追加／削除の演出定義です。
///
/// 追加時は、ホームが中心から画面いっぱいに広がる演出で開いたことが
/// 分かるようにします。Android 版（`activate` の `freshHome` 演出）と
/// 同じく、中心を軸に拡大率 0.82・不透明度 0.25 から 1 へ、
/// 90ms の減速イージングで戻します。0.1 秒以内で操作は遅らせません。
///
/// 削除時はその逆再生で、中心へ吸い込まれるように縮んで薄くなります。
/// 演出が終わってから実際にタブを消す形にできるよう、完了
/// コールバック付きの修飾子を用意しています。
///
/// 使い方は 3 通りあります。
///
/// 1. 表示の切り替えに付ける場合（挿入／削除のトランジション）
///
/// ```swift
/// if isHome {
///     HomeView(tab: tab)
///         .transition(.tabAddRemove)
/// }
/// // 切り替え側で withAnimation(TabTransition.animation) { ... }
/// ```
///
/// 2. 既に表示中のホームへ、新しいタブを開いた合図で再生する場合
///
/// ```swift
/// HomeView(tab: tab)
///     .tabExpandEffect(trigger: store.activeTabID)
/// ```
///
/// 3. 長押し削除で、吸い込まれてから消す場合
///
/// ```swift
/// content
///     .tabCollapseEffect(isCollapsing: collapsing) {
///         store.closeTab(tab)
///     }
/// ```
///
/// 「視差効果を減らす」が有効な端末では拡大縮小をせず、
/// 完了コールバックだけを即時に呼びます。
enum TabTransition {
    /// 演出時間です（Android 版と同じ 90ms、0.1 秒目安です）。
    static let duration: TimeInterval = 0.09
    /// 開始／終了時の拡大率です（Android 版と同じ 0.82 です）。
    static let collapsedScale: CGFloat = 0.82
    /// 開始／終了時の不透明度です（Android 版と同じ 0.25 です）。
    static let collapsedOpacity: Double = 0.25
    /// 演出のアニメーションです。Android 版の
    /// `DecelerateInterpolator` に相当する減速イージングです。
    static var animation: Animation { .easeOut(duration: duration) }
}

/// 拡大率と不透明度だけを変えるトランジション用修飾子です。
private struct TabZoomModifier: ViewModifier {
    let scale: CGFloat
    let opacity: Double

    func body(content: Content) -> some View {
        content
            .scaleEffect(scale, anchor: .center)
            .opacity(opacity)
    }
}

extension AnyTransition {
    /// 新しいタブのホームが中心から広がる挿入トランジションです。
    static var tabExpand: AnyTransition {
        .modifier(
            active: TabZoomModifier(scale: TabTransition.collapsedScale,
                                    opacity: TabTransition.collapsedOpacity),
            identity: TabZoomModifier(scale: 1, opacity: 1))
    }

    /// タブ削除で中心へ吸い込まれる削除トランジションです
    /// （追加演出の逆再生です）。
    static var tabCollapse: AnyTransition { tabExpand }

    /// 追加は広がり、削除は吸い込まれる非対称トランジションです。
    static var tabAddRemove: AnyTransition {
        .asymmetric(insertion: .tabExpand, removal: .tabCollapse)
    }
}

/// 合図（`trigger` の変化）で拡大演出を再生する修飾子です。
private struct TabExpandEffectModifier<Trigger: Equatable>: ViewModifier {
    let trigger: Trigger
    let playOnAppear: Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var scale: CGFloat = 1
    @State private var opacity: Double = 1

    func body(content: Content) -> some View {
        content
            .scaleEffect(scale, anchor: .center)
            .opacity(opacity)
            .onAppear {
                if playOnAppear { play() }
            }
            .onChange(of: trigger) { _, _ in
                play()
            }
    }

    private func play() {
        guard !reduceMotion else { return }
        // まず開始状態へ瞬時に戻し、そこから 90ms で広げます。
        var reset = Transaction()
        reset.disablesAnimations = true
        withTransaction(reset) {
            scale = TabTransition.collapsedScale
            opacity = TabTransition.collapsedOpacity
        }
        withAnimation(TabTransition.animation) {
            scale = 1
            opacity = 1
        }
    }
}

/// 吸い込まれる削除演出の修飾子です。
private struct TabCollapseEffectModifier: ViewModifier {
    let isCollapsing: Bool
    let onCollapsed: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var scale: CGFloat = 1
    @State private var opacity: Double = 1
    @State private var completionFired = false

    func body(content: Content) -> some View {
        content
            .scaleEffect(scale, anchor: .center)
            .opacity(opacity)
            .onChange(of: isCollapsing) { _, collapsing in
                if collapsing {
                    collapse()
                } else {
                    // 取り消されたら元の姿へ戻します。
                    completionFired = false
                    withAnimation(TabTransition.animation) {
                        scale = 1
                        opacity = 1
                    }
                }
            }
    }

    private func collapse() {
        guard !completionFired else { return }
        if reduceMotion {
            completionFired = true
            onCollapsed()
            return
        }
        withAnimation(TabTransition.animation) {
            scale = TabTransition.collapsedScale
            opacity = TabTransition.collapsedOpacity
        } completion: {
            guard !completionFired else { return }
            completionFired = true
            onCollapsed()
        }
    }
}

extension View {
    /// 新しいタブを開いた合図で、中心から広がる演出を再生します。
    ///
    /// - Parameters:
    ///   - trigger: 変化で再生する値です（新しいタブの ID など）。
    ///   - playOnAppear: 表示された時点でも再生するかどうかです。
    ///     新しいホームタブの初回表示で使う場合は `true` にしてください。
    func tabExpandEffect<Trigger: Equatable>(trigger: Trigger,
                                             playOnAppear: Bool = false)
        -> some View {
        modifier(TabExpandEffectModifier(trigger: trigger,
                                         playOnAppear: playOnAppear))
    }

    /// `isCollapsing` が `true` になったら中心へ吸い込まれる演出を
    /// 再生し、終わったら `onCollapsed` を一度だけ呼びます。
    /// 親は `onCollapsed` で実際にタブを削除してください。
    /// 演出中に `false` へ戻すと元の姿へ戻り、コールバックは呼びません。
    func tabCollapseEffect(isCollapsing: Bool,
                           onCollapsed: @escaping () -> Void) -> some View {
        modifier(TabCollapseEffectModifier(isCollapsing: isCollapsing,
                                           onCollapsed: onCollapsed))
    }
}
