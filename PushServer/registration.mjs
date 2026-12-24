import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const proofPattern = /^[a-f0-9]{64}$/;
const challengeLifetime = 5 * 60_000;
const challengeResend = 60_000;

export class RequestError extends Error {
    constructor(status) {
        super(`HTTP ${status}`);
        this.status = status;
    }
}

export class Registration {
    #pending = Promise.resolve();
    #challenges = new Map();

    constructor(store, fcm, appId, file, deletions, maxDevices) {
        this.store = store;
        this.fcm = fcm;
        this.appId = appId;
        this.file = file;
        this.deletions = deletions;
        this.maxDevices = maxDevices;
    }

    static async open(store, fcm, appId, file, maxDevices) {
        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
        let entries = [];
        try {
            entries = JSON.parse(await readFile(file, "utf8"));
        } catch (error) {
            if (error.code !== "ENOENT") throw error;
        }
        if (!Array.isArray(entries) || entries.some(entry => !Array.isArray(entry) || !proofPattern.test(entry[0])
                || !entry[1] || (entry[1].complete !== true && typeof entry[1].uid !== "string"))) {
            throw new Error("Account deletion records are invalid.");
        }
        const registration = new Registration(store, fcm, appId, file, new Map(entries), maxDevices);
        for (const [key, receipt] of registration.deletions) {
            if (receipt.complete) continue;
            await store.deleteAccountDevices(receipt.uid);
            try {
                await registration.#finishDeletion(key, receipt.uid);
            } catch {
                console.warn("Pending account deletion will be retried on the next request.");
            }
        }
        return registration;
    }

    async verifyApp(headers) {
        const token = headers["x-firebase-appcheck"];
        if (typeof token !== "string" || !token) throw new RequestError(401);
        let claims;
        try {
            claims = await this.fcm.appCheck.verifyToken(token);
        } catch {
            throw new RequestError(401);
        }
        if (claims.appId !== this.appId) throw new RequestError(403);
    }

    async #identity(headers) {
        const bearer = headers.authorization;
        const token = typeof bearer === "string" && /^Bearer (\S+)$/.exec(bearer)?.[1];
        if (!token) throw new RequestError(401);
        let claims;
        try {
            claims = await this.fcm.auth.verifyIdToken(token, true);
        } catch {
            throw new RequestError(401);
        }
        if (claims.firebase?.sign_in_provider !== "anonymous") throw new RequestError(403);
        return claims.uid;
    }

    #serialize(operation) {
        const result = this.#pending.then(operation);
        this.#pending = result.catch(() => {});
        return result;
    }

    async #saveDeletion(key, receipt) {
        const entries = new Map(this.deletions);
        entries.set(key, receipt);
        const temporary = `${this.file}.tmp`;
        await writeFile(temporary, JSON.stringify([...entries]), { mode: 0o600, flush: true });
        await rename(temporary, this.file);
        this.deletions = entries;
    }

    #isDeleting(uid) {
        return [...this.deletions.values()].some(receipt => receipt.uid === uid);
    }

    register(headers, fid, preferences) {
        return this.#serialize(async () => {
            const uid = await this.#identity(headers);
            if (this.#isDeleting(uid)) throw new RequestError(403);
            const owner = this.store.get(fid)?.ownerUid;
            if (owner && owner !== uid) throw new RequestError(409);
            if (!owner) await this.#verifyOwnership(headers, uid, fid);
            await this.store.setPreferences(fid, preferences, uid);
        });
    }

    async #verifyOwnership(headers, uid, fid) {
        const now = Date.now();
        for (const [key, challenge] of this.#challenges) {
            if (challenge.expiresAt <= now) this.#challenges.delete(key);
        }
        const key = `${fid}:${uid}`;
        let challenge = this.#challenges.get(key);
        const proof = headers["x-device-proof"];
        if (challenge && typeof proof === "string" && proofPattern.test(proof)
                && timingSafeEqual(Buffer.from(proof, "hex"), Buffer.from(challenge.proof, "hex"))) {
            this.#challenges.delete(key);
            return;
        }
        if (!challenge) {
            if (this.#challenges.size >= this.maxDevices) throw new RequestError(429);
            // One pending challenge per destination avoids repeated prompts from other accounts.
            if ([...this.#challenges.values()].some(item => item.fid === fid && now - item.sentAt < challengeResend)) {
                throw new RequestError(428);
            }
            challenge = { fid, proof: randomBytes(32).toString("hex"), expiresAt: now + challengeLifetime, sentAt: 0 };
            this.#challenges.set(key, challenge);
        }
        if (now - challenge.sentAt >= challengeResend) {
            challenge.sentAt = now;
            const result = await this.fcm.send(fid, {
                payload: { aps: { alert: { title: "通知登録の確認", body: "アプリを開いて通知登録を完了してください。" } },
                    kind: "ownership", fid, proof: challenge.proof },
                collapseId: `ownership-${fid}`,
                expiration: Math.floor(challenge.expiresAt / 1000), priority: "10",
            });
            if (result.status !== 200) throw new RequestError(503);
        }
        throw new RequestError(428);
    }

    deleteAccount(headers) {
        return this.#serialize(async () => {
            const nonce = headers["x-deletion-key"];
            if (typeof nonce !== "string" || !proofPattern.test(nonce)) throw new RequestError(400);
            const key = createHash("sha256").update(nonce).digest("hex");
            const existing = this.deletions.get(key);
            if (existing?.complete) return;
            if (existing) return this.#finishDeletion(key, existing.uid);
            const uid = await this.#identity(headers);
            if (this.#isDeleting(uid)) throw new RequestError(409);
            await this.#saveDeletion(key, { uid });
            await this.#finishDeletion(key, uid);
        });
    }

    async #finishDeletion(key, uid) {
        await this.store.deleteAccountDevices(uid);
        for (const challengeKey of this.#challenges.keys()) {
            if (challengeKey.endsWith(`:${uid}`)) this.#challenges.delete(challengeKey);
        }
        try {
            await this.fcm.auth.deleteUser(uid);
        } catch (error) {
            if (error.code !== "auth/user-not-found") throw error;
        }
        await this.#saveDeletion(key, { complete: true });
    }
}
