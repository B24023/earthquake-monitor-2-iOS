const find = id => document.getElementById(id);
const canvas = find("map");
const context = canvas.getContext("2d");
const nationalView = { west: 121, east: 151, south: 22, north: 48 };
const intensityColors = new Map([
    ["1", "#316d83"], ["2", "#14786d"], ["3", "#3c751b"], ["4", "#8b610a"],
    ["5-", "#ad480c"], ["5+", "#b43220"], ["6-", "#a52a53"], ["6+", "#80316a"], ["7", "#5c327d"]
]);
const intensityOrder = [...intensityColors.keys()];
// Allow time for the feed request within the 30-second update target.
const CATALOG_POLL_MS = 25_000;
const timeOptions = {
    timeZone: "Asia/Tokyo", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
};
const japaneseTime = new Intl.DateTimeFormat("ja-JP", timeOptions);
const japaneseTimeWithSeconds = new Intl.DateTimeFormat("ja-JP", { ...timeOptions, second: "2-digit" });
const japaneseDateTime = new Intl.DateTimeFormat("ja-JP", { ...timeOptions, year: "numeric" });
const advisoryPages = new Map([
    ["hokkaido", "https://www.jma.go.jp/bosai/nceq/"],
    ["nankai", "https://www.jma.go.jp/bosai/nteq/"],
]);
const dayMs = 24 * 60 * 60 * 1000;
const advisoryHighlightDays = new Map([
    ["調査中", 1], ["巨大地震警戒", 14], ["巨大地震注意", 7], ["発表あり", 7],
]);

let land = [];
let mapFailed = false;
let catalog = [];
let currentEvent = null;
let currentDetails = null;
let view = nationalView;
let markers = [];
let followsLatest = true;
let detailRequest = 0;
let detailLoading = false;
let catalogLoading = false;
let catalogChecked = false;
let catalogTimer;
let catalogSuspended = false;
let advisorySnapshot;
const advisoryHeadlines = new Map();
const advisoryRequests = new Set();
let advisoryTimer;
let advisoryRenderKey;

function intensityText(value) {
    return value?.replace("-", "弱").replace("+", "強") || "—";
}

function setIntensity(element, value) {
    element.dataset.level = value || "";
    element.textContent = intensityText(value);
}

function formatTime(value, formatter = japaneseTime) {
    const stamp = Date.parse(value);
    return Number.isFinite(stamp) ? formatter.format(stamp) : "—";
}

function updateTime(element, value) {
    element.dateTime = value || "";
    element.textContent = formatTime(value);
}

function nankaiCallEnded(advisory, headline) {
    if (!headline || !["巨大地震注意", "巨大地震警戒"].includes(advisory.status)) return false;
    const date = Object.fromEntries(japaneseTime.formatToParts(Date.parse(advisory.reportedAt))
        .map(({ type, value }) => [type, value]));
    const number = value => String(Number(value)).padStart(2, "0").replace(/^0/, "0?");
    const release = new RegExp(`(?:^|[^0-9])${number(date.month)}月${number(date.day)}日`
        + `${number(date.hour)}時${number(date.minute)}分[^。]{0,40}南海トラフ地震臨時情報\\(${advisory.status}\\)`);
    const text = headline.normalize("NFKC").replace(/\s/g, "");
    const ended = /特別な注意の呼び[か掛]け」?(?:の期間)?(?:を|は)、?終了(?:しました|しています|となりました)/;
    // A follow-up must refer to the exact bulletin before it can change its displayed status.
    return release.test(text) && ended.test(text);
}

// The call runs through the first full hour after 168 hours from the earthquake in JST.
// The bulletin time can be on the next calendar day. Use the event in the JMA headline.
function hokkaidoCallEnd(advisory, headline) {
    const hour = 3600000;
    const issued = Date.parse(advisory.issuedAt || advisory.reportedAt);
    const text = (headline || "").normalize("NFKC").replace(/\s/g, "");
    const parts = text.match(/^(?:本日|昨日)?\(?(?:(\d{1,2})月)?(\d{1,2})日\)?(\d{1,2})時(\d{1,2})分/);
    if (parts && +parts[3] < 24 && +parts[4] < 60) {
        for (let offset = 0; offset <= 2; offset++) {
            const date = new Date(issued + 9 * hour - offset * dayMs);
            if (date.getUTCDate() !== +parts[2] || (parts[1] && date.getUTCMonth() + 1 !== +parts[1])) continue;
            date.setUTCHours(+parts[3], +parts[4], 0, 0);
            const origin = date.getTime() - 9 * hour;
            if (origin <= issued) return Math.ceil(origin / hour) * hour + 7 * dayMs;
        }
    }
    // A missing bulletin must not shorten the call. Use the issue time as a conservative fallback.
    return Math.ceil(issued / hour) * hour + 7 * dayMs;
}

