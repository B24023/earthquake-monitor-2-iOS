const TsunamiBulletins = (() => {
    const bulletinPattern = /^[0-9]{14}_[0-9]{14}_VTSE41_[0-9]+\.json$/;
    const observationPattern = /^[0-9]{14}_[0-9]{14}_VTSE5[123]_[0-9]+\.json$/;
    const bulletinTypes = new Set(["発表", "訂正", "取消"]);
    const levels = new Map([["53", "major"], ["52", "major"], ["51", "warning"], ["62", "advisory"]]);
    const releases = new Set(["50", "60", "72", "73"]);
    const forecasts = new Set(["00", "71"]);
    const labels = new Map([
        ["major", "大津波警報"], ["warning", "津波警報"], ["advisory", "津波注意報"],
        ["released", "解除・津波予報への切り替え"],
    ]);
    const time = new Intl.DateTimeFormat("ja-JP", {
        timeZone: "Asia/Tokyo", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    });
    const order = (first, second) => Date.parse(second.rdt) - Date.parse(first.rdt)
        || second.json.localeCompare(first.json);

    function maximumHeight(value) {
        if (typeof value !== "number" && typeof value !== "string") return "";
        const height = String(value).trim().normalize("NFKC");
        if (height === "巨大" || height === "高い") return height;
        const numeric = height.match(/^(<|>|≧|≥)?([0-9]+(?:\.[0-9]+)?)(\+)?$/);
        if (!numeric) return "";
        const bound = numeric[1];
        const suffix = bound === "<" ? "未満" : bound === ">" || numeric[3] ? "超" : bound ? "以上" : "";
        return `${numeric[2]} m${suffix}`;
    }

    function readReport(bulletin, detail, old) {
        const head = detail?.Head;
        if (detail?.Control?.Status !== "通常" || head?.EventID !== bulletin.eid || head?.InfoType !== bulletin.ift
            || Date.parse(head?.ReportDateTime) !== Date.parse(bulletin.rdt)) throw new Error("Mismatched tsunami report");
        const text = head.Headline?.Text;
        const report = {
            bulletin, reportedAt: bulletin.rdt, headline: typeof text === "string" ? text.trim() : "",
            groups: new Map(), active: new Map(), canceled: bulletin.ift === "取消",
        };
        if (report.canceled) return report;

        const entries = detail.Body?.Tsunami?.Forecast?.Item;
        if (!Array.isArray(entries) || !entries.length) throw new Error("Missing tsunami forecast areas");
        const seen = new Set();
        for (const entry of entries) {
            const code = entry?.Category?.Kind?.Code;
            const areaCode = entry?.Area?.Code;
            const name = entry?.Area?.Name;
            if (typeof areaCode !== "string" || !/^\d{3}$/.test(areaCode) || seen.has(areaCode)
                || typeof name !== "string" || !name.trim()) throw new Error("Invalid tsunami forecast area");
            seen.add(areaCode);
            if (forecasts.has(code)) continue;
            const level = levels.get(code) || (releases.has(code) ? "released" : null);
            if (!level) throw new Error("Unknown tsunami category");
            const first = entry.FirstHeight;
            const arrival = Date.parse(first?.ArrivalTime);
            const condition = typeof first?.Condition === "string" ? first.Condition.trim() : "";
            const firstWave = condition || (Number.isFinite(arrival) ? `${time.format(arrival)} JST` : "");
            const area = { name: name.trim(), firstWave, height: maximumHeight(entry.MaxHeight?.TsunamiHeight) };
            if (!report.groups.has(level)) report.groups.set(level, []);
            report.groups.get(level).push(area);
            if (levels.has(code)) report.active.set(areaCode, {
                ...area, level, reportedAt: bulletin.rdt, key: `${areaCode}:${bulletin.eid}:${level}`,
            });
        }
        for (const code of old?.active.keys() || []) {
            if (!seen.has(code)) throw new Error("Active area omitted from revised tsunami bulletin");
        }
        return report;
    }

    async function refresh(previous, read) {
        const [rows, clear] = await Promise.all([read("list.json"), read("clearweb.json")]);
        const stamp = clear?.w;
        if (!Array.isArray(rows) || typeof stamp !== "string"
            || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})?$/.test(stamp)) {
            throw new Error("Invalid tsunami catalog");
        }
        // JMA's public map uses clearweb.w to retire earlier bulletins.
        const clearedAt = Date.parse(stamp.length === 19 ? stamp + "+09:00" : stamp);
        if (!Number.isFinite(clearedAt) || clearedAt < previous?.clearedAt) throw new Error("Invalid tsunami clear time");
        const candidates = [];
        for (const row of rows) {
            if (typeof row?.json !== "string" || typeof row.ift !== "string") throw new Error("Invalid tsunami entry");
            if (row.ift.includes("_K") || observationPattern.test(row.json)) continue;
            const publishedAt = Date.parse(row.rdt);
            if (!bulletinPattern.test(row.json) || !Number.isFinite(publishedAt)
                || !bulletinTypes.has(row.ift) || typeof row.eid !== "string" || !/^\d{14}$/.test(row.eid)) {
                throw new Error("Invalid tsunami bulletin");
            }
            if (publishedAt > clearedAt) candidates.push(row);
        }
        const reports = new Map();
        for (const row of candidates.sort(order)) {
            if (reports.has(row.eid)) continue;
            const old = previous?.reports.get(row.eid);
            if (old && order(row, old.bulletin) > 0) throw new Error("Outdated tsunami bulletin");
            const report = old?.bulletin.json === row.json && old.bulletin.ift === row.ift && old.bulletin.rdt === row.rdt
                ? old : readReport(row, await read(row.json), old);
            reports.set(row.eid, report);
        }
        for (const report of previous?.reports.values() || []) {
            if (Date.parse(report.reportedAt) > clearedAt && report.active.size && !reports.has(report.bulletin.eid)) {
                throw new Error("Active tsunami bulletin omitted before clearance");
            }
        }
        return { reports, clearedAt, report: reports.values().next().value, checkedAt: new Date().toISOString() };
    }

    function forRegion(snapshot, code) {
        let strongest;
        const priorities = ["major", "warning", "advisory"];
        for (const report of snapshot?.reports.values() || []) {
            const alert = report.active.get(code);
            if (alert && (!strongest || priorities.indexOf(alert.level) < priorities.indexOf(strongest.level))) strongest = alert;
        }
        return strongest;
    }

    function forRegions(snapshot, codes) {
        const priorities = ["major", "warning", "advisory"];
        return codes.map(code => forRegion(snapshot, code)).filter(Boolean)
            .sort((a, b) => priorities.indexOf(a.level) - priorities.indexOf(b.level));
    }

    return { labels, refresh, forRegion, forRegions };
})();

if (typeof module !== "undefined") module.exports = TsunamiBulletins;
