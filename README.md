# 地震観測モニタ iOS v1.0.0

[Android 版](https://github.com/B24023/Earthquake-Monitor-Android/tree/4150b3bd619ba824b25e5d56a1ed602700f38be9)の画面と地図を使った iPhone・iPad アプリです。iOS / iPadOS 16 以降に対応します。

- 気象庁の地震一覧を表示中に25秒ごとに取得します。震央と観測震度の地図、最近の地震、地点名検索、震源周辺と全国の切り替えを利用できます。
- 画面の最上部に、気象庁が発表した北海道・三陸沖後発地震注意情報と南海トラフ地震臨時情報の発表日時・区分を表示します。調査終了や取消も反映し、取得できないときは前回の取得時点を示します。[北海道・三陸沖の発表](https://www.jma.go.jp/bosai/nceq/) · [南海トラフの発表](https://www.jma.go.jp/bosai/nteq/)
- 「津波警報」ページは、気象庁の VTSE41 電文の公開 JSON から大津波警報・津波警報・津波注意報と解除を表示します。予報区ごとの到達予想時刻・予想される高さも確認できます。[気象庁の津波情報](https://www.jma.go.jp/bosai/map.html#contents=tsunami)
- P2P地震情報の緊急地震速報（警報）と震度3以上の直近の観測結果をポップアップで表示します。警報の更新・取消に対応し、気象庁の一覧への掲載時か発生から10分で閉じます。
- 初回起動時に通知許可を選べます。画面下部の「通知設定」から、バックグラウンド受信と更新通知の設定、デモ通知を開けます。

## スクリーンショット

iOSシミュレータで撮影したiPhone・iPadの画面です。地震情報は撮影時点のものを表示しています。

| iPhone | iPad |
| --- | --- |
| <img src="screenshot-iphone.png" alt="iPhoneの地震情報と震度地図" width="260"> | <img src="screenshot-ipad.png" alt="iPadの地震情報・地図・最近の地震一覧" width="500"> |

## AltStore Classic からインストール

AltStore Classic 2.0以降の「Sources（ソース）」→「＋」で、次のURLを追加してください。

```text
https://raw.githubusercontent.com/B24023/earthquake-monitor-2-iOS/main/source.json
```

[ソースJSONを開く](https://raw.githubusercontent.com/B24023/earthquake-monitor-2-iOS/main/source.json)

ソースに表示される「地震観測モニタ」を選び、「FREE」またはインストールボタンを押します。署名はAltStore Classicが行います。インストール時は、AltStore Classicで利用しているAltServerに接続できる状態にしてください。

[IPAを直接ダウンロード](https://github.com/B24023/earthquake-monitor-2-iOS/releases/download/v1.0.0/EarthquakeMonitor-1.0.0-unsigned.ipa)して、AltStore Classicの「My Apps」→「＋」から読み込む方法も利用できます。

対応環境はiOS / iPadOS 16以降です。iOSシミュレータでの起動と地震情報・地図の表示を確認しました。実機でのインストール・動作確認は未実施です。バックグラウンド通知と更新案内の利用には、下記の追加設定が必要です。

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

アプリの追加パッケージは不要です。地図はアプリに同梱しています。地震情報の取得にはインターネット接続が必要です。デモ通知は端末側で生成します。

## バックグラウンド受信と更新案内

バックグラウンド受信には、配信サーバーが Apple Push Notification service（APNs）を通じて通知を送ります。サーバーの起動方法は [PushServer の README](PushServer/README.md) にあります。更新先は日本の App Store です。

1. Apple Developer で実機用の App ID に Push Notifications を有効にし、その Bundle ID と開発チームで署名します。既定の Bundle ID は `jp.earthquakemonitor.app` です。[APNs の登録手順](https://developer.apple.com/documentation/usernotifications/registering-your-app-with-apns)
2. `Config/Monitor.local.xcconfig` を作り、配信先の HTTPS URL と署名設定を入れます。App Store の数値 ID は更新案内を有効にする場合に設定します。

```xcconfig
DEVELOPMENT_TEAM = YOUR_TEAM_ID
MONITOR_APNS_ENTITLEMENTS = Config/PushNotifications.entitlements
MONITOR_PUSH_BASE_URL = https:$(MONITOR_SLASH)$(MONITOR_SLASH)push.example.com
MONITOR_APP_STORE_ID = 1234567890
```

3. 開発署名では配信サーバーの `APNS_ENVIRONMENT` を `development` にし、TestFlight や App Store 配布では `production` にします。配信サーバーとアプリで Bundle ID と App Store ID を合わせます。
4. アプリを開き、「通知設定 → バックグラウンド受信を開始」で通知を許可します。通知の「監視を停止」からも購読を解除できます。

地震一覧・地図・アプリ表示中の速報は、APNs や App Store の設定なしで利用できます。アプリへ設定した App Store ID で新しい公開版が見つかると、表示中に App Store のアプリページを開きます。背景で更新通知を受け取るには、配信サーバーにも同じ App Store ID を設定します。

## データの出典

- [気象庁「地震情報」](https://www.jma.go.jp/bosai/map.html#contents=earthquake_map)と[気象庁ホームページの利用規約](https://www.jma.go.jp/jma/kishou/info/coment.html)
- [P2P地震情報 JSON API v2](https://www.p2pquake.net/develop/json_api_v2/)と[二次利用条件](https://www.p2pquake.net/secondary_use/)
- [Natural Earth 1:50m Admin 0 Countries v5.1.2](https://github.com/nvkelso/natural-earth-vector/tree/v5.1.2/geojson)と[利用条件](https://www.naturalearthdata.com/about/terms-of-use/)
