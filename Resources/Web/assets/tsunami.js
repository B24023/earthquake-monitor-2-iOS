(() => {
    const base = "/api/tsunami/";
    const { labels, refresh: readSnapshot, forRegions } = TsunamiBulletins;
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
    let registered = [];
    let editing = -1;
    let saving = false;
    let loaded = false;
    let loadingRegions = false;
    const acknowledged = new Set();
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
        return !suspended && (!page.hidden || registered.length) && !document.hidden;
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

    const roles = ["メイン", "サブ1", "サブ2"];

    function regionButton(label, action) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "region-link";
        button.textContent = label;
        button.disabled = saving;
        button.addEventListener("click", action);
        return button;
    }

    function renderRegionChoices() {
        const filter = search.value.trim().normalize("NFKC");
        const choices = regions.filter(item => [item.name, ...item.prefectures, ...item.cities]
            .some(name => name.normalize("NFKC").includes(filter)));
        choice.replaceChildren(...choices.map(item => {
            const button = regionButton(item.name, () => {
                const next = [...registered];
                if (editing < 0) next.push(item);
                else next[editing] = item;
                void saveRegions(next);
            });
            const index = registered.indexOf(item);
            button.disabled = saving || index >= 0;
            const action = document.createElement("small");
            action.textContent = index >= 0 ? roles[index] : editing < 0 ? "追加" : "選択";
            button.append(action);
            return button;
        }));
        if (!choices.length) choice.textContent = "該当する予報区がありません。";
        choice.scrollTop = 0;
    }

    function renderRegistration() {
        if (!loaded) return;
        find("tsunami-registered").textContent = registered.length
            ? registered.map((item, i) => roles[i] + "　" + item.name).join("\n") : "未登録";
        const rows = registered.map((item, i) => {
            const row = document.createElement("li");
            const name = document.createElement("strong");
            const role = document.createElement("small");
            role.textContent = roles[i];
            name.append(role, item.name);
            row.append(name);
            if (i > 0) row.append(regionButton("メインにする", () => {
                const next = [...registered];
                [next[0], next[i]] = [next[i], next[0]];
                void saveRegions(next);
            }));
            row.append(regionButton("変更", () => editRegion(i)));
            const remove = regionButton("解除", () => void saveRegions(registered.filter(entry => entry !== item)));
            remove.classList.add("remove-region");
            row.append(remove);
            for (const button of row.querySelectorAll("button")) {
                button.setAttribute("aria-label", item.name + "を" + button.textContent);
            }
            return row;
        });
        find("tsunami-region-current").replaceChildren(...rows);
        find("region-picker").hidden = editing < 0 && registered.length >= 3;
        find("region-cancel").hidden = editing < 0;
        if (regionDialog.open && !find("region-picker").hidden) {
            find("region-prompt").textContent = editing < 0 ? roles[registered.length] + "を追加" : roles[editing] + "を変更";
            renderRegionChoices();
        }
    }

    function editRegion(index) {
        editing = index;
        search.value = "";
        find("region-error").hidden = true;
        renderRegistration();
        if (index >= 0) search.focus();
    }

    function updateRegistration(next) {
        registered = next;
        editRegion(-1);
        renderRegisteredAlert();
        window.clearTimeout(timer);
        if (visible()) void refresh();
    }

    async function loadRegion() {
        if (loadingRegions) return;
        loadingRegions = true;
        try {
            const [entries, codes] = await Promise.all([json("/assets/tsunami-regions.json"), json("/api/tsunami-region")]);
            regions = entries;
            loaded = true;
            updateRegistration(codes.map(code => regions.find(item => item.code === code)).filter(Boolean));
        } catch {
            loaded = false;
            find("region-picker").hidden = true;
            find("tsunami-registered").textContent = "取得できませんでした";
            setLine("region-error", "登録地域を読み込めませんでした。開き直してください。");
        } finally {
            loadingRegions = false;
        }
    }

    async function saveRegions(next) {
        if (saving || next.length > 3) return;
        saving = true;
        renderRegistration();
        try {
            const codes = await window.webkit.messageHandlers.tsunamiRegion.postMessage(next.map(item => item.code));
            updateRegistration(codes.map(code => regions.find(item => item.code === code)));
        } catch {
            setLine("region-error", "登録地域を保存できませんでした。もう一度お試しください。");
        } finally {
            saving = false;
            renderRegistration();
        }
    }

    function currentAlerts() {
        return forRegions(snapshot, registered.map(item => item.code));
    }

    function showAlert(alerts, demo = false) {
        const alert = alerts[0];
        const advisory = alert.level === "advisory";
        shown = demo ? undefined : alerts.map(item => item.key);
        alertDialog.dataset.tsunamiLevel = alert.level;
        setLine("tsunami-alert-level", (demo ? "表示テスト · " : "") + labels.get(alert.level)
            + (!demo && stale ? "（前回取得）" : ""));
        setLine("tsunami-alert-heading", advisory ? "海から離れて！" : "すぐに避難！");
        setLine("tsunami-alert-region", alerts.map(item => alerts.length > 1
            ? item.name + "　" + labels.get(item.level) : item.name).join("\n"));
        setLine("tsunami-alert-action", advisory ? "海にいる人はすぐに海から上がり、海岸から離れてください。"
            : "海沿いや川沿いにいる人は、今すぐ高台や津波避難ビルへ避難してください。");
        setLine("tsunami-alert-details", alerts.map(item => [
            alerts.length > 1 ? item.name : "", item.firstWave, item.height,
            item.reportedAt ? "気象庁発表 " + formatTime(item.reportedAt, japaneseDateTime) + " JST" : "",
        ].filter(Boolean).join(" · ")).join("\n"));
        find("tsunami-alert-link").hidden = demo;
        if (regionDialog.open) regionDialog.close();
        if (find("tab-dialog").open) find("tab-dialog").close();
        if (!alertDialog.open) alertDialog.showModal();
    }

    function renderRegisteredAlert() {
        const alerts = currentAlerts();
        const keys = new Set(alerts.map(item => item.key));
        for (const key of acknowledged) if (!keys.has(key)) acknowledged.delete(key);
        banner.hidden = !alerts.length;
        if (!alerts.length) {
            if (shown && alertDialog.open) alertDialog.close();
            shown = undefined;
            return;
        }
        banner.dataset.tsunamiLevel = alerts[0].level;
        banner.textContent = alerts.map(item => labels.get(item.level) + " · " + item.name).join("／")
            + (stale ? "（前回取得）" : "");
        if ((!stale && alerts.some(item => !acknowledged.has(item.key))) || (shown && alertDialog.open)) showAlert(alerts);
    }

    for (const button of document.querySelectorAll("[data-region-settings]")) button.addEventListener("click", () => {
        regionDialog.showModal();
        editRegion(-1);
        if (!loaded) void loadRegion();
    });
    window.addEventListener("quake-regions-cleared", () => updateRegistration([]));
    search.addEventListener("input", renderRegionChoices);
    find("region-cancel").addEventListener("click", () => editRegion(-1));
    find("tsunami-demo").addEventListener("click", () => {
        const alerts = currentAlerts();
        if (alerts.length) showAlert(alerts);
        else showAlert([{ level: find("tsunami-demo-level").value, name: registered[0]?.name || "津波予報区の表示例" }], true);
    });
    banner.addEventListener("click", () => {
        const alerts = currentAlerts();
        if (alerts.length) showAlert(alerts);
    });
    find("tsunami-alert-link").addEventListener("click", () => alertDialog.close());
    alertDialog.addEventListener("close", () => {
        for (const key of shown || []) acknowledged.add(key);
        shown = undefined;
    });

    refreshButton.addEventListener("click", refresh);
    window.addEventListener("hashchange", () => {
        window.clearTimeout(timer);
        if (!visible()) return;
        if (snapshot && Date.now() - Date.parse(snapshot.checkedAt) > CATALOG_POLL_MS) render(true);
        void refresh();
    });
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
    void loadRegion();
    void refresh();
})();
