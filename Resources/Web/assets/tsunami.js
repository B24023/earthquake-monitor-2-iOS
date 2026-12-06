(() => {
    const base = "/api/tsunami/";
    const bulletinPattern = /^[0-9]{14}_[0-9]{14}_VTSE41_[0-9]+\.json$/;
    const observationPattern = /^[0-9]{14}_[0-9]{14}_VTSE5[12]_[0-9]+\.json$/;
    const bulletinTypes = new Set(["発表", "訂正", "取消"]);
    const levels = new Map([["53", "major"], ["52", "major"], ["51", "warning"], ["62", "advisory"]]);
    const releases = new Set(["50", "60", "72", "73"]);
    const forecasts = new Set(["00", "71"]);
    const labels = new Map([
        ["major", "大津波警報"], ["warning", "津波警報"], ["advisory", "津波注意報"],
        ["released", "解除・津波予報への切り替え"],
    ]);
    const page = find("tsunami-page");
    const refreshButton = find("tsunami-refresh");
    let snapshot;
    let renderedReport;
    let suspended = false;
    let loading = false;
    let timer;

    function latestBulletin(rows, clear) {
        // JMA's public tsunami map uses clearweb.w as the boundary for past warning bulletins.
        const clearTime = clear?.w;
        if (!Array.isArray(rows) || typeof clearTime !== "string"
            || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})?$/.test(clearTime)) {
            throw new Error("Invalid tsunami catalog");
        }
        const jstTime = clearTime.length === 19 ? `${clearTime}+09:00` : clearTime;
        const clearedAt = Date.parse(jstTime);
        if (!Number.isFinite(clearedAt)) throw new Error("Invalid tsunami clear time");
        const candidates = [];
        for (const row of rows) {
            if (typeof row?.json !== "string" || typeof row.ift !== "string") throw new Error("Invalid tsunami entry");
            if (row.ift.includes("_K") || observationPattern.test(row.json)) continue;
            const publishedAt = Date.parse(row.rdt);
            if (!bulletinPattern.test(row.json) || !Number.isFinite(publishedAt)
                || !bulletinTypes.has(row.ift) || typeof row.eid !== "string") {
                throw new Error("Invalid tsunami bulletin");
            }
            if (publishedAt > clearedAt) candidates.push(row);
        }
        candidates.sort((first, second) => Date.parse(second.rdt) - Date.parse(first.rdt)
            || second.json.localeCompare(first.json));
        return { bulletin: candidates[0], clearedAt };
    }

    function maximumHeight(value) {
        if (typeof value !== "number" && typeof value !== "string") return "";
        const height = String(value).trim().normalize("NFKC");
        if (height === "巨大" || height === "高い") return height;
        const numeric = height.match(/^(<|>|≧|≥)?([0-9]+(?:\.[0-9]+)?)(\+)?$/);
        if (!numeric) return "";
        const suffix = { "<": "未満", ">": "超", "≧": "以上", "≥": "以上" }[numeric[1]] || "";
        return `${numeric[2]} m${suffix}${numeric[3] ? "＋" : ""}`;
    }

    function readReport(bulletin, detail) {
        const head = detail?.Head;
        if (detail?.Control?.Status !== "通常" || head?.EventID !== bulletin.eid || head?.InfoType !== bulletin.ift
            || Date.parse(head?.ReportDateTime) !== Date.parse(bulletin.rdt)) throw new Error("Mismatched tsunami report");
        const text = head.Headline?.Text;
        const report = { reportedAt: bulletin.rdt, headline: typeof text === "string" ? text.trim() : "", groups: new Map() };
        if (bulletin.ift === "取消") {
            report.canceled = true;
            return report;
        }

        const entries = detail.Body?.Tsunami?.Forecast?.Item;
        if (!Array.isArray(entries) || !entries.length) throw new Error("Missing tsunami forecast areas");
        for (const entry of entries) {
            const code = entry?.Category?.Kind?.Code;
            if (forecasts.has(code)) continue;
            const level = levels.get(code) || (releases.has(code) ? "released" : null);
            const name = entry?.Area?.Name?.trim();
            if (!level || !name) throw new Error("Unknown tsunami forecast area or kind");
            const first = entry.FirstHeight;
            const arrival = Date.parse(first?.ArrivalTime);
            const condition = typeof first?.Condition === "string" ? first.Condition.trim() : "";
            const firstWave = [condition, Number.isFinite(arrival) ? `${formatTime(first.ArrivalTime)} JST` : ""]
                .filter(Boolean).join(" · ");
            const areas = report.groups.get(level) || [];
            areas.push({ name, firstWave, height: maximumHeight(entry.MaxHeight?.TsunamiHeight) });
            report.groups.set(level, areas);
        }
        return report;
    }

    function addMetric(list, name, value) {
        if (!value) return;
        const row = document.createElement("div");
        const term = document.createElement("dt");
        const detail = document.createElement("dd");
        term.textContent = name;
        detail.textContent = value;
        row.append(term, detail);
        list.append(row);
    }

    function renderRegions(report) {
        if (report === renderedReport) return;
        renderedReport = report;
        const sections = [];
        for (const [level, label] of labels) {
            const areas = report?.groups.get(level);
            if (!areas?.length) continue;
            const section = document.createElement("section");
            section.className = "tsunami-group";
            section.dataset.tsunamiLevel = level;
            const title = document.createElement("h2");
            title.textContent = label;
            const list = document.createElement("ul");
            for (const area of areas) {
                const item = document.createElement("li");
                const name = document.createElement("strong");
                name.textContent = area.name;
                item.append(name);
                const metrics = document.createElement("dl");
                metrics.className = "tsunami-region-details";
                addMetric(metrics, "第1波", area.firstWave);
                addMetric(metrics, "予想される高さ", area.height);
                if (metrics.childElementCount) item.append(metrics);
                list.append(item);
            }
            section.append(title, list);
            sections.push(section);
        }
        find("tsunami-regions").replaceChildren(...sections);
    }

    function setLine(id, text) {
        const line = find(id);
        if (line.textContent !== text) line.textContent = text;
        line.hidden = !text;
    }

    function render(unavailable = false) {
        const report = snapshot?.report;
        const level = ["major", "warning", "advisory"].find(key => report?.groups.has(key));
        let title = "発表中の津波警報・注意報はありません";
        let text = report?.headline || "";
        if (unavailable) {
            title = "最新の津波情報を確認できません";
            text = level ? "前回取得した警報・注意報を表示しています。" : "気象庁の津波情報で最新の発表をご確認ください。";
        } else if (report?.canceled) {
            title = "発表の取消を確認しました";
            text ||= "最新の状況は気象庁の津波情報でご確認ください。";
        } else if (level) {
            title = `${labels.get(level)} 発表中`;
        } else if (report?.groups.has("released")) {
            title = "津波警報・注意報の解除を確認しました";
        }
        page.toggleAttribute("data-alert", Boolean(level));
        find("tsunami-status").dataset.tsunamiLevel = unavailable || report?.canceled ? "unknown" : level || "neutral";
        setLine("tsunami-state", title);
        setLine("tsunami-headline", text);
        setLine("tsunami-report-time", report && (!unavailable || level)
            ? `気象庁発表 ${formatTime(report.reportedAt, japaneseDateTime)} JST` : "");
        setLine("tsunami-checked-time", snapshot
            ? `最終取得 ${formatTime(snapshot.checkedAt, japaneseTimeWithSeconds)} JST` : "");
        renderRegions(unavailable && !level ? null : report);
    }

    function visible() {
        return !suspended && !page.hidden && !document.hidden;
    }

    async function refresh() {
        if (loading || !visible()) return;
        window.clearTimeout(timer);
        loading = refreshButton.disabled = true;
        try {
            const [rows, clear] = await Promise.all([json(`${base}list.json`), json(`${base}clearweb.json`)]);
            const { bulletin, clearedAt } = latestBulletin(rows, clear);
            if (snapshot?.report && (bulletin ? Date.parse(bulletin.rdt) : clearedAt) < Date.parse(snapshot.report.reportedAt)) {
                throw new Error("Tsunami data precedes the last verified bulletin");
            }
            const revision = bulletin?.json;
            let report = null;
            if (revision) {
                report = revision === snapshot?.revision ? snapshot.report : readReport(bulletin, await json(base + revision));
            }
            snapshot = { report, revision, checkedAt: new Date().toISOString() };
            render();
        } catch {
            render(true);
        } finally {
            loading = refreshButton.disabled = false;
            if (visible()) timer = window.setTimeout(refresh, CATALOG_POLL_MS);
        }
    }

    function syncPage(fromNavigation) {
        const showTsunami = window.location.hash === "#tsunami";
        document.querySelector("main").dataset.view = showTsunami ? "tsunami" : "earthquake";
        page.hidden = !showTsunami;
        find("earthquake-page").hidden = showTsunami;
        find(showTsunami ? "tsunami-nav" : "earthquake-nav").setAttribute("aria-current", "page");
        find(showTsunami ? "earthquake-nav" : "tsunami-nav").removeAttribute("aria-current");
        if (fromNavigation) {
            window.scrollTo(0, 0);
            if (showTsunami) find("tsunami-title").focus({ preventScroll: true });
        }
        window.clearTimeout(timer);
        if (showTsunami) {
            if (snapshot && Date.now() - Date.parse(snapshot.checkedAt) > CATALOG_POLL_MS) render(true);
            void refresh();
        }
    }

    refreshButton.addEventListener("click", refresh);
    window.addEventListener("hashchange", () => syncPage(true));
    window.addEventListener("online", refresh);
    window.addEventListener("offline", () => { if (!page.hidden) render(true); });
    document.addEventListener("visibilitychange", () => {
        if (document.hidden) window.clearTimeout(timer);
        else void refresh();
    });
    window.addEventListener("quake-monitor-suspend", () => {
        suspended = true;
        window.clearTimeout(timer);
    });
    window.addEventListener("quake-monitor-resume", () => {
        suspended = false;
        void refresh();
    });
    syncPage(false);
})();
