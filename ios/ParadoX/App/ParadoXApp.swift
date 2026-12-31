import SwiftUI

@main
struct ParadoXApp: App {
    @StateObject private var store = BrowserStore()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(store)
                .preferredColorScheme(store.appearance.colorScheme)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                // 前面に戻るたびに一時タブと古い枝の期限切れを掃除します。
                store.pruneExpired()
            } else if phase == .background {
                store.save()
            }
        }
    }
}
