import SwiftUI
import UIKit

/// 同期設定パネルです。自動登録・今すぐ同期・解除と、詳細の
/// パスフレーズ設定を持ちます。状態表示は実態どおりです。
struct SyncPanel: View {
    @Environment(\.panelPalette) private var palette
    @EnvironmentObject private var store: BrowserStore
    @ObservedObject var sync: SyncEngine
    @ObservedObject var vault: VaultStore
    var onClose: () -> Void
    @State private var passphrase = ""
    @State private var message: String?
    @State private var busy = false
    @State private var challengeServer: SyncServer?
    @State private var challenge: SyncChallenge?
    @State private var challengeAnswer = ""

    var body: some View {
        VStack(spacing: 12) {
            PanelHeader(title: "同期設定", onClose: onClose)
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    statusCard
                    if let message {
                        Text(message).font(.caption).foregroundStyle(palette.text)
                    }
                    if sync.isConfigured {
                        panelButton(sync.isSyncing ? "同期中です" : "今すぐ同期") {
                            Task { await syncNow() }
                        }
                        .disabled(busy || sync.isSyncing)
                        panelButton("同期を解除") {
                            sync.clearSettings()
                            message = "同期を解除しました。"
                        }
                    } else {
                        SecureField("同期パスフレーズ", text: $passphrase)
                            .textFieldStyle(.roundedBorder)
                            .autocorrectionDisabled()
                        if let challenge, challengeServer != nil {
                            Text(challenge.question)
                                .font(.subheadline).foregroundStyle(palette.text)
                            TextField("答え", text: $challengeAnswer)
                                .textFieldStyle(.roundedBorder)
                                .keyboardType(.numberPad)
                            panelButton("答えて登録") {
                                Task { await registerWithChallenge() }
                            }
                            .disabled(busy)
                        } else {
                            panelButton(busy ? "登録中です" : "自動登録") {
                                Task { await autoRegister() }
                            }
                            .disabled(busy)
                        }
                    }
                    Text("詳細")
                        .font(.caption).foregroundStyle(palette.muted)
                    VStack(alignment: .leading, spacing: 4) {
                        detailRow("サーバー", sync.serverName.isEmpty
                                  ? sync.serverURL : sync.serverName)
                        detailRow("登録名", sync.accountName)
                        detailRow("パスフレーズ",
                                  sync.hasPassphrase ? "設定済み" : "未設定")
                        if let last = sync.lastSyncedAt {
                            detailRow("最終同期",
                                      last.formatted(date: .abbreviated,
                                                     time: .shortened))
                        }
                    }
                    .font(.caption)
                    .foregroundStyle(palette.muted)
                }
            }
        }
        .padding(16)
    }

    private var statusCard: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(sync.isConfigured ? "同期は有効です" : "同期は未設定です")
                .font(.subheadline.bold())
            Text(sync.isConfigured
                 ? "ブックマーク・書庫・履歴・開いているタブ・設定・セクション・ウィジェット・パスワード保管庫（暗号文）を共有します。"
                 : "Hubの同期サーバーリストから自動で選んで登録します。")
                .font(.caption).foregroundStyle(palette.muted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(palette.tileBackground,
                    in: RoundedRectangle(cornerRadius: 8))
    }

    private func detailRow(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label)
            Spacer()
            Text(value.isEmpty ? "—" : value).lineLimit(1)
        }
    }

    private func panelButton(_ title: String,
                             action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(.subheadline.bold())
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
                .background(palette.tileBackground,
                            in: RoundedRectangle(cornerRadius: 8))
                .foregroundStyle(palette.text)
        }
        .buttonStyle(.plain)
    }

    private func autoRegister() async {
        busy = true
        defer { busy = false }
        do {
            _ = try await sync.autoRegister(
                passphrase: passphrase.isEmpty ? nil : passphrase)
            passphrase = ""
            message = "登録しました。"
            await syncNow()
        } catch let error as SyncEngineError {
            if case .challengeRequired(let server, let required) = error {
                challengeServer = server
                challenge = required
                message = "登録の確認が必要です。"
            } else {
                message = error.localizedDescription
            }
        } catch {
            message = error.localizedDescription
        }
    }

    private func registerWithChallenge() async {
        guard let server = challengeServer, let challenge else { return }
        busy = true
        defer { busy = false }
        do {
            _ = try await sync.register(
                server: server, challenge: challenge,
                answer: challengeAnswer,
                passphrase: passphrase.isEmpty ? nil : passphrase)
            self.challenge = nil
            challengeServer = nil
            challengeAnswer = ""
            passphrase = ""
            message = "登録しました。"
            await syncNow()
        } catch {
            message = error.localizedDescription
        }
    }

    private func syncNow() async {
        busy = true
        defer { busy = false }
        do {
            let payload = store.buildSyncPayload(vault: vault)
            let result = try await sync.syncNow(localPayload: payload)
            store.applySyncPayload(result.merged, vault: vault)
            message = "同期しました。"
        } catch {
            message = error.localizedDescription
        }
    }
}

/// パスワード保管庫パネルです。通常モードのみで使えます。
struct VaultPanel: View {
    @Environment(\.panelPalette) private var palette
    @EnvironmentObject private var store: BrowserStore
    @ObservedObject var vault: VaultStore
    var onClose: () -> Void
    var onFill: (VaultEntry) -> Void = { _ in }
    @State private var pin = ""
    @State private var message: String?
    @State private var editing: VaultEntry?
    @State private var showingAdd = false
    @State private var draftOrigin = ""
    @State private var draftUsername = ""
    @State private var draftPassword = ""

