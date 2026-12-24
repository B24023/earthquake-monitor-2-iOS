(() => {
    const page = find("weather-page");
    const status = find("weather-status");
    const checked = find("weather-checked");
    const interval = 60_000;
    const pdfURL = /^https:\/\/www\.jma\.go\.jp\/bosai\/flood\/data\/r8\/pdf\/[A-Za-z0-9_.-]+\.pdf$/;
    let suspended = false;
    let loading = false;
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
            time.textContent = formatTime(item.reportedAt) + " 発表";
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
        const message = find(category + "-status");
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
        return !page.hidden && !document.hidden && !suspended;
    }

    async function refresh() {
        window.clearTimeout(timer);
        if (!visible() || loading) return;
        loading = true;
        try {
            const data = await json("/api/weather");
            const stamp = Date.parse(data.checkedAt);
            if (!Number.isFinite(stamp) || Date.now() - stamp > 3 * interval) throw new Error("Weather information is outdated");
            const flood = renderList("flood", data.flood);
            const rain = renderList("rain", data.rain);
            status.textContent = flood && rain ? "発表情報を取得済み"
                : flood || rain ? "一部の発表情報を取得できません" : "発表情報を取得できません";
            checked.textContent = "最終確認 " + formatTime(data.checkedAt) + " JST";
        } catch {
            renderList("flood", null);
            renderList("rain", null);
            status.textContent = "発表情報を取得できません";
            checked.textContent = "";
        } finally {
            loading = false;
            if (visible()) timer = window.setTimeout(refresh, interval);
        }
    }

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
