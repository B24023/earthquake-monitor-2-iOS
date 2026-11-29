import { createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { connect, constants, sensitiveHeaders } from "node:http2";

const requestTimeoutMs = 8_000;

function base64url(value) {
    return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export class APNs {
    #config;
    #key;
    #session;
    #jwt;
    #signedAt = 0;
    #closed = false;

    constructor(config) {
        this.#config = config;
        this.#key = createPrivateKey(readFileSync(config.keyPath));
        if (this.#key.asymmetricKeyType !== "ec" || this.#key.asymmetricKeyDetails.namedCurve !== "prime256v1") {
            throw new Error("APNS_KEY_PATH must contain an Apple P-256 APNs private key.");
        }
    }

    #authorization() {
        const now = Math.floor(Date.now() / 1_000);
        if (!this.#jwt || now - this.#signedAt >= 45 * 60 || now < this.#signedAt) {
            const header = base64url({ alg: "ES256", kid: this.#config.keyId });
            const claims = base64url({ iss: this.#config.teamId, iat: now });
            const unsigned = `${header}.${claims}`;
            const signature = sign("sha256", Buffer.from(unsigned), {
                key: this.#key,
                dsaEncoding: "ieee-p1363",
            }).toString("base64url");
            this.#jwt = `${unsigned}.${signature}`;
            this.#signedAt = now;
        }
        return `bearer ${this.#jwt}`;
    }

    #connection() {
        if (this.#closed) throw new Error("APNs provider is closed.");
        if (!this.#session || this.#session.closed || this.#session.destroyed) {
            const origin = this.#config.environment === "development"
                ? "https://api.sandbox.push.apple.com"
                : "https://api.push.apple.com";
            const session = connect(origin, { minVersion: "TLSv1.2" });
            session.on("error", () => session.destroy());
            session.on("goaway", () => session.close());
            this.#session = session;
        }
        return this.#session;
    }

    send(deviceToken, notification) {
        return new Promise((resolve, reject) => {
            const { payload, expiration, collapseId, priority } = notification;
            const body = JSON.stringify(payload);
            const stream = this.#connection().request({
                ":method": "POST",
                ":path": `/3/device/${deviceToken}`,
                "authorization": this.#authorization(),
                "apns-topic": this.#config.topic,
                "apns-push-type": "alert",
                "apns-priority": priority,
                "apns-expiration": String(expiration),
                "apns-collapse-id": collapseId,
                "content-type": "application/json",
                "content-length": Buffer.byteLength(body),
                [sensitiveHeaders]: ["authorization"],
            });
            let status;
            let response = "";
            const timeout = setTimeout(() => {
                stream.close(constants.NGHTTP2_CANCEL);
                reject(new Error("APNs request timed out."));
            }, requestTimeoutMs);
            stream.setEncoding("utf8");
            stream.on("response", (headers) => { status = headers[":status"]; });
            stream.on("data", (chunk) => { response += chunk; });
            stream.once("error", reject);
            stream.once("end", () => {
                let error = {};
                try {
                    if (response) error = JSON.parse(response) ?? {};
                } catch {
                    // The HTTP status determines retry behavior even if the body is unreadable.
                }
                if (status) resolve({ status, reason: error.reason, timestamp: error.timestamp });
                else reject(new Error("APNs closed the stream without a response."));
            });
            stream.once("close", () => {
                clearTimeout(timeout);
                reject(new Error("APNs closed the stream."));
            });
            stream.end(body);
        });
    }

    close() {
        this.#closed = true;
        this.#session?.destroy();
    }
}