function renderAdvisories() {
    window.clearTimeout(advisoryTimer);
    const { advisories, stale, checkedAt } = advisorySnapshot;
    const now = Date.now();
    const cards = [];
    for (const advisory of advisories) {
        const url = advisoryPages.get(advisory.kind);
        const issued = Date.parse(advisory.reportedAt);
        if (!url || !Number.isFinite(issued)) continue;
        const age = now - issued;
        const closed = ["取消", "調査終了"].includes(advisory.status);
        const headline = advisoryHeadlines.get(advisory.followupRevision);
        const hokkaido = advisory.kind === "hokkaido";
        let ended = false;
        let followupAt = advisory.followupAt;
        if (hokkaido) {
            const end = closed ? issued : hokkaidoCallEnd(advisory, headline);
            const expires = end + 12 * 60 * 60 * 1000;
            if (now >= expires) continue;
            const deadline = now < end ? end : expires;
            advisoryTimer = window.setTimeout(renderAdvisories, Math.min(deadline - now, 2_147_483_647));
            ended = !closed && now >= end;
            followupAt = new Date(end).toISOString();
        } else {
            if (age >= (closed ? 1 : 30) * dayMs) continue;
            ended = nankaiCallEnded(advisory, headline);
        }
        const recent = hokkaido ? !ended && !closed : age < (advisoryHighlightDays.get(advisory.status) ?? 1) * dayMs;
        const level = stale || closed || ended || !recent ? "neutral"
            : advisory.status === "巨大地震警戒" ? "warning" : "attention";
        cards.push({ ...advisory, url, level, ended, recent, followupAt });
    }

    const key = JSON.stringify([cards, stale ? checkedAt : null, stale]);
    if (key === advisoryRenderKey) return;
    advisoryRenderKey = key;
    find("earthquake-advisories").hidden = !cards.length;
    const status = find("advisory-feed-status");
    status.hidden = !stale;
    status.textContent = stale ? `更新できません。最終取得 ${formatTime(checkedAt, japaneseDateTime)} JST 時点の発表です。` : "";
    find("advisory-list").replaceChildren(...cards.map(advisory => {
        const item = document.createElement("li");
        item.className = "advisory";
        item.dataset.level = advisory.level;
        const content = document.createElement("div");
        const heading = document.createElement("div");
        heading.className = "advisory-heading";
        const title = document.createElement("h2");
        title.textContent = advisory.title;
        const badge = document.createElement("span");
        badge.className = "advisory-status";
        badge.textContent = advisory.ended ? "特別な注意の呼びかけ終了" : advisory.status;
        heading.append(title, badge);

        const meta = document.createElement("p");
        meta.className = "advisory-meta";
        const time = document.createElement("time");
        time.dateTime = advisory.reportedAt;
        time.textContent = `${formatTime(advisory.reportedAt, japaneseDateTime)} JST`;
        meta.append(advisory.recent ? "発表 " : "前回の発表 ", time);
        if (advisory.ended && advisory.kind === "hokkaido") meta.append(" · 終了 " + formatTime(advisory.followupAt, japaneseDateTime) + " JST");
        else if (advisory.ended) meta.append(`（${advisory.status}） · 続報 ${formatTime(advisory.followupAt)} JST`);
        content.append(heading, meta);

        const link = document.createElement("a");
        link.href = advisory.url;
        link.textContent = "気象庁の発表を確認";
        link.setAttribute("aria-label", `${advisory.title}を気象庁で確認`);
        item.append(content, link);
        return item;
    }));
}

function updateAdvisories({ advisories = [], stale, checkedAt }) {
    advisorySnapshot = { advisories, stale, checkedAt };
    renderAdvisories();
    const revisions = new Set(advisories.map(item => item.followupRevision).filter(Boolean));
    for (const key of advisoryHeadlines.keys()) if (!revisions.has(key)) advisoryHeadlines.delete(key);
    if (!stale) for (const revision of revisions) void loadAdvisoryHeadline(revision);
}

