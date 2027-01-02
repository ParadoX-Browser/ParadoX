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
├── PRIVACY.md                   # プライバシーポリシーの下書き（公開 URL 化は未実施）
├── ParadoX/
│   ├── App/ParadoXApp.swift     # エントリポイント
│   ├── Models/                  # モード・セクション・タブ・世界線・規約本文
│   ├── Services/                # 状態管理、保存領域分離、favicon、同期の置き場
│   ├── Views/                   # 初期設定、ホーム、ツリー、タブ一覧、メニュー等
│   └── Resources/               # Info.plist（生成）、アセットカタログ
└── ParadoXTests/                # 世界線モデル等のユニットテスト

（ワークフローはリポジトリ直下の .github/workflows/ にあります）
    ├── ios-build.yml            # macOS ランナーで署名なしシミュレータビルド
    └── ios-testflight.yml       # TestFlight 提出（手動実行のみ）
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
リポジトリ側の仮置きはそのままにし、TestFlight 提出ワークフローの
実行時に、GitHub Secrets の `PARADOX_BUNDLE_ID` の値へ差し替えます
（テスト用 ID は末尾に `.tests` を付けたものになります）。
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
- [ ] プライバシーポリシーの公開 URL（App Store Connect 提出時に必要です。
  下書きは `ios/PRIVACY.md` にあります。紹介ページや Hub への掲載は未実施です）

Secrets の登録は、Apple Developer アカウントを持つ側が GitHub の
設定画面（Settings → Secrets and variables → Actions）から直接行ってください。
チーム ID、API キー、.p8 ファイルの内容をチャットやコミットに
貼らないでください。

### 輸出コンプライアンスについて

`project.yml` の Info.plist プロパティで
`ITSAppUsesNonExemptEncryption` を false にしています。現行アプリの
暗号利用は標準の HTTPS 通信のみで、独自の暗号処理は未実装のためです。
パスワード保管庫の暗号処理を実装したら、この申告が妥当か再確認が必要です。

### 提出の実行方法

提出ワークフロー `.github/workflows/ios-testflight.yml` は実装済みで、
手動実行のみです（push では自動実行しません）。

1. GitHub の Actions タブで「iOS TestFlight (manual only)」を開きます
2. 「Run workflow」を押し、必要ならバージョン表記（例: `I1.0.0`。
   空欄なら `project.yml` の値）とビルド番号（空欄なら実行番号で
   単調増加）を入力します
3. 実行すると、Secrets の存在確認 → Bundle ID 差し替え →
   XcodeGen 生成 → API キー復元 → 自動署名で archive →
   `destination=upload` で export し、TestFlight へアップロードします

Secrets が欠けている場合は、不足している名前をエラーで示して
早期に終了します。アップロード後、App Store Connect 側の処理が
完了すると TestFlight に表示されます。


## デフォルトブラウザ候補になるための手続き

設定の「デフォルトのブラウザアプリ」候補に ParadoX を出すには、
アプリ側の準備だけでは足りず、**Appleへの申請と承認が必要**です。
`com.apple.developer.web-browser` は管理エンタイトルメントで、
承認されていないアプリは候補に表示されません
（Apple公式: https://developer.apple.com/documentation/xcode/preparing-your-app-to-be-the-default-browser ）。

### アプリ側で済んでいる準備

- Info.plist に http / https スキームを宣言（`project.yml` の
  `CFBundleURLTypes`）
- 他アプリのリンクで開かれたURLを、通常モードのメインセクションの
  新しいタブで開く処理（`BrowserStore.openExternalURL`。
  規約同意前なら同意後に開きます）
- UIWebView は使わず WKWebView のみ。起動時にアドレス／検索欄と
  ブックマークタイルがあります（Appleの機能要件）
- エンタイトルメント併用で却下される `NSPhotoLibraryUsageDescription`
  は入れていません（写真アップロードは WKWebView 標準で選べます。
  保存用の `NSPhotoLibraryAddUsageDescription` のみ）
