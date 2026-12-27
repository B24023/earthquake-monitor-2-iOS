# 地震観測モニタ iOS プッシュ通知サーバー

バックグラウンドでの通知は、[P2P地震情報の WebSocket](https://www.p2pquake.net/develop/json_api_v2/) で受信した緊急地震速報（警報）と観測最大震度5弱以上の地震情報、気象庁の津波情報、アプリ更新情報を Firebase Cloud Messaging (FCM) と APNs 経由で配信します。アプリ表示中のデータ取得は従来どおり端末が行います。

## 起動

Node.js 24 LTS を用意し、`PushServer` ディレクトリで `npm ci --omit=dev` を実行します。`.env.example` を `.env` にコピーし、次の値を設定します。

| 変数 | 設定値 |
| --- | --- |
| `GOOGLE_APPLICATION_CREDENTIALS` | Firebase Admin SDK用サービスアカウント認証ファイルのパス |
| `FIREBASE_APP_ID` | 対象 iOS アプリの Firebase App ID |
| `APP_BUNDLE_ID` | 署名済み iOS アプリの Bundle Identifier |
| `APP_STORE_ID` | 日本の App Store のアプリ ID。空欄の場合は GitHub Releases で更新を確認 |
| `HOST` / `PORT` | 待受アドレスとポート。初期値は `127.0.0.1` と `8787` |
| `DEVICE_STORE_PATH` | 購読情報の保存先。初期値は `./data/fcm-devices.json` |
| `MAX_DEVICES` | 登録端末の上限。初期値は `10000` |

```sh
node --env-file=.env server.mjs
```

本番では systemd などで常時起動し、HTTPS リバースプロキシから `127.0.0.1:8787` に転送します。Firebase の Cloud Messaging 設定に署名環境に対応する APNs キーを登録してください。購読ファイルと同じディレクトリの `account-deletions.json` はアカウント削除の再試行に用いるため、永続ディスクに保存します。TLS プロキシでリクエスト頻度を制限し、端末識別子を含むパスをアクセスログから除外します。認証ファイルと購読情報へのアクセスは運用アカウントに限定します。

## 接続と動作確認

- `GET /healthz` は P2P地震情報に接続中なら `200`、再接続中なら `503` を返します。
- `PUT /v1/devices/<FID>` は Firebase App Check と匿名 Firebase ID トークンを検証し、`Content-Type: application/json` で `{"warnings":true,"updates":false,"appVersion":"1.1.1"}` を受け付けます。初回登録には FCM で送る所有権確認コードが必要です (`428`)。設定を保存すると `204`、別アカウントの所有端末には `409` を返します。両方の通知を無効にした端末は通知対象から外れます。
- `DELETE /v1/account` は App Check、匿名認証、削除確認キーを検証し、アカウントに関連する登録と Firebase Auth ユーザーを削除します。完了済み操作は同じ削除確認キーで再試行できます。
- `warnings` が有効な端末からメインの津波予報区 `tsunamiRegion` と任意のサブ予報区 `tsunamiSubregions`（配列、最大2件、メインを含め重複不可）を受け取ります。メインのみの旧形式も使えます。登録がある場合は、気象庁の津波報を25秒ごとに確認し、同時に該当する地域と警報・注意報の種類を1通にまとめて配信します。起動時は `PushServer` と同じ階層に `Resources` を配置してください。
- 更新は起動時と10分ごとに確認し、App Storeの公開版照会のキャッシュを回避します。公開版がインストール済みの版より新しい場合に更新通知を配信し、通知が受理された版を記録して重複を防止します。

`node --test registration.test.mjs tsunami.test.mjs update.test.mjs hazard-reports.test.mjs` で登録、削除、津波配信、更新通知、気象・火山情報の解析を検証できます。実機では iOS の通知を許可して「バックグラウンド受信を開始」を選び、サーバー登録を確認してからアプリを閉じ、実際の災害情報と区別できるテスト通知を対象端末だけに送信します。
