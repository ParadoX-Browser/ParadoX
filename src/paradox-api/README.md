# ParadoX API

ParadoX本体（UI・世界線ロジック・モード・セクション・同期等）と
Chromiumエンジン（現在はElectron、将来はAndroid向けChromium
パッチ方式も想定）の間に置く抽象化層。

**原則**: 本体コード（`src/main.js`）はElectron/ChromiumのAPIを
直接呼ばず、この層経由で呼ぶ。`main.js` はElectronを
requireしておらず、このことはテスト
（`test/paradox-api.test.js`）で守っている。
Chromium/Electronの更新でAPIが変わったら、この層だけを
直せば本体はそのまま動く。Android版では、この層の実装だけを
差し替え、本体（レンダラー＋ロジック）は共通化する想定。

構成は2ファイル。呼び出し側はどちらも `ParadoxApi.*` で呼ぶ。

- `index.js` — エンジン面（セッション、タブ、権限、
  ダウンロード、拡張）
- `platform.js` — プラットフォーム面（アプリ、ウィンドウと
  配置、ダイアログ、クリップボード、OSの秘密保管、画像、
  IPC運搬路）

ハンドル（セッション、ビュー、ウィンドウ、画像）は不透明として
扱い、この層へ渡し戻す。タブ系の関数はビューでもその中身の
ハンドルでも受け付ける（chromeビュー、ページビュー、拡張
ウィンドウで同じ操作が要るため）。

## エンジン面（index.js）

| 関数 | 入力 | 出力・前提 |
| --- | --- | --- |
| `getSession(partition)` | partition名（ParadoX独自の命名） | 隔離された保存セッション。クッキー・ストレージ分離の単位 |
| `clearSessionData(ses, opts)` | セッション、`{cache, storages, cacheOnly}` | サイトデータ消去。`storages:['cookies']`等で限定可 |
| `interceptRequests(ses, handler)` | セッション、`handler(details, callback)` | 送信ヘッダの書き換え（UA/Client Hints、Googleログイン名乗り） |
| `setSessionUserAgent(ses, ua, langs)` | セッション、UA、言語リスト | セッション既定の名乗り |
| `listCookies(ses, filter)` / `removeCookie(ses, url, name)` | セッション等 | クッキーの一覧・削除（毒クッキー対策） |
| `fetchInSession(ses, url, opts)` | セッション、URL | そのpartitionのログイン状態で取得（favicon） |
| `createTabView({session, preload, additionalArguments})` | セッション等 | ページ表示ビュー。常にsandbox＋contextIsolation、Node無効 |
| `destroyTabView(view)` | ビュー | 破棄（既に消えていても可） |
| `navigate(view, url)` / `loadTabFile(view, file, opts)` | ビュー、URL/ファイル | 遷移。失敗時はPromiseがreject |
| `reloadTab(view, hard)` | ビュー、キャッシュ無視フラグ | 再読み込み |
| `onTabEvent(view, name, handler)` / `onceTabEvent(...)` | ビュー、イベント名 | 遷移検知・favicon・キー横取り・find結果等の配線。イベント名と引数の形は当面エンジンのもの（AndroidではObserver相当へ対応付け） |
| `setTabWindowOpenHandler(view, handler)` | ビュー、`handler({url})` | window.open / target=_blank の行き先判定 |
| `tabId(view)` / `isTabDestroyed(view)` / `tabUrl(view)` / `tabTitle(view)` | ビュー | タブの状態取得 |
| `focusTab(view)` / `sessionOfTab(view)` | ビュー | フォーカス、所属セッション |
| `tabUserAgent(view)` / `applyTabUserAgent(view, ua)` | ビュー、UA | タブ単位の名乗り切り替え |
| `executeInTab(view, code, userGesture)` | ビュー、JS文字列 | ページ内実行（ログイン検知、自動入力、概要、AI本文） |
| `sendTabInput(view, event)` | ビュー、入力イベント | 合成入力（Tab再送、ホイール転送） |
| `sendToTab(view, channel, payload)` | ビュー、チャンネル | chromeレンダラーへの通知 |
| `setTabZoom(view, factor)` | ビュー、倍率 | ズーム |
| `findInTab(view, text, opts)` / `stopFindInTab(view, action)` | ビュー、検索語 | ページ内検索 |
| `clearTabHistory(view)` | ビュー | ナビゲーション履歴の消去 |
| `copyTabImageAt(view, x, y)` / `downloadTabUrl(view, url)` | ビュー等 | 右クリックメニューの画像操作 |
| `captureTab(view)` | ビュー | ピクセル取得（スモーク撮影）。画像ハンドルを返す |
| `setPermissionPolicy(ses, allow)` | セッション、`allow(permission)->bool` | 権限は原則拒否、例外だけ許可（WebAuthn） |
| `onDownload(ses, handler)` | セッション、`handler(item)` | そのセッションの全ダウンロードを通知。itemは包んであり生ハンドルは漏れない（`getFilename/getUrl/getTotalBytes/getReceivedBytes/getSavePath/setSavePath/pause/resume/cancel/onUpdated/onDone`） |
| `loadExtension(ses, dir)` | セッション、展開済み拡張フォルダ | エンジン側の拡張ID。非永続セッションでは失敗する |
| `removeExtension(ses, electronId)` | セッション、エンジン側ID | 拡張の取り外し |

