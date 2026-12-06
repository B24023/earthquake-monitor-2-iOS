(() => {
    const api = "/api/earthquake-news/";
    const jma = "https://www.data.jma.go.jp";
    const forecastPage = jma + "/eew/data/nc/fc_hist/";
    const warningHistory = "/api/p2p/history?codes=556&limit=30";
    const atomNamespace = "http://www.w3.org/2005/Atom";
    const reportPrefix = jma + "/developer/xml/data/";
    const reportTypes = {
        VXSE51: ["observation", "震度速報"],
        VXSE52: ["observation", "震源に関する情報"],
        VXSE53: ["observation", "震源・震度に関する情報"],
        VXSE61: ["revision", "顕著な地震の震源要素更新のお知らせ"],
        VXSE62: ["long-period", "長周期地震動に関する観測情報"],
        VYSE50: ["nankai", "南海トラフ地震臨時情報"],
        VYSE51: ["nankai", "南海トラフ地震関連解説情報"],
        VYSE52: ["nankai", "南海トラフ地震関連解説情報"],
    };
    const reportFilename = /^[0-9]{14}_[0-9]+_(VXSE5[123]|VXSE6[12]|VYSE5[012])_[A-Za-z0-9]+\.xml$/;
    const page = find("earthquake-news-page");
    const refreshButton = find("news-refresh");
    const filter = find("news-filter");
    const list = find("news-list");
    const more = find("news-more");
    const minute = 60_000;
    const pageSize = 15;
    const details = new Map();
    const live = new Map();
    let limit = pageSize;
    let rendered = "";
    let suspended = false;
    let timer;

    const child = (node, name) => Array.from(node?.children || []).find(element => element.localName === name);
    const value = (node, name) => child(node, name)?.textContent.trim() || "";
    const clean = text => text.replace(/^\s*【[^】]+】\s*/, "").trim();
    const jst = time => formatTime(time, japaneseDateTime) + " JST";

    function parseAtom(source) {
        const feed = new DOMParser().parseFromString(source, "application/xml").documentElement;
        if (feed.localName !== "feed" || feed.namespaceURI !== atomNamespace) throw new Error("Invalid JMA feed");
        return Array.from(feed.children).filter(entry => entry.localName === "entry").flatMap(entry => {
            const url = child(entry, "link")?.getAttribute("href") || "";
            const file = url.startsWith(reportPrefix) ? url.slice(reportPrefix.length) : "";
            const match = file.match(reportFilename);
            if (!match) return [];
            const title = value(entry, "title");
            const summary = value(entry, "content");
            const time = value(entry, "updated");
            if (!Number.isFinite(Date.parse(time)) || /[（(【［]訓練|[（(【［]試験|^訓練|^試験/.test(title + " " + summary)) return [];
            const [kind, category] = reportTypes[match[1]];
            const bulletinHeading = summary.match(/^【([^】]*南海トラフ[^】]*)】/)?.[1];
            const headline = kind === "nankai" && bulletinHeading ? bulletinHeading : title || category;
            return [{ id: file, file, kind, category, title: headline, summary: clean(summary), time, url, source: "気象庁", timeLabel: "掲載" }];
        });
    }

    function parseForecasts(source) {
        const archive = new DOMParser().parseFromString(source, "text/html").querySelector("#event_list");
        if (!archive) throw new Error("Invalid JMA forecast history");
        return Array.from(archive.querySelectorAll("tr.eew_event")).flatMap(row => {
            const [when, name, magnitude, observed] = Array.from(row.querySelectorAll("td"));
            const path = when?.querySelector("a")?.getAttribute("href") || "";
            const stamp = when?.textContent.trim().match(/^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}:\d{2})$/);
            const epicenter = name?.textContent.trim();
            if (!stamp || !epicenter || !/^\.\/\d{4}\/\d{2}\/\d{14}\/index\.html$/.test(path)) return [];
            const time = stamp.slice(1, 4).join("-") + "T" + stamp[4] + ":00+09:00";
            if (!Number.isFinite(Date.parse(time))) return [];
            const mag = magnitude?.textContent.trim();
            const intensity = observed?.textContent.trim().normalize("NFKC");
            const items = [];
            if (/^\d+\.\d+$/.test(mag)) items.push("M" + mag);
            if (/^(?:[1-4]|[56][弱強+-]|7)$/.test(intensity)) items.push("観測最大震度 " + intensityText(intensity));
            return [{ id: path, kind: "eew", category: "緊急地震速報（予報・公開履歴）", title: epicenter,
                summary: items.join("　"), time, url: forecastPage + path.slice(2), source: "気象庁", timeLabel: "地震発生" }];
        });
    }

    function warningFrom(report) {
        const issue = report?.issue;
        const stamp = issue?.time?.match?.(/^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}:\d{2}:\d{2})$/);
        if (report?.code !== 556 || report.test || report.training || typeof report.cancelled !== "boolean"
            || !stamp || typeof issue.eventId !== "string" || !/^\d{14}$/.test(issue.eventId)
            || !/^[1-9]\d*$/.test(String(issue.serial))) return;
        const time = stamp.slice(1, 4).join("-") + "T" + stamp[4] + "+09:00";
        if (!Number.isFinite(Date.parse(time))) return;
        const hypocenter = report.earthquake?.hypocenter?.name;
        const category = "緊急地震速報（警報）";
        const title = report.cancelled ? "緊急地震速報（警報）の取消"
            : typeof hypocenter === "string" && hypocenter.trim() ? hypocenter.trim() : category;
        const areas = Array.isArray(report.areas)
            ? [...new Set(report.areas.map(area => area?.name).filter(name => typeof name === "string" && name.trim()))]
            : [];
        return { id: "warning:" + issue.eventId + ":" + issue.serial, kind: "eew", category, title,
            summary: report.cancelled ? "警報の取消報です。" : areas.length ? "警報対象地域　" + areas.join("、") : "",
            time, source: "P2P地震情報", timeLabel: "発表" };
    }

    const fetchText = path => requestResource(path, "text");

    const sources = [
        { url: api + "latest.xml", interval: minute, parse: parseAtom, merge: true, label: "気象庁の新着" },
        { url: api + "history.xml", interval: 60 * minute, parse: parseAtom, label: "過去の公開電文" },
        { url: api + "forecasts.html", interval: 5 * minute, parse: parseForecasts, label: "緊急地震速報（予報）の公開履歴" },
        { url: warningHistory, interval: minute, parse: text => JSON.parse(text).map(warningFrom).filter(Boolean), label: "緊急地震速報（警報）" },
    ];

    function order(first, second) {
        return Date.parse(second.time) - Date.parse(first.time) || second.id.localeCompare(first.id);
    }

    async function update(source) {
        if (source.pending || Date.now() < (source.next || 0)) return;
        source.pending = true;
        source.next = Date.now() + source.interval;
        try {
            const incoming = source.parse(await fetchText(source.url));
            if (source.merge) {
                const items = new Map((source.entries || []).map(item => [item.id, item]));
                for (const item of incoming) items.set(item.id, item);
                source.entries = [...items.values()].sort(order).slice(0, 160);
            } else {
                source.entries = incoming;
            }
            source.checked = Date.now();
            source.failed = false;
        } catch {
            source.failed = true;
            source.next = Date.now() + minute;
        } finally {
            source.pending = false;
        }
    }

    function element(tag, text, className) {
        const node = document.createElement(tag);
        if (text) node.textContent = text;
        if (className) node.className = className;
        return node;
    }

    function link(text, url) {
        const anchor = element("a", text);
        anchor.href = url;
        return anchor;
    }

    function reportDetails(source) {
        const report = new DOMParser().parseFromString(source, "application/xml").documentElement;
        if (report.localName !== "Report" || report.namespaceURI !== "http://xml.kishou.go.jp/jmaxml1/") {
            throw new Error("Invalid JMA report");
        }
        const control = child(report, "Control");
        const head = child(report, "Head");
        const body = child(report, "Body");
        const issued = value(head, "ReportDateTime");
        const type = value(head, "InfoType");
        if (value(control, "Status") !== "通常" || !["発表", "訂正", "取消"].includes(type)
            || !Number.isFinite(Date.parse(issued))) throw new Error("Unofficial JMA report");
        const part = element("div");
        part.append(element("p", "気象庁 " + type + " " + jst(issued), "news-meta"));
        const earthquake = child(body, "Earthquake");
        const area = child(child(earthquake, "Hypocenter"), "Area");
        const observation = child(child(body, "Intensity"), "Observation");
        const maxIntensity = value(observation, "MaxInt");
        const maxLong = value(observation, "MaxLgInt");
        const origin = value(earthquake, "OriginTime");
        const mag = value(earthquake, "Magnitude");
        const facts = [
            ["発生", Number.isFinite(Date.parse(origin)) ? jst(origin) : ""],
            ["震源", value(area, "Name")],
            ["マグニチュード", /^\d+(\.\d+)?$/.test(mag) ? mag : ""],
            ["観測最大震度", maxIntensity !== "不明" ? intensityText(maxIntensity || "") : ""],
            ["長周期地震動", /^[1-4]$/.test(maxLong) ? "最大階級 " + maxLong : ""],
        ].filter(([, text]) => text && type !== "取消");
        if (facts.length) {
            const terms = element("dl", "", "news-facts");
            for (const [name, text] of facts) {
                const pair = element("div");
                pair.append(element("dt", name), element("dd", text));
                terms.append(pair);
            }
            part.append(terms);
        }
        const comments = child(body, "Comments");
        const texts = new Set([value(child(head, "Headline"), "Text"), value(body, "Text"),
            value(child(comments, "ForecastComment"), "Text"), value(child(comments, "VarComment"), "Text")].filter(Boolean));
        for (const text of texts) part.append(element("p", text, "news-body-text"));
        return part;
    }

    async function openReport(item, container, toggle) {
        if (!toggle.open || container.dataset.state) return;
        container.dataset.state = "loading";
        container.textContent = "気象庁の発表文を取得中";
        try {
            let text = details.get(item.file);
            if (!text) text = await fetchText(api + item.file);
            const content = reportDetails(text);
            details.set(item.file, text);
            container.replaceChildren(content);
            container.dataset.state = "ready";
        } catch {
            container.textContent = "発表文を取得できませんでした。閉じて開き直すか、気象庁の原文をご確認ください。";
            delete container.dataset.state;
        }
    }

    function card(item) {
        const article = element("article", "", "news-article");
        const meta = element("div", "", "news-meta");
        const category = element("span", item.category, "news-category");
        category.dataset.kind = item.kind;
        const time = element("time", item.timeLabel + " " + jst(item.time));
        time.dateTime = item.time;
        meta.append(category, time);
        const title = element("h2", item.title);
        article.append(meta, title);
        if (item.summary && item.summary !== item.title) article.append(element("p", item.summary, "news-lead"));
        if (item.file) {
            const toggle = element("details", "", "news-details");
            const content = element("div");
            content.setAttribute("aria-live", "polite");
            toggle.append(element("summary", "発表文を読む"), content, link("気象庁の原文（XML）", item.url));
            toggle.addEventListener("toggle", () => void openReport(item, content, toggle));
            article.append(toggle);
        } else {
            const footer = element("p", item.source, "news-source");
            if (item.url) footer.append(" · ", link("気象庁の予報詳細", item.url));
            article.append(footer);
        }
        return article;
    }

    function render() {
        const items = new Map();
        for (const source of sources) {
            for (const item of source.entries || []) items.set(item.id, item);
        }
        for (const [id, item] of live) items.set(id, item);
        const results = [...items.values()].filter(item => filter.value === "all" || filter.value === item.kind)
            .sort(order);
        const showing = results.slice(0, limit);
        const fingerprint = showing.map(item => item.id).join("|");
        if (rendered !== fingerprint) {
            const cards = new Map(Array.from(list.children, node => [node.dataset.id, node]));
            list.replaceChildren(...showing.map(item => {
                const node = cards.get(item.id) || card(item);
                node.dataset.id = item.id;
                return node;
            }));
            rendered = fingerprint;
        }
        const unavailable = sources.filter(source => source.failed).map(source => source.label);
        const requested = sources.some(source => source.pending);
        const loaded = sources.some(source => source.entries);
        const status = unavailable.length ? "取得できなかった情報　" + unavailable.join("、") : "";
        const checked = Math.max(...sources.map(source => source.checked || 0));
        const message = status || (requested ? "発表を取得中"
            : checked ? "最終確認 " + jst(new Date(checked).toISOString()) : "");
        find("news-status").textContent = message;
        find("news-status").hidden = !message;
        const empty = find("news-empty");
        empty.hidden = results.length > 0 || requested || !loaded;
        empty.textContent = "取得した発表の中に、この種類の記事はありません。";
        more.hidden = results.length <= limit;
    }

    function visible() {
        return !page.hidden && !document.hidden && !suspended;
    }

    async function refresh() {
        window.clearTimeout(timer);
        if (!visible()) return;
        const work = sources.map(update);
        refreshButton.disabled = sources.some(source => source.pending);
        render();
        await Promise.all(work);
        refreshButton.disabled = sources.some(source => source.pending);
        if (visible()) {
            render();
            window.clearTimeout(timer);
            const next = Math.min(...sources.map(source => source.next || Date.now()));
            timer = window.setTimeout(refresh, Math.max(300, next - Date.now()));
        }
    }

    filter.addEventListener("change", () => {
        limit = pageSize;
        render();
    });
    more.addEventListener("click", () => {
        limit += pageSize;
        render();
    });
    refreshButton.addEventListener("click", () => {
        for (const source of sources) if (source.interval === minute) source.next = 0;
        void refresh();
    });
    window.addEventListener("hashchange", refresh);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("quake-monitor-suspend", () => {
        suspended = true;
        window.clearTimeout(timer);
    });
    window.addEventListener("quake-monitor-resume", () => {
        suspended = false;
        void refresh();
    });
    window.addEventListener("quake-monitor-news-warning", event => {
        const item = warningFrom(event.detail);
        if (!item) return;
        live.set(item.id, item);
        if (live.size > 30) live.delete(live.keys().next().value);
        if (visible()) render();
    });
    void refresh();
})();
