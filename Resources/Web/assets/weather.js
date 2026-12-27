(() => {
    const page = find("weather-page");
    const status = find("weather-status");
    const checked = find("weather-checked");
    const interval = 60_000;
    const pdfURL = /^https:\/\/www\.jma\.go\.jp\/bosai\/flood\/data\/r8\/pdf\/[A-Za-z0-9_.-]+\.pdf$/;
    let suspended = false;
    const hazard = find("hazard-page");
    const titles = {
        landslide: "土砂災害", snow: "大雪", volcano: "火山", wave: "高波（波浪）",
    };
    const cache = new Map();
    const pending = new Map();
    let requestID = 0;
    let timer;

    function warningCard(item) {
        const card = document.createElement("li");
        card.className = "weather-warning";
        const heading = document.createElement("header");
        const badge = document.createElement("span");
        badge.className = "intensity weather-badge";
        badge.dataset.level = item.level;
        badge.textContent = item.name;
        const link = typeof item.url === "string" && pdfURL.test(item.url);
        const target = document.createElement(link ? "a" : "strong");
        target.textContent = item.target;
        if (link) target.href = item.url;
        heading.append(badge, target);
        if (Number.isFinite(Date.parse(item.reportedAt))) {
            const time = document.createElement("time");
            time.dateTime = item.reportedAt;
            time.textContent = formatTime(item.reportedAt, hazard.hidden ? japaneseTime : japaneseDateTime) + " 発表";
            heading.append(time);
        }
        card.append(heading);
        if (item.office) {
            const office = document.createElement("p");
            office.className = "weather-office";
            office.textContent = item.office;
            card.append(office);
        }
        if (item.cities) {
            const cities = document.createElement("p");
            cities.textContent = "対象 " + item.cities;
            card.append(cities);
        }
        return card;
    }

    function renderList(category, warnings) {
        const list = find(category + "-alerts");
        const message = find(category === "hazard" ? "hazard-empty" : category + "-status");
        const available = Array.isArray(warnings) && warnings.every(item =>
            item && typeof item.name === "string" && typeof item.target === "string");
        const cards = available ? warnings.map(warningCard) : [];
        list.replaceChildren(...cards);
        list.hidden = cards.length === 0;
        message.hidden = cards.length > 0;
        message.textContent = available ? "現在、掲載されている発表はありません。" : "情報を取得できませんでした。";
        return available;
    }

    function visible() {
        return (!page.hidden || !hazard.hidden) && !document.hidden && !suspended;
    }

    async function loadFile(name, maxAge) {
        const cached = cache.get(name);
        if (pending.has(name)) return pending.get(name);
        if (cached && Date.now() >= cached.time && Date.now() - cached.time < maxAge) return cached;
        const request = json("/api/hazards/" + name).then(data => {
            const entry = { data, time: Date.now() };
            cache.set(name, entry);
            return entry;
        }).finally(() => pending.delete(name));
        pending.set(name, request);
        return request;
    }

    async function showHazard(id, force) {
        const category = document.querySelector("main").dataset.view;
        const volcano = category === "volcano";
        const status = find("hazard-status");
        if (hazard.dataset.category !== category) {
            hazard.dataset.category = category;
            find("hazard-title").textContent = titles[category];
            find("hazard-heading").textContent = volcano ? "噴火警報・火口周辺警報" : "警報・注意報";
            find("hazard-source").href = volcano ? "https://www.jma.go.jp/bosai/map.html#contents=volcano"
                : "https://www.jma.go.jp/bosai/warning/";
            find("hazard-alerts").replaceChildren();
            find("hazard-empty").hidden = true;
        }
        status.textContent = "発表情報を取得中";
        find("hazard-refresh").disabled = true;
        try {
            const [reports, areas] = await Promise.all([
                loadFile(volcano ? "volcano" : "warnings", force ? 0 : interval),
                volcano ? null : loadFile("areas", 24 * 60 * interval),
            ]);
            if (id !== requestID) return;
            const warnings = volcano ? HazardReports.volcano(reports.data)
                : HazardReports.weather(reports.data, areas.data, category);
            if (!renderList("hazard", warnings)) throw new Error("Invalid hazard data");
            status.textContent = "最終確認 " + formatTime(new Date(reports.time).toISOString()) + " JST";
        } catch {
            if (id !== requestID) return;
            cache.delete(volcano ? "volcano" : "warnings");
            if (!volcano) cache.delete("areas");
            renderList("hazard", null);
            status.textContent = "気象庁のページで最新情報をご確認ください。";
        } finally {
            if (id === requestID) find("hazard-refresh").disabled = false;
        }
    }

    async function refresh(event) {
        window.clearTimeout(timer);
        const id = ++requestID;
        if (!visible()) return;
        try {
            if (!hazard.hidden) {
                await showHazard(id, event?.type === "click" || event?.type === "online");
                return;
            }
            const data = await json("/api/weather");
            if (id !== requestID) return;
            const stamp = Date.parse(data.checkedAt);
            if (!Number.isFinite(stamp) || Date.now() - stamp > 3 * interval) throw new Error("Weather information is outdated");
            const flood = renderList("flood", data.flood);
            const rain = renderList("rain", data.rain);
            status.textContent = flood && rain ? "発表情報を取得済み"
                : flood || rain ? "一部の発表情報を取得できません" : "発表情報を取得できません";
            checked.textContent = "最終確認 " + formatTime(data.checkedAt) + " JST";
        } catch {
            if (id !== requestID) return;
            renderList("flood", null);
            renderList("rain", null);
            status.textContent = "発表情報を取得できません";
            checked.textContent = "";
        } finally {
            if (id === requestID && visible()) timer = window.setTimeout(refresh, interval);
        }
    }

    find("hazard-refresh").addEventListener("click", refresh);
    window.addEventListener("hashchange", refresh);
    window.addEventListener("online", refresh);
    window.addEventListener("offline", refresh);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("quake-monitor-suspend", () => {
        suspended = true;
        window.clearTimeout(timer);
    });
    window.addEventListener("quake-monitor-resume", () => {
        suspended = false;
        void refresh();
    });
    void refresh();
})();