async function loadAdvisoryHeadline(revision) {
    if (advisoryRequests.has(revision) || advisoryHeadlines.has(revision)) return;
    advisoryRequests.add(revision);
    try {
        const result = await json(`/api/advisory-followup/${encodeURIComponent(revision)}`);
        if (!advisorySnapshot.advisories.some(item => item.followupRevision === revision)) return;
        advisoryHeadlines.set(revision, result.headline);
        renderAdvisories();
    } catch {
        // Keep the official bulletin and retry its follow-up on the next catalog refresh.
    } finally {
        advisoryRequests.delete(revision);
    }
}

const json = url => requestResource(url, "json");

function requestResource(url, responseType) {
    return new Promise((resolve, reject) => {
        // WKWebView supports same-origin XMLHttpRequest for our custom scheme.
        const request = new XMLHttpRequest();
        request.open("GET", url);
        request.responseType = responseType;
        request.timeout = 12_000;
        request.onload = () => {
            if (request.status < 200 || request.status >= 300 || request.response === null) {
                reject(new Error(`HTTP ${request.status}`));
                return;
            }
            resolve(request.response);
        };
        request.onerror = request.ontimeout = () => reject(new Error("Network request failed"));
        request.send();
    });
}

function drawMap() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const pixelRatio = Math.min(devicePixelRatio, 2);
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

    const lonCenter = (view.west + view.east) / 2;
    const latCenter = (view.south + view.north) / 2;
    const longitudeScale = Math.cos(latCenter * Math.PI / 180);
    const scale = Math.min((width - 36) / ((view.east - view.west) * longitudeScale),
        (height - 36) / (view.north - view.south));
    const x = lon => width / 2 + (lon - lonCenter) * longitudeScale * scale;
    const y = lat => height / 2 - (lat - latCenter) * scale;
    context.fillStyle = "#102b38";
    context.fillRect(0, 0, width, height);

    context.lineWidth = 1;
    context.strokeStyle = "#294653";
    context.fillStyle = "#a9c1c5";
    context.font = "11px system-ui";
    const step = view.east - view.west <= 10 ? 1 : 5;
    for (let lon = Math.ceil(view.west / step) * step; lon <= view.east; lon += step) {
        context.beginPath();
        context.moveTo(x(lon), 0);
        context.lineTo(x(lon), height);
        context.stroke();
        context.fillText(`${lon}°E`, x(lon) + 4, height - 9);
    }
    for (let lat = Math.ceil(view.south / step) * step; lat <= view.north; lat += step) {
        context.beginPath();
        context.moveTo(0, y(lat));
        context.lineTo(width, y(lat));
        context.stroke();
        context.fillText(`${lat}°N`, 7, y(lat) - 4);
    }

    context.strokeStyle = "#6c9894";
    context.fillStyle = "#315658";
    for (const polygon of land) {
        context.beginPath();
        for (const ring of polygon) {
            context.moveTo(x(ring[0][0]), y(ring[0][1]));
            for (let index = 1; index < ring.length; index++) {
                const [lon, lat] = ring[index];
                context.lineTo(x(lon), y(lat));
            }
            context.closePath();
        }
        context.fill("evenodd");
        context.stroke();
    }

    markers = (currentDetails?.stations || [])
        .filter(point => point.lat !== null && point.lon !== null && intensityColors.has(point.intensity))
        .sort((a, b) => intensityOrder.indexOf(a.intensity) - intensityOrder.indexOf(b.intensity))
        .map(point => ({ ...point, x: x(point.lon), y: y(point.lat) }));
    for (const marker of markers) {
        context.beginPath();
        const strong = intensityOrder.indexOf(marker.intensity) >= 3;
        context.arc(marker.x, marker.y, strong ? 7 : 5, 0, 2 * Math.PI);
        context.fillStyle = intensityColors.get(marker.intensity);
        context.fill();
        context.strokeStyle = "#f5faf4";
        context.stroke();
    }
    if (currentEvent?.epicenter) {
        const { lon, lat } = currentEvent.epicenter;
        const px = x(lon), py = y(lat);
        context.beginPath();
        context.moveTo(px - 7, py - 7);
        context.lineTo(px + 7, py + 7);
        context.moveTo(px + 7, py - 7);
        context.lineTo(px - 7, py + 7);
        context.lineCap = "round";
        context.lineWidth = 4;
        context.strokeStyle = "#102b38";
        context.stroke();
        context.lineWidth = 2;
        context.strokeStyle = "#ffa276";
        context.stroke();
    }
}

function mapNote() {
    if (mapFailed) return "背景地図を取得できません。観測震度は下の一覧で確認できます。";
    if (!currentDetails) return "観測点の情報を待っています。";
    if (!markers.length) return "この発表で地図に表示できる観測点はありません。";
    const extra = currentDetails.stations.length - markers.length;
    return `地図に ${markers.length} 地点を表示${extra ? `（一覧のみ ${extra} 地点）` : ""}。点を選ぶと観測点名と震度を確認できます。`;
}

