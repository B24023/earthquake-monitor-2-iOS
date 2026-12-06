# 地震観測モニタ iOS プッシュ通知サーバー

iOS がバックグラウンドにある間、このサーバーが [P2P地震情報の WebSocket](https://www.p2pquake.net/develop/json_api_v2/) から緊急地震速報（警報）を受け取り、購読中の端末へ APNs で補助通知を送ります。気象庁の地震一覧とアプリ表示中の速報は、端末がそれぞれの配信元から取得します。

## 起動

Node.js 22 以降を用意します。`PushServer` ディレクトリで `.env.example` を `.env` にコピーし、次の値を設定します。

| 変数 | 設定値 |
| --- | --- |
| `APNS_ENVIRONMENT` | Xcode の開発署名は `development`、TestFlight・App Store は `production` |
| `APNS_TEAM_ID` | Apple Developer の Team ID |
| `APNS_KEY_ID` | APNs の認証キー ID |
| `APNS_KEY_PATH` | サーバー上の APNs 認証キー（`.p8`）へのパス |
| `APNS_TOPIC` | 署名済み iOS アプリの Bundle Identifier |
| `APP_STORE_ID` | 日本の App Store に掲載されるアプリの数値 ID。空欄の場合は GitHub Releases で更新を確認 |
| `HOST` / `PORT` | 待受アドレスとポート。初期値は `127.0.0.1` と `8787` |
| `DEVICE_STORE_PATH` | 購読情報の保存先。初期値は `./data/devices.json` |
| `MAX_DEVICES` | 購読端末の上限。初期値は `10000` |

```sh
node --env-file=.env server.mjs
```

本番ではプロセスを常時起動し、HTTPS リバースプロキシから `127.0.0.1:8787` に転送します。アプリに設定する接続先には HTTPS の公開 URL を指定します。アプリの署名とサーバーの APNs 環境を合わせ、開発と本番で購読データを分けます。[APNs 認証と接続の仕様](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns)

購読ファイルは永続ディスク上に保存します。単一プロセスでファイルを管理します。TLS プロキシには適切なリクエスト頻度制限を設け、端末トークンを含むパスをアクセスログから除外します。認証キーと購読ファイルの読み取り権限は運用アカウントに限定してください。

## 接続と動作確認

`GET /healthz` は P2P地震情報に接続中なら `200`、再接続中なら `503` を返します。レスポンスの `warningConnected` に接続状態が入ります。

`PUT /v1/devices/<APNsトークン>` は `Content-Type: application/json` で `{"warnings":true,"updates":false,"appVersion":"1.0.0"}` を受け付け、設定を保存すると `204` を返します。`warnings` と `updates` が両方 `false` の場合、サーバーから購読情報を削除します。`appVersion` は任意で、アップデート通知の判定に使います。サーバーは購読トークン、各通知の選択、アプリのバージョン、登録時刻、通知済みの更新バージョンを保存します。

`warnings` が有効な端末から `tsunamiRegion` を受け取った場合は、気象庁の津波報を25秒ごとに確認し、登録先の新しい警報・注意報を配信します。サーバーを起動するときは `PushServer` と同じ階層にリポジトリの `Resources` を配置してください。

更新は起動時と1時間ごとに確認し、公開版がインストール済みの版より新しい場合に更新通知を配信します。[App Store の Lookup API](https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/LookupExamples.html)

署名済みのアプリを実機にインストールし、iOS の通知を許可して「バックグラウンド受信を開始」を選びます。「デモ通知を表示」で iOS の通知表示を確認できます。APNs 経路の確認には、[Apple の Push Notifications Console](https://developer.apple.com/notifications/push-notifications-console/) で開発環境の端末トークンにテスト通知を送信できます。
