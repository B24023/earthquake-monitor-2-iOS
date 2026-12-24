import {
    initializeApp,
    applicationDefault
} from "firebase-admin/app";

import {
    getMessaging
} from "firebase-admin/messaging";

const fid = process.argv[2];

if (!fid) {
    console.error("[ERROR] FIDを指定してください。");
    process.exit(1);
}

try {
    initializeApp({
        credential: applicationDefault()
    });

    console.log("[INFO] Firebase初期化完了");
    console.log("[INFO] FCMテスト通知送信開始");

    const result = await getMessaging().send({
        fid: fid,

        notification: {
            title: "地震観測モニタ",
            body: "FCMの通知テストです。実際の地震情報ではありません。"
        },

        apns: {
            headers: {
                "apns-push-type": "alert",
                "apns-priority": "10",
                "apns-expiration": String(
                    Math.floor(Date.now() / 1000) + 60
                )
            },
            payload: {
                aps: {
                    sound: "default"
                }
            }
        }
    });

    console.log("[SUCCESS] FCM送信受付成功");
    console.log("[MESSAGE ID]", result);

} catch (error) {
    console.error("[ERROR]", error.code);
    console.error("[DETAIL]", error.message);
    process.exitCode = 1;
}