function renderEvents() {
    const items = catalog.map(event => {
        const item = document.createElement("li");
        const button = document.createElement("button");
        const badge = document.createElement("span");
        const info = document.createElement("span");
        const name = document.createElement("strong");
        const time = document.createElement("time");
        button.type = "button";
        button.className = "event-button";
        button.dataset.event = event.id;
        badge.className = "intensity";
        setIntensity(badge, event.maximum);
        name.textContent = event.name;
        updateTime(time, event.occurredAt || event.reportedAt);
        info.append(name, time);
        button.append(badge, info);
        button.addEventListener("click", () => {
            followsLatest = event.id === catalog[0]?.id;
            selectEvent(event);
        });
        item.append(button);
        return item;
    });
    find("events").replaceChildren(...items);
    find("empty-events").hidden = items.length > 0;
    syncSelection();
}

function syncSelection() {
    for (const button of find("events").querySelectorAll("button")) {
        button.setAttribute("aria-current", String(button.dataset.event === currentEvent?.id));
    }
    find("latest").hidden = followsLatest || !catalog.length;
}

function renderObservations() {
    const search = find("search").value.trim().normalize("NFKC");
    const stations = currentDetails?.stations || [];
    const observations = stations.length ? stations : currentDetails?.areas || [];
    const matches = observations.filter(point => point.name.normalize("NFKC").includes(search))
        .sort((a, b) => intensityOrder.indexOf(b.intensity) - intensityOrder.indexOf(a.intensity));
    const rows = matches.map(point => {
        const row = document.createElement("tr");
        const name = document.createElement("td");
        const intensity = document.createElement("td");
        name.textContent = point.name;
        if (point.intensity) {
            const badge = document.createElement("span");
            badge.className = "intensity";
            setIntensity(badge, point.intensity);
            intensity.append(badge);
        } else {
            intensity.textContent = "未入電";
        }
        row.append(name, intensity);
        return row;
    });
    find("observations").replaceChildren(...rows);
    find("search-box").hidden = !observations.length;
    find("observation-table").hidden = !rows.length;
    const note = find("observation-note");
    note.hidden = rows.length > 0;
    note.textContent = observations.length ? "一致する地点・地域がありません。" : "この発表に地点別の観測震度はありません。";
    find("report-time").textContent = currentEvent
        ? `${formatTime(currentEvent.reportedAt)} 発表${observations.length && !stations.length ? " · 地域別最大震度" : ""}`
        : "";
}

function renderSummary(event) {
    setIntensity(find("maximum"), event?.maximum);
    find("event-name").textContent = event?.name || "表示できる地震情報がありません";
    find("report-kind").textContent = event?.kind || "";
    find("origin").textContent = formatTime(event?.occurredAt);
    find("magnitude").textContent = event?.magnitude || "—";
    find("depth").textContent = event?.depth === 0 ? "ごく浅い" : event?.depth == null ? "—" : `${event.depth} km`;
    find("focus").disabled = !event?.epicenter && !markers.length;
}

async function selectEvent(event) {
    if (detailLoading && event.revision === currentEvent?.revision) return;
    if (event.id !== currentEvent?.id) {
        view = nationalView;
        find("search").value = "";
    }
    const request = ++detailRequest;
    detailLoading = true;
    currentEvent = event;
    currentDetails = null;
    syncSelection();
    drawMap();
    renderSummary(event);
    renderObservations();
    find("observation-note").textContent = "観測震度を読み込んでいます。";
    find("map-note").textContent = mapNote();
    try {
        const detail = await json(`/api/earthquakes/${event.id}`);
        if (request !== detailRequest) return;
        currentEvent = detail.event;
        currentDetails = detail;
        drawMap();
        renderSummary(detail.event);
        renderObservations();
        find("map-note").textContent = mapNote();
    } catch {
        if (request !== detailRequest) return;
        find("observation-note").textContent = "観測震度を取得できません。次回の更新時に再取得します。";
    } finally {
        if (request === detailRequest) detailLoading = false;
    }
}

