# ParadoX iPhone 版 I1.0.0（開発中）

戻る／進むの履歴を「世界線」として分岐ごと保持するブラウザ ParadoX の
iPhone 版です。Capacitor の薄い皮ではなく、SwiftUI ＋ WKWebView で
作り直す方式を採用しています（2026-12-31 決定）。

- バージョン表記: **I1.0.0**（プラットフォーム文字 I ＋ 大きな更新．小さな更新／セキュリティ更新．細かい不良改善／パッチ）
- 対応 OS: iOS 17 以降（セクション別保存領域に必要な
  `WKWebsiteDataStore(forIdentifier:)` が iOS 17 以降のため）
- 対象デバイス: iPhone（iPad 対応は今後検討します）

## 現在の実装範囲（最初の縦切り）

- 初期設定: 利用規約・プライバシーポリシーへの同意ステップ
  （同意なしでは進めず、スキップ不可。同意した規約の版を保存し、
  改版時は再同意を求めます）→ テーマ選択 → 完了
- ブラウザ核: タブごとに WKWebView を保持し、下部固定バー
  （← ・ → ＋アドレス／検索欄＋タブ数＋≡）で操作できます
- 世界線ツリー: 戻って別ページへ進んでも元の分岐を失わないモデルと、
  固定スロット（左＝前／中央＝今／右＝次）の簡易ツリー表示。
  ノードの位置が動くアニメーションは付けていません。
  古い枝は既定 3 日で掃除されます（子持ち・現在地と祖先・固定は対象外）
- セクションとモード: シークレット／通常／一時モード。
  セクションごとに Cookie・ログイン状態を分離します
  （通常／一時: 識別子指定の永続ストア、シークレット: 非永続ストア）。
  シークレット／一時では履歴と favicon の永続キャッシュを残しません。
  一時タブは保持日数（0＝当日限り〜30 日、既定 3 日）で期限切れ削除され、
  そのセクションの一時タブが全部消えたら保存領域も消去します
- ホーム: 角ばった半透明タイル（150×110 比率・角丸 6px）のブックマークと、
  破線の＋タイルからの追加。長押しで削除できます
- タブ一覧: カード型一覧、モード切替、タブ検索。
  画面端スワイプでタブ移動し、端でさらに外へ進むと新規タブになります
- テーマ: カラーテーマ 5 種（紫〜青既定・青〜水色・緑〜青・暖色・モノクロ）と
  ライト／ダーク／自動
- 同期・パスワード保管庫: 実通信は未実装です。暗号化したまま同期し
  PIN／生体認証で解錠する前提の置き場（型とプロトコル）だけ用意しています
- 拡張機能: 未実装です。将来、ParadoX 向けの軽量拡張から始める想定です

## 構成

```
ios/
├── project.yml                  # XcodeGen 定義（.xcodeproj は生成物）
├── ParadoX/
│   ├── App/ParadoXApp.swift     # エントリポイント
│   ├── Models/                  # モード・セクション・タブ・世界線・規約本文
│   ├── Services/                # 状態管理、保存領域分離、favicon、同期の置き場
│   ├── Views/                   # 初期設定、ホーム、ツリー、タブ一覧、メニュー等
│   └── Resources/               # Info.plist（生成）、アセットカタログ
└── ParadoXTests/                # 世界線モデル等のユニットテスト

（ワークフローはリポジトリ直下の .github/workflows/ にあります）
    ├── ios-build.yml            # macOS ランナーで署名なしシミュレータビルド
    └── ios-testflight.yml       # TestFlight 提出の雛形（手動実行のみ、未配線）
```

## ビルド方法

Mac が無くても、GitHub Actions の macOS ランナーでビルド確認できます。
ios/ 配下を変更して push すると `ios-build.yml` が XcodeGen でプロジェクトを生成し、
署名なしで iOS シミュレータ向けにビルドします（テストのコンパイル確認含む）。

Mac がある場合は次のとおりです。

```sh
brew install xcodegen
cd ios
xcodegen generate
open ParadoX.xcodeproj
```

## Bundle ID について

現在の Bundle ID `jp.paradox.placeholder.browser` は**仮置き**です。
TestFlight 提出前に、正式に登録したものへ差し替えてください
（`project.yml` の `PRODUCT_BUNDLE_IDENTIFIER` とテスト用 ID）。
チーム ID や API キーなどの秘密情報は、このリポジトリには一切書いていません。

## TestFlight へ上げるために必要なもの（父親側の手続き）

以下は Apple Developer アカウントを持つ側で用意していただくものです。

- [ ] Apple Developer チーム ID の確認
- [ ] 正式な Bundle ID の決定と、Certificates, Identifiers & Profiles への登録
- [ ] App Store Connect でのアプリ作成（名前、Bundle ID、SKU、言語など）
- [ ] App Store Connect API キーの発行（Issuer ID、Key ID、.p8 ファイル）
- [ ] 上記を GitHub Secrets へ登録（下記の名前で）
  - `APPLE_TEAM_ID`
  - `PARADOX_BUNDLE_ID`
  - `APP_STORE_CONNECT_API_KEY_ID`
  - `APP_STORE_CONNECT_API_ISSUER_ID`
  - `APP_STORE_CONNECT_API_KEY_P8_BASE64`（.p8 を base64 化したもの）
- [ ] TestFlight のテスター登録（内部テスター／外部テスターのグループ作成）
- [ ] 輸出コンプライアンスや暗号化に関する申告の確認
  （現時点では `ITSAppUsesNonExemptEncryption` を false にしています。
  保管庫の暗号処理を実装したら再確認が必要です）
- [ ] プライバシーポリシーの公開 URL（App Store 提出時に必要です）

Secrets が揃い、Bundle ID が確定したら、`.github/workflows/ios-testflight.yml` の
雛形に archive → export → 提出のステップを追加してください。
現段階のワークフローは Secrets の有無を確認したうえで、
未配線であることを明示して終了します。

## 未実装・既知の制限

- 同期、パスワード保管庫、書庫、ダウンロード、翻訳、ページ内検索は未実装です
- 拡張機能は未実装です（iOS では Chrome 拡張はそのまま載らないため、
  ParadoX 向け軽量拡張から始める想定です）
- 円ジェスチャーの十字 UI は未実装です（Android 版仕様の移植は今後）
- Cookie 共有枠の編集 UI（ドラッグで枠を移す操作）は未実装です。
  モデル側は共有枠 ID の一致で共有できる形になっています
- SPA の pushState など、読み込み完了を伴わない URL 変更は世界線に記録しません
- favicon は `/favicon.ico` の取得のみの簡易版です
  （apple-touch-icon 優先などの Android 版仕様への追随は今後）
- Google ログインが WKWebView で通るかは未検証です
- 既定ブラウザ化（他アプリのリンク受け取り）は未実装です

## 未検証事項

- この開発環境は Linux で Xcode が無いため、**Xcode ビルドは未実施**です。
  YAML／JSON の構文確認と Swift コードの目視整合までしか行っていません。
  ビルド確認は GitHub Actions の `ios-build.yml`（または Mac でのビルド）で行います
- 実機・シミュレータでの表示、タブ切替、画面端スワイプの感触は未確認です
- セクション別 Cookie 分離が実サイトのログインで成立するかは未確認です
- ユニットテストは CI でコンパイル確認までとし、実行結果は未確認です
