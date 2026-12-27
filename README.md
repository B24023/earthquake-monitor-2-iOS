# 地震観測モニタ iOS v1.3.1

[Android 版](https://github.com/B24023/Earthquake-Monitor-Android)の画面と地図を使った iPhone・iPad アプリです。iOS / iPadOS 16 以降に対応します。

- 気象庁の地震一覧を表示中に25秒ごとに取得します。震央と観測震度の地図、最近の地震、地点名検索、震源周辺と全国の切り替えを利用できます。
- 画面の最上部に、気象庁が発表した北海道・三陸沖後発地震注意情報と南海トラフ地震臨時情報の発表日時・区分を表示します。北海道・三陸沖の情報は気象庁の本文にある地震発生時刻から168時間経過後の正時を呼びかけ終了の目安とし、終了の12時間後に上部の表示を消します。本文を取得できないときは発表時刻を基準にします。調査終了や取消も反映し、取得できないときは前回の取得時点を示します。[北海道・三陸沖の発表](https://www.jma.go.jp/bosai/nceq/) · [南海トラフの発表](https://www.jma.go.jp/bosai/nteq/)
- 「津波警報」ページは、気象庁の VTSE41 電文の公開 JSON から大津波警報・津波警報・津波注意報と解除を表示します。予報区ごとの到達予想時刻・予想される高さも確認できます。[気象庁の津波情報](https://www.jma.go.jp/bosai/map.html#contents=tsunami)
- 津波警報の隣の「気象・水害」タブで、気象庁の指定河川洪水予報と大雨警報・注意報を確認できます。
- 「地域登録」で市町村名を検索し、津波予報区をメイン1件、サブ2件の計3件まで登録できます。従来の登録先はメインとして引き継ぎます。「津波警報」タブで一覧を確認でき、「地域登録」でメインの切り替え、変更、解除ができます。登録先の警報・注意報はアプリ全体に表示し、3種類の表示テストを利用できます。バックグラウンド受信を有効にした場合は、選んだ予報区のコードを通知サーバーに登録します。[気象庁の予報区対応表](https://www.jma.go.jp/jma/kishou/know/jishin/joho/tsunami-yohoku.html)
- 上部のタブは1行に並び、左右にスワイプできます。画面下の「設定」で、上部に表示する「気象・水害」「土砂災害」「大雪」「火山」「高波」を個別に選べます。初期状態は「気象・水害」のみがオンです。「地震観測」「地震ニュース」「津波警報」は常に表示されます。
- 「土砂災害」「大雪」「高波」は[気象庁の警報・注意報](https://www.jma.go.jp/bosai/warning/)、「火山」は[噴火警報・火口周辺警報](https://www.jma.go.jp/bosai/map.html#contents=volcano)を全国分表示します。高波は波浪が対象です。4タブは閲覧用で、表示中に約1分ごとに更新します。
- 「地震ニュース」では、気象庁の公開電文を種類で絞り込み、発表文を読めます。緊急地震速報は P2P地震情報の警報と気象庁の予報公開履歴を掲載します。[気象庁の公開 XML](https://xml.kishou.go.jp/xmlpull.html)
- P2P地震情報の緊急地震速報（警報）と震度3以上の直近の観測結果をポップアップで表示します。警報の更新・取消に対応し、気象庁の一覧への掲載時か発生から10分で閉じます。
- 初回起動時に通知許可を選べます。画面下部の「通知設定」から、バックグラウンド受信と更新通知の設定、デモ通知を開けます。

## スクリーンショット

iOSシミュレータで撮影したiPhone・iPadの画面です。地震情報は撮影時点のものを表示しています。

| iPhone | iPad |
| --- | --- |
| <img src="screenshot-iphone.png" alt="iPhoneの地震情報と震度地図" width="260"> | <img src="screenshot-ipad.png" alt="iPadの地震情報・地図・最近の地震一覧" width="500"> |

## App Store からインストール

[App Storeで地震観測モニターを開く](https://apps.apple.com/jp/app/id6844469297)

## AltStore Classic から 1.1.0 をインストール

AltStore Classic 2.0以降の「Sources（ソース）」→「＋」で、次のURLを追加してください。

```text
https://raw.githubusercontent.com/B24023/earthquake-monitor-2-iOS/main/source.json
```

[ソースJSONを開く](https://raw.githubusercontent.com/B24023/earthquake-monitor-2-iOS/main/source.json)

ソースに表示される「地震観測モニタ」を選び、「FREE」またはインストールボタンを押します。署名はAltStore Classicが行います。インストール時は、AltStore Classicで利用しているAltServerに接続できる状態にしてください。

[IPAを直接ダウンロード](https://github.com/B24023/earthquake-monitor-2-iOS/releases/download/v1.1.0/EarthquakeMonitor-1.1.0-unsigned.ipa)して、AltStore Classicの「My Apps」→「＋」から読み込む方法も利用できます。

対応環境は iOS / iPadOS 16 以降です。実機でのインストール・動作確認は未実施です。バックグラウンド通知の利用には、下記の追加設定が必要です。

配布情報は [`source.json`](source.json) で管理しています。次回の公開時には、新しいIPAに合わせてバージョン・ビルド番号・ダウンロードURL・容量・SHA-256・権限情報を更新します。[AltStoreの公式仕様](https://faq.altstore.io/developers/make-a-source)

## ビルドと起動

1. Mac の Xcode で `EarthquakeMonitor.xcodeproj` を開きます。
2. `EarthquakeMonitor` スキームと iPhone シミュレータを選び、Run を押します。
3. 実機で実行する場合は、ターゲットの **Signing & Capabilities** で Apple Developer のチームを選びます。

コマンドラインでのシミュレータビルドは次のとおりです。

```sh
xcodebuild -project EarthquakeMonitor.xcodeproj \
  -scheme EarthquakeMonitor \
  -destination 'generic/platform=iOS Simulator' \
  CODE_SIGNING_ALLOWED=NO build
```

Firebase SDK は Xcode の Swift Package Manager が取得します。地図はアプリに同梱しています。地震情報の取得にはインターネット接続が必要です。デモ通知は端末側で生成します。

## バックグラウンド受信と更新案内

バックグラウンド受信には、配信サーバーが Firebase Cloud Messaging と APNs を通じて通知を送ります。サーバーの起動方法は [PushServer の README](PushServer/README.md) にあります。

1. Apple Developer で実機用の App ID に Push Notifications を有効にし、その Bundle ID と開発チームで署名します。既定の Bundle ID は `jp.earthquakemonitor.app` です。[APNs の登録手順](https://developer.apple.com/documentation/usernotifications/registering-your-app-with-apns)
2. Firebase コンソールで対象の iOS アプリを登録し、取得した `GoogleService-Info.plist` を `Config/GoogleService-Info.plist` に置きます。ファイルと Xcode ターゲットの Bundle ID を合わせます。
3. `Config/Monitor.local.xcconfig` を作り、配信先の HTTPS URL と署名設定を入れます。日本の App Store の数値 ID も設定できます。

```xcconfig
DEVELOPMENT_TEAM = YOUR_TEAM_ID
MONITOR_APNS_ENTITLEMENTS = Config/PushNotifications.entitlements
MONITOR_PUSH_BASE_URL = https:$(MONITOR_SLASH)$(MONITOR_SLASH)push.example.com
MONITOR_APP_STORE_ID = 1234567890
```

4. Firebase で匿名認証と App Check の App Attest を設定し、配布環境に対応する APNs キーを Cloud Messaging に登録します。配信サーバーとアプリで Firebase App ID、Bundle ID、App Store ID を合わせます。
5. アプリを開き、「通知設定 → バックグラウンド受信を開始」で通知を許可します。通知の「監視を停止」からも購読を解除できます。

地震一覧・地図・アプリ表示中の速報は、APNs の設定なしで利用できます。GitHub Releases で新しい IPA が見つかると、表示中に Release ページを開きます。App Store ID を設定した場合は日本の App Store で更新を確認します。

## データの出典

- [気象庁「地震情報」](https://www.jma.go.jp/bosai/map.html#contents=earthquake_map)と[気象庁ホームページの利用規約](https://www.jma.go.jp/jma/kishou/info/coment.html)
- [P2P地震情報 JSON API v2](https://www.p2pquake.net/develop/json_api_v2/)と[二次利用条件](https://www.p2pquake.net/secondary_use/)
- [Natural Earth 1:50m Admin 0 Countries v5.1.2](https://github.com/nvkelso/natural-earth-vector/tree/v5.1.2/geojson)と[利用条件](https://www.naturalearthdata.com/about/terms-of-use/)
