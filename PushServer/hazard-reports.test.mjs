import assert from "node:assert/strict";
import test from "node:test";
import HazardReports from "../Resources/Web/assets/hazard-reports.js";

const reportDatetime = "2026-12-20T12:00:00+09:00";
const areas = { class20s: { "0000001": { name: "テスト市" }, "0000002": { name: "テスト町" } } };
function report(dataTypeCode, ...kinds) {
    const class20Items = Object.keys(areas.class20s).map(areaCode => ({ areaCode, kinds }));
    return { dataTypeCode, reportDatetime, publishingOffice: "テスト気象台", warning: { class20Items } };
}

test("groups active landslide warnings by severity and excludes cancellations and releases", () => {
    const rows = [report("VPWW56", { code: "29", status: "解除" }, { code: "49", status: "継続" },
        { code: "39", status: "発表" }, { code: "49", status: "継続" }),
        { ...report("VPWW56", { code: "09", status: "発表" }), infoType: "取消" }];
    const items = HazardReports.weather(rows, areas, "landslide");
    assert.deepEqual(items.map(item => item.level), [5, 4]);
    assert.equal(items[1].cities, "テスト市、テスト町");
    assert.equal(items[1].name, "レベル4土砂災害危険警報");
});

test("separates snow, waves and storm surge, including downgraded warnings", () => {
    const rows = [report("VPWW59", { code: "16", status: "警報から注意報" }),
        report("VPWW60", { code: "06", status: "継続" }),
        report("VPWW57", { code: "48", status: "発表" })];
    assert.deepEqual(HazardReports.weather(rows, areas, "wave").map(item => item.name), ["波浪注意報"]);
    assert.deepEqual(HazardReports.weather(rows, areas, "snow").map(item => item.name), ["大雪警報"]);
});

test("distinguishes explicit no-warning data from absent or incomplete reports", () => {
    const noWarnings = report("VPWW60", { status: "発表警報・注意報はなし" });
    assert.deepEqual(HazardReports.weather([noWarnings], areas, "snow"), []);
    assert.throws(() => HazardReports.weather([noWarnings], areas, "wave"));
    assert.throws(() => HazardReports.weather([report("VPWW60")], areas, "snow"));
    assert.throws(() => HazardReports.weather([], areas, "snow"));
    assert.throws(() => HazardReports.volcano([{}]));
});

test("retains current volcano warnings with full-width levels and affected municipalities", () => {
    const volcano = { name: "レベル３（入山規制）", areas: [{ name: "テスト山" }] };
    const warning = { name: "火口周辺警報", condition: "発表", areas: [{ name: "テスト市" }] };
    const record = { reportDatetime, volcanoInfos: [
        { type: "噴火警報・予報（対象火山）", items: [volcano] },
        { type: "噴火警報・予報（対象市町村等）", items: [warning] },
    ] };
    assert.deepEqual(HazardReports.volcano([record]), [{
        name: warning.name, target: "テスト山", office: volcano.name, cities: "テスト市", level: 3, reportedAt: reportDatetime,
    }]);
    warning.condition = "解除";
    assert.deepEqual(HazardReports.volcano([record]), []);
});