async function refresh() {
    if (catalogLoading || catalogSuspended || document.hidden) return;
    window.clearTimeout(catalogTimer);
    catalogLoading = true;
    let refreshAt = performance.now() + CATALOG_POLL_MS;
    try {
        const data = await json("/api/earthquakes");
        updateAdvisories(data);
        if (Number.isFinite(data.refreshAfterMs) && data.refreshAfterMs >= 0) {
            refreshAt = Math.min(refreshAt, performance.now() + data.refreshAfterMs + 1);
        }
        const status = find("feed-status");
        status.dataset.state = data.stale ? "stale" : "ready";
        status.textContent = data.stale ? "一覧の更新が停止しています" : "地震情報を取得済み";
        find("last-checked").textContent = `最終取得 ${formatTime(data.checkedAt, japaneseTimeWithSeconds)} JST`;
        const newCatalog = data.events;
        if (JSON.stringify(newCatalog.map(item => item.revision)) !== JSON.stringify(catalog.map(item => item.revision))) {
            catalog = newCatalog;
            renderEvents();
        }
        if (!catalog.length) {
            ++detailRequest;
            detailLoading = false;
            currentEvent = null;
            currentDetails = null;
            view = nationalView;
            find("empty-events").hidden = false;
            find("empty-events").textContent = "配信一覧に地震情報がありません。";
            drawMap();
            renderSummary(null);
            renderObservations();
            find("map-note").textContent = mapNote();
            return;
        }
        const selected = followsLatest ? catalog[0] : catalog.find(event => event.id === currentEvent?.id);
        if (!selected) followsLatest = true;
        const target = selected || catalog[0];
        if (target.revision !== currentEvent?.revision || !currentDetails) selectEvent(target);
    } catch {
        if (advisorySnapshot) updateAdvisories({ ...advisorySnapshot, stale: true });
        const status = find("feed-status");
        status.dataset.state = "stale";
        status.textContent = catalog.length ? "一覧の更新が停止しています" : "地震情報を取得できません";
        find("empty-events").textContent = "取得できませんでした。自動で再接続します。";
    } finally {
        catalogLoading = false;
        catalogChecked = true;
        window.dispatchEvent(new Event("earthquake-catalog-checked"));
        if (!catalogSuspended && !document.hidden) {
            catalogTimer = window.setTimeout(refresh, Math.max(250, refreshAt - performance.now()));
        }
    }
}

function restartCatalogPolling() {
    window.clearTimeout(catalogTimer);
    void refresh();
}

for (const intensity of intensityOrder) {
    const item = document.createElement("li");
    item.className = "intensity";
    setIntensity(item, intensity);
    find("legend").append(item);
}
find("latest").addEventListener("click", () => {
    followsLatest = true;
    selectEvent(catalog[0]);
});
find("national").addEventListener("click", () => {
    view = nationalView;
    drawMap();
});
find("focus").addEventListener("click", () => {
    const points = [...markers];
    if (currentEvent?.epicenter) points.push(currentEvent.epicenter);
    if (!points.length) return;
    const lons = points.map(point => point.lon);
    const lats = points.map(point => point.lat);
    const middleLon = (Math.min(...lons) + Math.max(...lons)) / 2;
    const middleLat = (Math.min(...lats) + Math.max(...lats)) / 2;
    const width = Math.max(2, (Math.max(...lons) - Math.min(...lons)) * 1.25);
    const height = Math.max(1.6, (Math.max(...lats) - Math.min(...lats)) * 1.25);
    view = { west: middleLon - width / 2, east: middleLon + width / 2,
        south: middleLat - height / 2, north: middleLat + height / 2 };
    drawMap();
});
canvas.addEventListener("click", event => {
    const bounds = canvas.getBoundingClientRect();
    let nearest;
    let distance = 13;
    for (const marker of markers) {
        const against = Math.hypot(marker.x - (event.clientX - bounds.left), marker.y - (event.clientY - bounds.top));
        if (against <= distance) {
            distance = against;
            nearest = marker;
        }
    }
    find("map-note").textContent = nearest
        ? `${nearest.name} · 震度 ${intensityText(nearest.intensity)}`
        : mapNote();
});
find("search").addEventListener("input", renderObservations);
new ResizeObserver(drawMap).observe(canvas);
json("/assets/land.json").then(data => {
    land = data;
    drawMap();
}).catch(() => {
    mapFailed = true;
    find("map-note").textContent = mapNote();
});
document.addEventListener("visibilitychange", restartCatalogPolling);
window.addEventListener("quake-monitor-resume", () => {
    catalogSuspended = false;
    if (advisorySnapshot) renderAdvisories();
    restartCatalogPolling();
});
window.addEventListener("quake-monitor-suspend", () => {
    catalogSuspended = true;
    window.clearTimeout(catalogTimer);
});
window.addEventListener("online", restartCatalogPolling);
restartCatalogPolling();
