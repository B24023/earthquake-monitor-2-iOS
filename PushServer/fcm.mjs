
import {
    initializeApp,
    applicationDefault
} from "firebase-admin/app";

import {
    getMessaging
} from "firebase-admin/messaging";
import { getAuth } from "firebase-admin/auth";
import { getAppCheck } from "firebase-admin/app-check";

export class FCM {
    #messaging;

    constructor(config) {
        const app = initializeApp({
            credential: applicationDefault()
        });

        this.#messaging = getMessaging(app);
        this.auth = getAuth(app);
        this.appCheck = getAppCheck(app);

        console.info("[FCM] Firebase Admin SDK initialized.");
    }

    async send(fid, notification) {
        const {
            payload,
            expiration,
            collapseId,
            priority
        } = notification;

        try {
            const messageId = await this.#messaging.send({
                fid: fid,

                apns: {
                    headers: {
                        "apns-push-type": "alert",
                        "apns-priority": String(priority ?? 10),
                        "apns-expiration": String(expiration),
                        "apns-collapse-id": collapseId
                    },

                    payload: payload
                }
            });

            console.info("[FCM] Message accepted:", messageId);

            return {
                status: 200,
                messageId
            };

        } catch (error) {
            const code = error.code ?? "unknown";

            console.error("[FCM] Send failed:", code);

            // 無効になった端末を登録一覧から削除
            if (
                code === "messaging/registration-token-not-registered"
            ) {
                return {
                    status: 410,
                    reason: "Unregistered"
                };
            }

            // その他のエラーでは端末登録を維持
            return {
                status: 503,
                reason: code
            };
        }
    }

    close() {
        console.info("[FCM] Provider closed.");
    }
}
