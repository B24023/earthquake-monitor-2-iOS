import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DeviceStore } from "./devices.mjs";
import { Registration } from "./registration.mjs";
import { createAPI } from "./server.mjs";

test("requires app and account authentication, proves FID ownership, and retries account deletion", async () => {
    const directory = await mkdtemp(join(tmpdir(), "earthquake-registration-"));
    const storePath = join(directory, "devices.json");
    const deletionPath = join(directory, "deletions.json");
    const store = await DeviceStore.open(storePath, 10);
    const notices = [];
    const deleted = new Set();
    let failDeletion = true;
    const fcm = {
        appCheck: { verifyToken: async token => {
            if (token !== "app" && token !== "other-app") throw Error("invalid");
            return { appId: token };
        } },
        auth: {
            verifyIdToken: async (uid, checkRevoked) => {
                assert.equal(checkRevoked, true);
                if (!['alice', 'bob'].includes(uid) || deleted.has(uid)) throw Error("invalid");
                return { uid, firebase: { sign_in_provider: "anonymous" } };
            },
            deleteUser: async uid => {
                if (failDeletion) throw Error("temporary failure");
                deleted.add(uid);
            },
        },
        send: async (fid, notice) => { notices.push({ fid, notice }); return { status: 200 }; },
    };
    let registration = await Registration.open(store, fcm, "app", deletionPath, 10);
    const server = createAPI(registration, { connected: true });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const fid = "abcdefghijklmnopqrstuv";
    const base = `http://127.0.0.1:${server.address().port}`;
    const prefs = { warnings: true, updates: true, tsunamiRegion: "210", appVersion: "1.1.1" };
    const put = (headers, data = prefs) => fetch(`${base}/v1/devices/${fid}`, {
        method: "PUT", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(data),
    });
    const alice = { "X-Firebase-AppCheck": "app", Authorization: "Bearer alice" };
    const bob = { "X-Firebase-AppCheck": "app", Authorization: "Bearer bob" };
    const deletionKey = "a".repeat(64);
    const remove = headers => fetch(`${base}/v1/account`, { method: "DELETE", headers });
    try {
        assert.equal((await put({})).status, 401);
        assert.equal((await put({ ...alice, "X-Firebase-AppCheck": "other-app" })).status, 403);
        assert.equal((await put({ "X-Firebase-AppCheck": "app" })).status, 401);
        assert.equal((await put(alice)).status, 428);
        assert.equal(notices.length, 1);
        const proof = notices[0].notice.payload.proof;
        assert.equal(notices[0].notice.payload.kind, "ownership");
        assert.equal((await put({ ...bob, "X-Device-Proof": proof })).status, 428);
        assert.equal((await put({ ...alice, "X-Device-Proof": "0".repeat(64) })).status, 428);
        assert.equal((await put({ ...alice, "X-Device-Proof": proof })).status, 204);
        assert.equal(store.get(fid).ownerUid, "alice");
        assert.equal(store.get(fid).tsunamiRegion, "210");
        assert.equal((await put(alice, { ...prefs, tsunamiSubregions: ["201", "220"] })).status, 204);
        assert.deepEqual(store.get(fid).tsunamiSubregions, ["201", "220"]);
        assert.equal((await put(alice, { ...prefs, tsunamiSubregions: ["210"] })).status, 400);
        assert.deepEqual(store.get(fid).tsunamiSubregions, ["201", "220"]);
        assert.equal((await put(bob)).status, 409);
        assert.equal((await put(alice, { warnings: false, updates: false })).status, 204);
        assert.equal(store.get(fid).ownerUid, "alice");
        assert.equal((await put(alice)).status, 204);
        assert.equal((await remove({ "X-Firebase-AppCheck": "app", "X-Deletion-Key": deletionKey })).status, 401);
        assert.equal((await remove({ ...alice, "X-Deletion-Key": deletionKey })).status, 500);
        assert.equal(store.get(fid), undefined);
        assert.equal((await put(alice)).status, 403);
        failDeletion = false;
        assert.equal((await remove({ "X-Firebase-AppCheck": "app", "X-Deletion-Key": deletionKey })).status, 204);
        assert.ok(deleted.has("alice"));
        assert.equal((await put(alice)).status, 401);
        registration = await Registration.open(store, fcm, "app", deletionPath, 10);
        await registration.deleteAccount({ "x-deletion-key": deletionKey });
        assert.equal(store.get(fid), undefined);
    } finally {
        await new Promise(resolve => server.close(resolve));
        await rm(directory, { recursive: true, force: true });
    }
});
