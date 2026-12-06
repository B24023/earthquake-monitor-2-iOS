import assert from "node:assert/strict";
import test from "node:test";
import TsunamiBulletins from "../Resources/Web/assets/tsunami-bulletins.js";
import { sendTsunamiAlerts } from "./delivery.mjs";
import { validPreferences } from "./devices.mjs";

const clearedAt = "2026-12-07T08:00:00";
const event = "20261207090000";
const major = { Area: { Code: "210", Name: "岩手県" }, Category: { Kind: { Code: "53" } } };

function packet(eid, minute, ...items) {
    const reportTime = `2026-12-07T09:${minute}:00+09:00`;
    const filename = `2026120709${minute}00_${eid}_VTSE41_0.json`;
    return {
        row: { eid, rdt: reportTime, ift: "発表", json: filename },
        report: {
            Control: { Status: "通常" }, Head: { EventID: eid, ReportDateTime: reportTime, InfoType: "発表" },
            Body: { Tsunami: { Forecast: { Item: items } } },
        },
    };
}

function feed(packets, boundary = clearedAt) {
    return async file => file === "list.json" ? packets.map(item => item.row)
        : file === "clearweb.json" ? { w: boundary } : packets.find(item => item.row.json === file).report;
}

test("keeps a registered warning across unrelated reports and clears it only with verified data", async () => {
    const first = packet(event, "01", major);
    const other = packet("20261207090300", "03",
        { Area: { Code: "201", Name: "青森県太平洋沿岸" }, Category: { Kind: { Code: "62" } } });
    const verified = await TsunamiBulletins.refresh(null, feed([other, first]));
    assert.equal(TsunamiBulletins.forRegion(verified, "210").level, "major");
    await assert.rejects(TsunamiBulletins.refresh(verified, feed([other])), /omitted/);
    const release = packet(event, "04", { ...major, Category: { Kind: { Code: "50" } } });
    const cleared = await TsunamiBulletins.refresh(verified, feed([other, release]));
    assert.equal(TsunamiBulletins.forRegion(cleared, "210"), undefined);
});

test("sends only opted-in regional notifications and deduplicates successful deliveries", async () => {
    const preferences = { warnings: true, updates: false, tsunamiRegion: "210" };
    assert.equal(validPreferences(preferences), true);
    assert.equal(validPreferences({ ...preferences, tsunamiRegion: "000" }), false);
    const rows = new Map([["match", { token: "match", ...preferences }],
        ["other", { token: "other", ...preferences, tsunamiRegion: "220" }]]);
    const sent = [];
    const apns = { send: async (token, notice) => { sent.push([token, notice.payload.kind]); return { status: 200 }; } };
    const store = {
        values: () => rows.values(),
        get: token => rows.get(token),
        applyReceipts: async receipts => {
            for (const { device, tsunamiKey } of receipts) rows.get(device.token).tsunamiKey = tsunamiKey;
        },
    };
    const snapshot = await TsunamiBulletins.refresh(null, feed([packet(event, "01", major)]));
    await sendTsunamiAlerts(snapshot, apns, store);
    await sendTsunamiAlerts(snapshot, apns, store);
    assert.deepEqual(sent, [["match", "tsunami"]]);
    const cleared = await TsunamiBulletins.refresh(snapshot, feed([], "2026-12-07T09:02:00"));
    await sendTsunamiAlerts(cleared, apns, store);
    assert.equal(rows.get("match").tsunamiKey, null);
});
