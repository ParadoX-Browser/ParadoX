import SwiftUI

/// 初期設定です。利用規約への同意なしでは先へ進めません（スキップ不可）。
/// 同意した規約の版を保存し、改版時は改めてこの画面が出ます。
struct OnboardingView: View {
    @EnvironmentObject private var store: BrowserStore
    @State private var step = 0
    @State private var agreed = false
    @State private var selectedTheme: ColorTheme = .purpleBlue
    @State private var selectedAppearance: AppearanceChoice = .system

    var body: some View {
        ZStack {
            AuroraBackground(theme: selectedTheme)
            VStack(spacing: 16) {
                Image("Logo")
                    .resizable()
                    .scaledToFit()
                    .frame(width: 88, height: 88)
                    .shadow(color: .black.opacity(0.35), radius: 12, y: 7)
                Text("ParadoX")
                    .font(.system(size: 40, weight: .semibold))
                    .foregroundStyle(.white)
                Text(BrowserStore.displayVersion)
                    .font(.caption)
                    .foregroundStyle(.white.opacity(0.8))

                if step == 0 {
                    termsStep
                } else {
                    themeStep
                }
            }
            .padding()
        }
        .onAppear {
            selectedTheme = store.colorTheme
            selectedAppearance = store.appearance
        }
    }

    private var termsStep: some View {
        VStack(spacing: 12) {
            Text(Terms.title)
                .font(.headline)
                .foregroundStyle(.white)
            ScrollView {
                Text(Terms.body)
                    .font(.footnote)
                    .foregroundStyle(.primary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding()
            }
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 6))
            Toggle("利用規約・プライバシーポリシーに同意します", isOn: $agreed)
                .font(.subheadline)
                .foregroundStyle(.white)
                .tint(.white)
            Button("同意して進む") {
                step = 1
            }
            .buttonStyle(.borderedProminent)
            .tint(.white)
            .foregroundStyle(selectedTheme.accent)
            .disabled(!agreed)
        }
    }

    private var themeStep: some View {
        VStack(spacing: 16) {
            Text("テーマを選んでください")
                .font(.headline)
                .foregroundStyle(.white)

            LazyVGrid(columns: [GridItem(.adaptive(minimum: 96), spacing: 12)], spacing: 12) {
                ForEach(ColorTheme.allCases) { theme in
                    Button {
                        selectedTheme = theme
                    } label: {
                        VStack(spacing: 8) {
                            RoundedRectangle(cornerRadius: 6)
                                .fill(theme.backgroundGradient)
                                .frame(height: 48)
                                .overlay(
                                    RoundedRectangle(cornerRadius: 6)
                                        .stroke(.white, lineWidth: selectedTheme == theme ? 3 : 0))
                            Text(theme.title)
                                .font(.caption)
                                .foregroundStyle(.white)
                        }
                    }
                    .buttonStyle(.plain)
                }
            }

            Picker("表示", selection: $selectedAppearance) {
                ForEach(AppearanceChoice.allCases) { choice in
                    Text(choice.title).tag(choice)
                }
            }
            .pickerStyle(.segmented)

            Button("はじめる") {
                store.completeOnboarding(theme: selectedTheme, appearance: selectedAppearance)
            }
            .buttonStyle(.borderedProminent)
            .tint(.white)
            .foregroundStyle(selectedTheme.accent)

            Button("規約に戻る") {
                step = 0
            }
            .font(.footnote)
            .foregroundStyle(.white.opacity(0.85))
        }
        .padding()
        .background(.white.opacity(0.12), in: RoundedRectangle(cornerRadius: 6))
    }
}