- エンタイトルメントファイル `ParadoX/ParadoX.entitlements` は用意済み。
  ただし承認前に署名へ含めるとプロビジョニングと合わず落ちるため、
  現時点では `project.yml` から参照していません

### 申請手順（Apple Developer アカウントを持つ側＝お父さんの作業）

1. Apple公式フォームから申請します:
   https://developer.apple.com/contact/request/default-browser-entitlement/
   申請は開発者アカウントの Account Holder が行います。
   アプリ名（ParadoX Browser）、Bundle ID
   （`jp.paradoxbrowser.paradox`）、チーム情報を求められます。
   あわせて `com.apple.developer.browser.app-installation`
   （ホーム画面への追加）も同じフォームで申請できます。
   パスキー用に `com.apple.developer.web-browser.public-key-credential`
   （任意のサイトのパスキー／セキュリティキー）も申請してください。
   これが無い間、WKWebView で使えるパスキーはアプリと関連付けた
   自社ドメイン分だけに限られ、Google 等の他社ドメインでは
   本人確認に失敗します。Associated Domains に google.com を
   書いても、Google 側の関連付けファイルが無いため解決しません。
   承認までは、Google のパスキー画面で代替手段への案内を表示します。
2. Appleの審査で、ブラウザとしての機能要件
   （直接遷移して期待どおりのWebコンテンツを表示すること等）を
   確認されます。TestFlight配布中のビルドで要件を満たしていることが
   前提です。
3. 承認されたら、App ID にエンタイトルメントが付きます。
   片方だけ承認された場合は、未承認のキーを
   `ParadoX.entitlements` から外してから署名してください。
   その後こちらで `project.yml` の ParadoX ターゲットに
   `CODE_SIGN_ENTITLEMENTS: ParadoX/ParadoX.entitlements` を追加し、
   新しいビルドを TestFlight へ出します。
4. そのビルドを入れた端末では、設定＞アプリ＞ParadoX＞
   デフォルトのブラウザアプリ に ParadoX が候補として出るはずです。
   選択は利用者が設定画面で行います（アプリから勝手には変えられません）。

### 注意

- 承認が下りるまでは、http/https スキーム宣言があっても候補には
  出ません。他アプリのリンクが ParadoX で開くこともありません。
- 正式リリース（App Store審査）でも同じエンタイトルメントが前提です。
- 代替ブラウザエンジン（BrowserEngineKit）は使っていないため、
  そちらの申請は不要です。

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
- 既定ブラウザ候補への表示は、Appleのエンタイトルメント承認待ちです（下記）

## 未検証事項

- 署名なしシミュレータビルドとユニットテストのコンパイルは、
  GitHub Actions の `ios-build.yml` で確認済みです（2026-12-31）。
  TestFlight 提出ワークフローは実装済みですが未実行で、署名付き
  archive と実提出は Secrets 登録後でないと確認できません
- 実機・シミュレータでの表示、タブ切替、画面端スワイプの感触は未確認です
- セクション別 Cookie 分離が実サイトのログインで成立するかは未確認です
- ユニットテストは CI でコンパイル確認までとし、実行結果は未確認です

## アップデート案内とバージョン情報ファイル

起動時に `https://paradox-browser.github.io/ParadoX/ios-version.json`
（リポジトリの `site/ios-version.json`）を確認し、`build` が
端末のビルド番号より大きければ「アップデートが来ました！」を出して
TestFlight へ案内します。「あとで」は翌日に改めて出します。
設定で自動確認を切る／手動確認もできます。

**次回ビルド提出時の手順**: TestFlight へアップロードし、外部グループへ
追加して配布が始まったら、`site/ios-version.json` の `version` と
`build` をそのビルドに合わせて更新して push してください。
配布前に更新すると、まだ入手できない版を案内してしまいます。