## プラットフォーム面（platform.js）

| 群 | 関数 | Androidでの対応 |
| --- | --- | --- |
| アプリ | `appPath/appVersion/appLocale/engineVersions/isPackaged/gpuFeatureStatus/quitApp/disableHardwareAcceleration/appendCommandSwitch/setFallbackUserAgent/onAppEvent/whenAppReady/requestSingleInstanceLock` | アプリ情報・ライフサイクル |
| ウィンドウ・配置 | `createWindow/createChromeView/isWindowDestroyed/focusWindow/showWindow/maximizeWindow/restoreWindow/isWindowMinimized/closeWindow/hideMenuBar/windowContentSize/nativeWindowHandle/onWindowEvent/onceWindowEvent/loadWindowUrl/addViewToWindow/removeViewFromWindow/windowChildViews/setViewBounds/viewBounds/setViewVisible/setViewBackgroundColor` | Activity＋View階層。単一ウィンドウ内配置（別ウィンドウ方式はWaylandで破綻したため廃止済み） |
| ダイアログ等 | `showSaveDialog/showOpenDialog/popupMenu/clipboardWriteText/clipboardReadText` | SAF、ネイティブメニュー、クリップボード |
| 外部で開く | `openExternal/openPath/showItemInFolder` | Intent |
| 秘密保管 | `encryptionAvailable/encryptString/decryptString` | Android Keystore（APIキー・同期トークン・保管庫の鍵ラップ） |
| 画像 | `imageFromBuffer/imageFromBitmap/imageIsEmpty/imageSize/resizeImage/imageToBitmap/imageToPng` | faviconの復号・再エンコード |
| IPC運搬路 | `ipcHandle/ipcOn` | `window.paradox` ブリッジの形は共通、運搬路だけ差し替え |

ウィンドウ生成ではsandbox＋contextIsolation＋Node無効を層で
強制する。呼び出し側で繰り返さない。

## まだ漏れているもの（LEAK）と移行計画

1. preload 3本（`preload.js` / `preload-view.js` /
   `preload-extension.js`）はElectronのcontextBridge/ipcRenderer
   を直接使う。レンダラー側の `window.paradox` の形自体は
   エンジン非依存なので、Androidでは同じ形のブリッジを用意する。
   ページ側preload（UA細工、ログイン情報キャプチャ橋）は
   Chromiumパッチでのスクリプト注入に置き換わる。
2. タブイベントの名前と引数の形、リクエスト傍受の
   `details`（`webContentsId` 等）は当面エンジンの形のまま。
   Android実装時に必要なら正規化する。
3. 自動更新（`update.js` / `update-helper.js`）とWindows Hello
   （`hello.js`）はデスクトップ固有。Androidでは配布方式と
   生体認証に合わせて別実装。
4. ファイルシステム直接操作（状態JSON、partition実体の削除）は
   本体に残る。partition実体の場所はエンジン管理なので、
   Androidでは削除をAPI経由に寄せる必要がある。

## 拡張機能向けParadoX API（window.paradox）

Chrome拡張機能からParadoX固有の情報と操作に触れるAPI。
派生ブラウザが同じ仕様を実装できるよう、ここが正本。
拡張機能ページ（ポップアップ／オプションページ）をParadoXが
開いたときに `window.paradox` が注入される。コンテンツ
スクリプトとバックグラウンドでは使えない。すべての
メソッドはPromiseを返し、権限不足・対象なしはrejectする
（`events.poll` の権限外タイプ除外だけは例外。下記）。

### 権限

`manifest.json` の `permissions` に書く（追加前の確認画面に
日本語ラベルで表示される）。`optional_permissions` は
許可扱いにならない。

