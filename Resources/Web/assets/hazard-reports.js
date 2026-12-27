const HazardReports = (() => {
    // 気象庁の気象警報・注意報（R8）の種類コード。高潮と波浪は別の現象。
    const kinds = new Map([
        ["39", ["landslide", 5, "レベル5土砂災害特別警報"]],
        ["49", ["landslide", 4, "レベル4土砂災害危険警報"]],
        ["09", ["landslide", 3, "レベル3土砂災害警報"]],
        ["29", ["landslide", 2, "レベル2土砂災害注意報"]],
        ["36", ["snow", 5, "大雪特別警報"]],
        ["06", ["snow", 3, "大雪警報"]],
        ["12", ["snow", 2, "大雪注意報"]],
        ["37", ["wave", 5, "波浪特別警報"]],
        ["07", ["wave", 3, "波浪警報"]],
        ["16", ["wave", 2, "波浪注意報"]],
    ]);
    const reportsByCategory = { landslide: "VPWW56", wave: "VPWW59", snow: "VPWW60" };
    const inactive = new Set(["解除", "取消", "発表警報・注意報はなし"]);
    const order = (a, b) => b.level - a.level || Date.parse(b.reportedAt) - Date.parse(a.reportedAt);

    function weather(records, areas, category) {
        if (!Array.isArray(records) || !records.length || !areas?.class20s) throw new Error("Missing warnings");
        const reports = records.filter(report => report.dataTypeCode === reportsByCategory[category]);
        if (!reports.length) throw new Error("Missing warning category");
        const results = [];
        for (const report of reports) {
            if (inactive.has(report.infoType)) continue;
            if (!report.warning?.class20Items?.length || !report.publishingOffice
                    || !Number.isFinite(Date.parse(report.reportDatetime))) throw new Error("Invalid warning");
            const groups = new Map();
            for (const area of report.warning.class20Items) {
                if (!area.areaCode || !area.kinds?.length) throw new Error("Invalid warning area");
                for (const item of area.kinds) {
                    if (inactive.has(item.status)) continue;
                    if (!item.status || !item.code) throw new Error("Invalid warning status");
                    const kind = kinds.get(item.code);
                    if (kind?.[0] !== category) continue;
                    if (!groups.has(item.code)) groups.set(item.code, new Set());
                    groups.get(item.code).add(areas.class20s[area.areaCode]?.name || area.areaCode);
                }
            }
            for (const [code, cities] of groups) {
                const [, level, name] = kinds.get(code);
                results.push({
                    name, level, target: report.publishingOffice, reportedAt: report.reportDatetime,
                    cities: [...cities].join("、"),
                });
            }
        }
        return results.sort(order);
    }

    function volcano(records) {
        if (!Array.isArray(records)) throw new Error("Missing volcano warnings");
        const results = [];
        for (const report of records) {
            if (inactive.has(report.infoType)) continue;
            const volcanoes = report.volcanoInfos.find(group => group.type === "噴火警報・予報（対象火山）");
            const municipalities = report.volcanoInfos.find(group => group.type === "噴火警報・予報（対象市町村等）");
            const warnings = municipalities?.items.filter(item => !inactive.has(item.condition) && item.name.includes("警報"));
            if (!warnings || !volcanoes?.items?.length || !Number.isFinite(Date.parse(report.reportDatetime))) {
                throw new Error("Invalid volcano warning");
            }
            if (!warnings.length) continue;
            for (const item of volcanoes.items) {
                if (inactive.has(item.condition)) continue;
                const names = item.areas.map(area => area.name).join("、");
                const cities = new Set(warnings.flatMap(warning => warning.areas.map(area => area.name)));
                const levels = item.name.normalize("NFKC").match(/レベル([1-5])/);
                results.push({
                    name: [...new Set(warnings.map(warning => warning.name))].join("・"),
                    level: levels ? Number(levels[1]) : 0,
                    target: names, office: item.name, cities: [...cities].join("、"),
                    reportedAt: report.reportDatetime,
                });
            }
        }
        return results.sort(order);
    }

    return { weather, volcano };
})();

if (typeof module !== "undefined") module.exports = HazardReports;
