(() => {
    const base = "/api/tsunami/";
    const { labels, refresh: readSnapshot, forRegion } = TsunamiBulletins;
    const page = find("tsunami-page");
    const refreshButton = find("tsunami-refresh");
    const regionDialog = find("tsunami-region-dialog");
    const search = find("tsunami-region-search");
    const choice = find("tsunami-region-choice");
    const alertDialog = find("tsunami-alert");
    const banner = find("tsunami-banner");
    let snapshot;
    let renderedReport;
    let regions = [];
    let region;
    let regionLoading = false;
    let acknowledged;
    let shown;
    let stale = false;
    let suspended = false;
    let loading = false;
    let timer;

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
        stale = unavailable;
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
        renderRegisteredAlert();
    }

    function visible() {
        return !suspended && (!page.hidden || region) && !document.hidden;
    }

    async function refresh() {
        if (loading || !visible()) return;
        window.clearTimeout(timer);
        loading = refreshButton.disabled = true;
        try {
            snapshot = await readSnapshot(snapshot, file => json(base + file));
            render();
        } catch {
            render(true);
        } finally {
            loading = refreshButton.disabled = false;
            if (visible()) timer = window.setTimeout(refresh, CATALOG_POLL_MS);
        }
    }

    function syncPage(fromNavigation) {
        const views = ["earthquake", "earthquake-news", "tsunami", "weather"];
        const hash = window.location.hash.slice(1);
        const current = views.includes(hash) ? hash : "earthquake";
        document.querySelector("main").dataset.view = current;
        for (const view of views) {
            find(`${view}-page`).hidden = view !== current;
            if (view === current) find(`${view}-nav`).setAttribute("aria-current", "page");
            else find(`${view}-nav`).removeAttribute("aria-current");
        }
        if (fromNavigation) {
            window.scrollTo(0, 0);
            if (current !== "earthquake") find(`${current}-title`).focus({ preventScroll: true });
        }
        window.clearTimeout(timer);
        if (visible()) {
            if (snapshot && Date.now() - Date.parse(snapshot.checkedAt) > CATALOG_POLL_MS) render(true);
            void refresh();
        }
    }

    function renderRegionChoices() {
        const filter = search.value.trim().normalize("NFKC");
        const options = regions.filter(item => [item.name, ...item.prefectures, ...item.cities]
            .some(name => name.normalize("NFKC").includes(filter)))
            .map(item => new Option(`${item.name}（${item.prefectures.join("・")}）`, item.code));
        choice.replaceChildren(...options);
        if (region && options.some(option => option.value === region.code)) choice.value = region.code;
        else if (options.length) choice.selectedIndex = 0;
        find("tsunami-region-save").disabled = !options.length;
        find("tsunami-region-remove").disabled = !region;
        find("tsunami-region-current").textContent = region ? `登録済み ${region.name}`
            : regions.length ? "登録する津波予報区を選んでください。" : "津波予報区を取得できませんでした。";
    }

    async function loadRegion() {
        if (regionLoading) return;
        regionLoading = true;
        try {
            const [entries, code] = await Promise.all([json("/assets/tsunami-regions.json"), json("/api/tsunami-region")]);
            regions = entries;
            region = regions.find(item => item.code === code);
            if (region) void refresh();
        } finally {
            regionLoading = false;
            renderRegionChoices();
        }
    }

    function saveRegion(code) {
        const bridge = window.webkit?.messageHandlers?.tsunamiRegion;
        const selected = regions.find(item => item.code === code);
        if (!bridge || (code && !selected)) return;
        bridge.postMessage(code);
        region = selected;
        acknowledged = undefined;
        regionDialog.close();
        renderRegisteredAlert();
        if (!visible()) window.clearTimeout(timer);
        else void refresh();
    }

    function showAlert(alert, demo = false) {
        const advisory = alert.level === "advisory";
        shown = demo ? undefined : alert.key;
        alertDialog.dataset.tsunamiLevel = alert.level;
        setLine("tsunami-alert-level", `${demo ? "表示テスト · " : ""}${labels.get(alert.level)}${!demo && stale ? "（前回取得）" : ""}`);
        setLine("tsunami-alert-heading", advisory ? "海から離れて！" : "すぐに避難！");
        setLine("tsunami-alert-region", region?.name || "津波予報区の表示例");
        setLine("tsunami-alert-action", advisory ? "海にいる人はすぐに海から上がり、海岸から離れてください。"
            : "海沿いや川沿いにいる人は、今すぐ高台や津波避難ビルへ避難してください。");
        setLine("tsunami-alert-details", [alert.firstWave, alert.height,
            alert.reportedAt ? `気象庁発表 ${formatTime(alert.reportedAt, japaneseDateTime)} JST` : ""].filter(Boolean).join(" · "));
        find("tsunami-alert-link").hidden = demo;
        if (regionDialog.open) regionDialog.close();
        if (!alertDialog.open) alertDialog.showModal();
    }

    function renderRegisteredAlert() {
        const current = forRegion(snapshot, region?.code);
        banner.hidden = !current;
        if (!current) {
            acknowledged = undefined;
            if (shown && alertDialog.open) alertDialog.close();
            shown = undefined;
            return;
        }
        banner.dataset.tsunamiLevel = current.level;
        banner.textContent = `${labels.get(current.level)} · ${region.name}${stale ? "（前回取得）" : ""}`;
        if ((!stale && current.key !== acknowledged) || (shown && alertDialog.open)) showAlert(current);
    }

    for (const button of document.querySelectorAll("[data-region-settings]")) button.addEventListener("click", () => {
        search.value = "";
        renderRegionChoices();
        regionDialog.showModal();
        if (!regions.length) void loadRegion().catch(() => {});
    });
    search.addEventListener("input", renderRegionChoices);
    find("tsunami-region-save").addEventListener("click", () => { if (choice.value) saveRegion(choice.value); });
    find("tsunami-region-remove").addEventListener("click", () => saveRegion(""));
    find("tsunami-demo").addEventListener("click", () => {
        const actual = forRegion(snapshot, region?.code);
        if (actual) showAlert(actual);
        else showAlert({ level: find("tsunami-demo-level").value }, true);
    });
    banner.addEventListener("click", () => {
        const current = forRegion(snapshot, region?.code);
        if (current) showAlert(current);
    });
    find("tsunami-alert-link").addEventListener("click", () => alertDialog.close());
    alertDialog.addEventListener("close", () => {
        if (shown) acknowledged = shown;
        shown = undefined;
    });

    refreshButton.addEventListener("click", refresh);
    window.addEventListener("hashchange", () => syncPage(true));
    window.addEventListener("online", refresh);
    window.addEventListener("offline", () => { if (visible()) render(true); });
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
    void loadRegion().catch(() => {});
})();