| 権限 | 確認画面ラベル | できること |
| --- | --- | --- |
| `paradoxRead` | ParadoXのツリー・タブ・セクションの読み取り | ツリー・タブ・セクションの読み取り、`tab.*` / `tree.*` / `section.*` / `mode.*` イベント |
| `paradoxWrite` | ParadoXのツリー移動・タブ・セクションの操作 | ツリー移動・タブ・セクションの操作（`paradoxRead` の範囲も含む） |
| `paradoxLibrary` | ParadoXの書庫の読み取り | `library.list`、`library.*` イベント |
| `paradoxBookmarks` | ParadoXのブックマークの読み取り | `bookmark.*` イベント |
| `paradoxDownloads` | ParadoXのダウンロードの読み取り | `download.*` イベント |
| `paradoxLibraryTags` | 書庫へ保存するとき、ページのタグを読み取る | 書庫タグフック（下記）。`window.paradox` のメソッドは増えない |

領域は分離している。`paradoxRead` / `paradoxWrite` では書庫・
ブックマーク・ダウンロードは読めず、逆も同じ。

### 書庫タグフック（paradoxLibraryTags）

書庫へ保存するとき、ページに付いたタグをメモへ自動で
入れるためのフック。拡張は抽出スクリプトを宣言するだけ
で、本体が保存の瞬間に実行する。サンプルは
`samples/paradox-otapix/`（OtaPix）。

manifestの宣言:

```json
{
  "permissions": ["paradoxLibraryTags"],
  "host_permissions": ["<all_urls>"],
  "paradox": {
    "library_tags": {
      "matches": ["<all_urls>"],
      "js": "tags.js"
    }
  }
}
```

- `permissions` に `paradoxLibraryTags` が必須。
  `optional_permissions` では有効にならない（他の
  ParadoX権限と同じ）。確認画面には権限ラベルと、
  `matches` の各パターンが対象サイトとして表示される
  （`<all_urls>` は「すべてのサイト」）。
- `paradox.library_tags.matches` はChromeのmatch
  patternの配列（`<all_urls>`、`https://*.example.com/*`
  等。schemeの `*` はhttp/https、hostの `*.example.com`
  はexample.com自身と全サブドメイン、pathは `*` を
  任意文字列とするglobでパス＋クエリに当てる）。
  空配列・不正な宣言はフック無しとして扱う。
- `paradox.library_tags.js` は拡張フォルダ内の相対
  パス（`.js`、フォルダ外へ出るパスは無効）。

実行と結果:

- 本体は書庫保存ダイアログを開くとき、対象タブのURLに
  `matches` のどれかが一致し、有効で
  `paradoxLibraryTags` を持つ全拡張の `js` ファイルを、
  そのタブのページ文脈で
  `(function(){ <ファイル内容> })()` の形で実行する。
  ファイルはタグ文字列の配列を `return` する。
  ページを開いただけでは実行されない。
- タイムアウト（PC版は3秒）・例外・配列でない戻り値は
  その拡張分を空として扱い、保存を止めない。
- 全拡張分を合わせて本体が整形する: 文字列のみ、
  前後の空白除去、先頭の `#` 除去、空白は `_` に置換、
  大文字小文字を区別しない重複除去（先勝ち）、
  最大30件・各100文字。
- 整形済みタグはメモ末尾へ `#tag1 #tag2` の1行として
  追記した形で保存ダイアログのメモ欄へ事前入力される。
  既存メモは保持し、既に同じタグがメモにあれば
  重複させない。利用者が見て編集でき、保存を
  キャンセルすれば何も残らない。
- モード境界: 書庫自体が全モード共通リストのため、
  シークレット／一時タブからの保存でも同じく動く。
  抽出はそのタブのページ文脈で行い、結果はメモ欄への
  事前入力だけに使う。

他OS（Android/iOS）で実装する場合も、宣言の形・
match patternの意味・整形規則・「保存ダイアログの
メモ欄へ事前入力し、利用者が編集できる」形を
揃えること。抽出ファイルはプラットフォーム共通に
使えるよう、ページ文脈の `document` / `location`
だけに依存させる（`chrome.*` や `window.paradox` は
使わない）。

### モード境界

タブ・ツリー・セクションのデータと操作は、拡張機能ページを
開いたモードの範囲だけ。通常モードの拡張にシークレット／
一時モードのタブやツリーは見えず、逆も同じ。一時モードでは
開いた元のタブだけが対象。

例外は書庫とブックマーク。どちらもモード別ではなく単一
リストなので、`paradoxLibrary` / `paradoxBookmarks` を許可
された拡張には、どのモードから開いても同じリストと
イベントが返る。シークレット／一時タブから書庫へ入れた
項目も含まれる（`library.saved` / `library.updated` の
payloadに保存元 `mode` が入る）。外部へ送るかどうかは、
プレビュー等でユーザーが決める前提の設計。

### メソッド（すべてPromise）