    var body: some View {
        VStack(spacing: 12) {
            PanelHeader(title: "パスワード", onClose: onClose)
            if store.activeMode != .normal {
                Text("パスワード保管庫は通常モードでのみ使えます。")
                    .font(.subheadline).foregroundStyle(palette.text)
                Spacer()
            } else if !vault.isConfigured {
                setupView
            } else if !vault.isUnlocked {
                unlockView
            } else {
                entriesView
            }
            if let message {
                Text(message).font(.caption).foregroundStyle(palette.text)
            }
        }
        .padding(16)
        .onAppear { vault.refreshState() }
    }

    private var setupView: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("保管庫のPINを設定してください（4〜12桁）。PINは保存されません。")
                .font(.subheadline).foregroundStyle(palette.text)
            SecureField("PIN", text: $pin)
                .textFieldStyle(.roundedBorder)
                .keyboardType(.numberPad)
            actionButton("設定する") {
                Task {
                    do {
                        try await vault.setup(pin: pin)
                        pin = ""
                        message = "保管庫を作成しました。"
                    } catch {
                        message = error.localizedDescription
                    }
                }
            }
            Spacer()
        }
    }

    private var unlockView: some View {
        VStack(alignment: .leading, spacing: 12) {
            SecureField("PIN", text: $pin)
                .textFieldStyle(.roundedBorder)
                .keyboardType(.numberPad)
            actionButton("解錠する") {
                Task {
                    do {
                        try await vault.unlock(pin: pin)
                        pin = ""
                        message = nil
                    } catch {
                        message = error.localizedDescription
                    }
                }
            }
            if vault.biometricKind() != .none {
                actionButton("生体認証で解錠") {
                    Task {
                        do {
                            try await vault.unlockWithBiometrics()
                            message = nil
                        } catch {
                            message = error.localizedDescription
                        }
                    }
                }
            }
            Spacer()
        }
    }

    private var entriesView: some View {
        VStack(spacing: 10) {
            HStack {
                if let expires = vault.unlockExpiresAt {
                    Text("解錠期限: \(expires.formatted(date: .abbreviated, time: .shortened))")
                        .font(.caption).foregroundStyle(palette.muted)
                }
                Spacer()
                Button("ロック") { vault.lock() }
                    .font(.caption.bold()).foregroundStyle(palette.text)
                Button("追加") {
                    draftOrigin = store.activeTab?.currentURLString ?? ""
                    draftUsername = ""
                    draftPassword = ""
                    showingAdd = true
                }
                .font(.caption.bold()).foregroundStyle(palette.text)
            }
            if vault.biometricKind() != .none, !vault.isBiometricEnrolled {
                actionButton("生体認証を有効にする") {
                    Task {
                        do {
                            try await vault.enrollBiometrics()
                            message = "生体認証を有効にしました。"
                        } catch {
                            message = error.localizedDescription
                        }
                    }
                }
            }
            ScrollView {
                VStack(spacing: 8) {
                    ForEach(vault.listEntries() ?? []) { entry in
                        entryRow(entry)
                    }
                }
            }
            if showingAdd || editing != nil {
                editorView
            }
        }
    }

    private func entryRow(_ entry: VaultEntry) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(entry.origin).font(.subheadline.bold()).lineLimit(1)
            Text(entry.username).font(.caption)
                .foregroundStyle(palette.muted).lineLimit(1)
            HStack(spacing: 10) {
                Button("入力") { onFill(entry); onClose() }
                    .foregroundStyle(palette.accent2)
                Button("コピー") {
                    UIPasteboard.general.string = entry.password
                    message = "コピーしました。"
                }
                .foregroundStyle(palette.accent2)
                Button("編集") {
                    editing = entry
                    draftOrigin = entry.origin
                    draftUsername = entry.username
                    draftPassword = entry.password
                }
                .foregroundStyle(palette.accent2)
                Spacer()
                Button("削除", role: .destructive) {
                    _ = try? vault.remove(id: entry.id)
                }
            }
            .font(.caption)
        }
        .padding(10)
        .background(palette.tileBackground,
                    in: RoundedRectangle(cornerRadius: 8))
    }

    private var editorView: some View {
        VStack(spacing: 8) {
            TextField("サイト（URL）", text: $draftOrigin)
                .textFieldStyle(.roundedBorder)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
            TextField("ユーザー名", text: $draftUsername)
                .textFieldStyle(.roundedBorder)
                .autocorrectionDisabled()
            SecureField("パスワード", text: $draftPassword)
                .textFieldStyle(.roundedBorder)
            HStack {
                Button("やめる") {
                    showingAdd = false
                    editing = nil
                    draftPassword = ""
                }
                .foregroundStyle(palette.text)
                Spacer()
                Button("保存") {
                    do {
                        if let editing {
                            _ = try vault.update(
                                id: editing.id, origin: draftOrigin,
                                username: draftUsername,
                                password: draftPassword)
                        } else {
                            _ = try vault.save(
                                origin: draftOrigin,
                                username: draftUsername,
                                password: draftPassword)
                        }
                        showingAdd = false
                        editing = nil
                        draftPassword = ""
                        message = "保存しました。"
                    } catch {
                        message = error.localizedDescription
                    }
                }
                .buttonStyle(.borderedProminent)
            }
        }
        .padding(10)
        .background(palette.tileBackground,
                    in: RoundedRectangle(cornerRadius: 8))
    }

    private func actionButton(_ title: String,
                              action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(.subheadline.bold())
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
                .background(palette.tileBackground,
                            in: RoundedRectangle(cornerRadius: 8))
                .foregroundStyle(palette.text)
        }
        .buttonStyle(.plain)
    }
}
