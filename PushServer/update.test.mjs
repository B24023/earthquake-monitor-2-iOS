import assert from "node:assert/strict";
import test from "node:test";
import { lookupVersion, sendUpdates } from "./delivery.mjs";

const config = { appStoreID: "6844469297", topic: "jp.earthquakemonitor.app" };
const publishedVersion = "1.1.2";
const minute = 60_000;
function publicLookup(url, options) {
    assert.equal(url.origin, "https://itunes.apple.com");
    assert.equal(url.pathname, "/lookup");
    assert.equal(url.searchParams.get("id"), config.appStoreID);
    assert.equal(url.searchParams.get("country"), "jp");
    assert.equal(url.searchParams.get("entity"), "software");
    assert.match(url.searchParams.get("_"), /^\d+$/);
    assert.equal(options.cache, "no-store");
    assert.equal(options.headers["Cache-Control"], "no-cache");
    return Promise.resolve(new Response(JSON.stringify({ results: [
        { trackId: 1, bundleId: config.topic, version: "9.9.9" },
        { trackId: Number(config.appStoreID), bundleId: "example.other", version: "9.9.9" },
        { trackId: Number(config.appStoreID), bundleId: config.topic, version: publishedVersion },
    ] })));
}

test("requests the current public release without stale CDN caching and verifies app identity", async () => {
    assert.equal(await lookupVersion(config, publicLookup), publishedVersion);
});

test("ignores a version with a future release timestamp", async () => {
    const scheduledLookup = async () => new Response(JSON.stringify({ results: [{
        trackId: Number(config.appStoreID), bundleId: config.topic, version: publishedVersion,
        currentVersionReleaseDate: new Date(Date.now() + 60 * minute).toISOString(),
    }] }));
    assert.equal(await lookupVersion(config, scheduledLookup), undefined);
});

function registrations() {
    const rows = new Map([
        ["old", { token: "old", appVersion: "1.1.1", updates: true }],
        ["new", { token: "new", appVersion: publishedVersion, updates: true }],
        ["disabled", { token: "disabled", appVersion: "1.1.1", updates: false }],
        ["already-offered", { token: "already-offered", appVersion: "1.1.1", updates: true, offeredVersion: publishedVersion }],
    ]);
    const store = {
        values: () => rows.values(),
        get: token => rows.get(token),
        applyReceipts: async receipts => {
            for (const receipt of receipts) rows.get(receipt.device.token).offeredVersion = receipt.offeredVersion;
        },
    };
    const sent = [];
    const fcm = { send: async (token, notification) => { sent.push({ token, notification }); return { status: 200 }; } };
    return { rows, store, sent, fcm };
}

test("waits for 60 minutes of confirmation, then sends one high-priority alert to each eligible device", async () => {
    const { rows, store, sent, fcm } = registrations();
    const confirmation = {};
    for (const now of [0, 10 * minute, 20 * minute, 30 * minute, 40 * minute, 50 * minute, 60 * minute - 1]) {
        await sendUpdates(config, fcm, store, confirmation, publicLookup, () => now);
        assert.equal(sent.length, 0);
        assert.equal(rows.get("old").offeredVersion, undefined);
    }
    await sendUpdates(config, fcm, store, confirmation, publicLookup, () => 60 * minute);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].token, "old");
    assert.equal(sent[0].notification.payload.kind, "update");
    assert.equal(sent[0].notification.payload.tag, publishedVersion);
    assert.equal(sent[0].notification.priority, "10");
    assert.equal(rows.get("old").offeredVersion, publishedVersion);
    await sendUpdates(config, fcm, store, confirmation, publicLookup, () => 70 * minute);
    assert.equal(sent.length, 1);
});

test("a failed lookup or a different version restarts the 60-minute confirmation", async () => {
    const { store, sent, fcm } = registrations();
    const confirmation = {};
    const check = (time, lookup = publicLookup) => sendUpdates(config, fcm, store, confirmation, lookup, () => time * minute);
    await check(0);
    await check(50);
    await assert.rejects(check(60, async () => { throw new Error("network failure"); }), /network failure/);
    await check(70);
    await check(120);
    assert.equal(sent.length, 0);
    const olderLookup = async () => new Response(JSON.stringify({ results: [{
        trackId: Number(config.appStoreID), bundleId: config.topic, version: "1.1.1",
    }] }));
    await check(130, olderLookup);
    await check(140);
    await check(190);
    assert.equal(sent.length, 0);
    await check(200);
    assert.equal(sent.length, 1);
});