| メソッド | 権限 | 戻り値 |
| --- | --- | --- |
| `paradox.version()` | なし | `{api, app, mode}` |
| `paradox.tabs.list()` | read | タブ一覧 `[{id, mode, sectionId, active, currentNodeId, title, url}]` |
| `paradox.tabs.current()` | read | 開いた元のタブ |
| `paradox.tree.get(tabId?)` | read | `{tabId, rootId, currentNodeId, nodes:[{id, parentId, children, title, url, createdAt, lastOpenedAt, pinned, permanent}]}` |
| `paradox.sections.list()` | read | `[{id, name, active, tabCount}]` |
| `paradox.tree.jump(tabId, nodeId)` | write | 移動後のタブ情報 |
| `paradox.tabs.open(url, {sectionId})` | write | 新規タブ情報（同じモードで開く） |
| `paradox.tabs.activate(tabId)` | write | タブ情報 |
| `paradox.tabs.close(tabId)` | write | `{closed}` |
| `paradox.sections.activate(sectionId)` | write | `{sectionId}` |
| `paradox.library.list({limit})` | library | 書庫項目 `[{id, title, url, description, sectionPath, memo, savedAt}]`。保存日時の新しい順、既定100件・上限500件 |
| `paradox.events.poll({since, types, limit})` | タイプごと | `{events, cursor}`（下記） |

### イベント（events.poll）

```js
const { events, cursor } = await window.paradox.events.poll({
  since: lastCursor,              // 最後に受け取ったid（初回は0）
  types: ['library.saved'],       // 省略時は全タイプ
  limit: 100                      // 既定100、上限500
});
```

イベントは `{id, type, at, mode, tabId?, payload}`。

- `id` はセッション内の単調増加の通し番号。`cursor` は
  返した最後のイベントの `id`（何も返らなければ `since`
  のまま）。保存して次回の `since` に渡す。
- キューは上限500件のリングバッファ（メモリ内のみ。
  永続化も同期もしない）。古いイベントは捨てられるので、
  長くpollしないと取りこぼす。取りこぼしが困る用途は
  `library.list` 等の現在状態と併用する。
- `types` で要求しても権限のないタイプはエラーにせず
  除外する。全タイプが権限外なら空が返る。
- payloadは最小限のメタ情報のみ。本文・Cookie・
  パスワード・検索語句・ローカル保存パスは含まない。
- 起動時の状態復元・シード・同期マージでは発生しない。
  初期化完了後のユーザー操作だけがemitされる。

| タイプ | 権限 | payload | モード範囲 |
| --- | --- | --- | --- |
| `library.saved` | library | 書庫項目＋`mode`（保存元） | 全モード |
| `library.updated` | library | 書庫項目＋`mode`（保存元） | 全モード |
| `library.removed` | library | 書庫項目 | 全モード |
| `bookmark.added` | bookmarks | `{id, title, url}` | 全モード |
| `bookmark.removed` | bookmarks | `{id, title, url}` | 全モード |
| `download.completed` | downloads | `{filename, url, totalBytes, state}` | 開いたモードのみ。一時モードでは返らない（どの一時タブのものか特定できないため） |
| `tab.created` | read | `{tabId, mode, sectionId}` | 開いたモードのみ。一時は自タブのみ |
| `tab.closed` | read | `{tabId, mode, sectionId}` | 開いたモードのみ。一時は自タブのみ |
| `tree.nodeAdded` | read | `{tabId, nodeId, parentId, title, url}` | 開いたモードのみ。一時は自タブのみ |
| `tree.jumped` | read | `{tabId, nodeId, parentId, title, url}` | 開いたモードのみ。一時は自タブのみ |
| `section.created` | read | `{sectionId, name, mode}` | 開いたモードのみ |
| `section.renamed` | read | `{sectionId, name, mode}` | 開いたモードのみ |
| `section.removed` | read | `{sectionId, name, mode}` | 開いたモードのみ |
| `mode.switched` | read | `{from, to}` | イベントの `mode` は移動先 `to`。移動先モードで開いた拡張にだけ返る |

補足:

- `tree.nodeAdded` は遷移で新しいノードが伸びたときだけ。
  タイトル更新・リダイレクトの上書き・`tree.jumped` では
  出ない。`tab.created` のpayloadにURLは含めない（遷移は
  `tree.nodeAdded` 側）。
- `tab.closed` はセクション削除で一緒に消えたタブ分も
  出る。閉じたタブの復元は `tab.created`。
- `download.completed` の `mode` はダウンロード開始時の
  partitionから判定する。保存パスは含めない。
- 書庫項目は `{id, title, url, description, sectionPath,
  memo, savedAt}`。

サンプル拡張機能: `samples/paradox-tree-sample/`
（ツリー表示＋クリック移動）、
`samples/paradox-discord-archive/`
（書庫→キーワード抽出→Discord、確認して送る）、
`samples/paradox-otapix/`
（書庫タグフックでページのタグをメモへコピー）。
