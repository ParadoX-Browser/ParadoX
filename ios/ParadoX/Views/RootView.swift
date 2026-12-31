import SwiftUI

struct RootView: View {
    @EnvironmentObject private var store: BrowserStore

    var body: some View {
        if store.needsOnboarding {
            OnboardingView()
        } else {
            BrowserView()
        }
    }
}
