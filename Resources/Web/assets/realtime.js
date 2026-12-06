(() => {
    const endpoint = "wss://api.p2pquake.net/v2/ws";
    const historyUrl = "/api/p2p/history";
    const observedScales = new Map([
        [30, "3"], [40, "4"], [45, "5-"], [50, "5+"], [55, "6-"], [60, "6+"], [70, "7"]
    ]);
    const popupLifetimeMs = 10 * 60_000;
    const initialRetryMs = 2_000;
    const popup = find("recent-earthquake");
    let connection;
    let suspended = false;
    let reconnectTimer;
    let retryMs = initialRetryMs;
    let latestWarning;
    let latestObservation;
    let shownEvent;
    let expiryTimer;

    function parseJstTime(value) {
        if (typeof value !== "string" || !/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{3})?$/.test(value)) {
            return NaN;
        }
        return Date.parse(value.replaceAll("/", "-").replace(" ", "T") + "+09:00");
    }

    function sameEarthquake(first, second) {
        if (first.eventId && second.eventId) return first.eventId === second.eventId;
        // Observation reports lack the warning ID, so compare origin minute and any known epicenter.
        return Math.floor(first.occurredAt / 60_000) === Math.floor(second.occurredAt / 60_000)
            && (!first.name || !second.name || first.name === second.name);
    }

    function isListed(report) {
        report.listed ||= catalog.some(event => (report.eventId && report.eventId === event.id)
            || sameEarthquake(report, {
                occurredAt: Date.parse(event.occurredAt),
                name: event.kind === "震度速報" || event.name === "震源情報の発表待ち" ? "" : event.name,
            }));
        return report.listed;
    }

    function updatePopup() {
        window.clearTimeout(expiryTimer);
        const warning = latestWarning;
        const observation = latestObservation;
        const linked = warning && observation && sameEarthquake(warning, observation);
        const warningIsRelevant = warning && (!warning.cancelled || linked || (popup.open && shownEvent?.eventId === warning.eventId));
        const showWarning = warningIsRelevant && (!observation || linked || warning.startedAt >= observation.occurredAt);
        const shownWarning = showWarning ? warning : null;
        const shownObservation = !showWarning || linked ? observation : null;
        const event = shownObservation || shownWarning;
        if (!event || (!shownWarning && !catalogChecked)) return;

        const remaining = (event.occurredAt || event.startedAt) + popupLifetimeMs - Date.now();
        const listed = (shownWarning && isListed(shownWarning)) || (shownObservation && isListed(shownObservation));
        const cancelled = shownWarning?.cancelled && !shownObservation;
        const sameAsShown = shownEvent && sameEarthquake(shownEvent, event);
        if (remaining <= 0 || listed) {
            if (popup.open) popup.close();
            return;
        }
        if (sameAsShown && !popup.open) return;

        // Keep the warning ID after the changeover to observations.
        shownEvent = { ...event, eventId: shownWarning?.eventId };
        const warningOnly = shownWarning && !shownObservation;
        popup.dataset.state = warningOnly && !cancelled ? "warning" : "observed";
        find("recent-earthquake-title").textContent = cancelled ? "緊急地震速報（警報）の取消"
            : warningOnly ? "緊急地震速報（警報）" : "直近の地震";
        find("recent-earthquake-status").textContent = cancelled ? "取消報を受信"
            : warningOnly ? "観測結果待ち · 補助表示" : "気象庁の履歴への反映待ち";
        find("recent-earthquake-maximum-row").hidden = !shownObservation;
        if (shownObservation) setIntensity(find("recent-earthquake-maximum"), shownObservation.maximum);

        const areas = warningOnly && !cancelled ? shownWarning.areas : [];
        find("recent-earthquake-areas-row").hidden = !areas.length;
        find("recent-earthquake-areas").textContent = areas.join("・");
        const name = cancelled ? "" : (event.name || shownWarning?.name || "");
        find("recent-earthquake-name-row").hidden = !name;
        find("recent-earthquake-name").textContent = name;
        setPopupTime("issued", warningOnly ? shownWarning.reportedAt : NaN);
        setPopupTime("time", event.occurredAt);
        if (!popup.open) popup.showModal();
        expiryTimer = window.setTimeout(updatePopup, remaining);
    }

    function setPopupTime(field, timestamp) {
        find("recent-earthquake-" + field + "-row").hidden = !Number.isFinite(timestamp);
        if (Number.isFinite(timestamp)) {
            updateTime(find("recent-earthquake-" + field), new Date(timestamp).toISOString());
        }
    }

    function epicenterName(message) {
        const name = message.earthquake?.hypocenter?.name;
        return typeof name === "string" ? name.trim() : "";
    }

    function observationFrom(message) {
        if (message?.code !== 551 || message.test || message.training || message.cancelled) return null;
        const maximum = observedScales.get(message.earthquake?.maxScale);
        const occurredAt = parseJstTime(message.earthquake?.time);
        const age = Date.now() - occurredAt;
        if (!maximum || !(age >= 0 && age < popupLifetimeMs)) return null;
        return {
            maximum, occurredAt, name: epicenterName(message),
            reportedAt: parseJstTime(message.issue?.time) || occurredAt,
        };
    }

    function acceptObservation(observation) {
        if (!observation) return;
        const previous = latestObservation;
        const matchesPrevious = previous && sameEarthquake(previous, observation);
        if (previous && (matchesPrevious
            ? observation.reportedAt <= previous.reportedAt
            : observation.occurredAt < previous.occurredAt)) return;
        observation.listed = Boolean(matchesPrevious && previous.listed);
        latestObservation = observation;
        updatePopup();
    }

    function acceptWarning(message) {
        if (message?.code !== 556 || message.test || message.training || typeof message.cancelled !== "boolean") return;
        const eventId = message.issue?.eventId;
        const serial = Number(message.issue?.serial);
        const reportedAt = parseJstTime(message.issue?.time);
        if (typeof eventId !== "string" || !eventId || !Number.isSafeInteger(serial) || serial < 1
                || !(Date.now() - reportedAt >= -5_000 && Date.now() - reportedAt < popupLifetimeMs)) return;

        const previous = latestWarning;
        const sameEvent = previous?.eventId === eventId;
        if (previous && (sameEvent
            ? serial <= previous.serial
            : reportedAt < previous.reportedAt || message.cancelled)) return;

        const origin = parseJstTime(message.earthquake?.originTime);
        const occurredAt = Number.isFinite(origin) ? origin : sameEvent ? previous.occurredAt : NaN;
        const startedAt = occurredAt || (sameEvent ? previous.startedAt : reportedAt);
        if (Date.now() - startedAt >= popupLifetimeMs) return;
        const areas = Array.isArray(message.areas)
            ? [...new Set(message.areas.map(area => area?.name).filter(name => typeof name === "string" && name))]
            : [];
        latestWarning = {
            eventId, serial, occurredAt, startedAt, reportedAt, areas, cancelled: message.cancelled,
            name: epicenterName(message) || (sameEvent ? previous.name : ""),
            listed: Boolean(sameEvent && previous.listed),
        };
        updatePopup();
    }

    async function recoverRecentReports(socket, code) {
        try {
            const reports = await json(historyUrl + "?codes=" + code + "&limit=" + (code === 556 ? 10 : 30));
            if (connection !== socket || !Array.isArray(reports)) return;
            if (code === 556) {
                // Recover the latest bulletin only so an earlier warning cannot flash before its cancellation.
                acceptWarning(reports.find(report => report?.code === 556 && !report.test && !report.training));
            } else {
                const newest = reports.map(observationFrom).filter(Boolean)
                    .sort((a, b) => b.occurredAt - a.occurredAt || b.reportedAt - a.reportedAt)[0];
                acceptObservation(newest);
            }
        } catch {
            // Live reports still arrive through the WebSocket if history is unavailable.
        }
    }

    function connect() {
        if (suspended || connection) return;
        window.clearTimeout(reconnectTimer);
        const socket = new WebSocket(endpoint);
        connection = socket;
        socket.addEventListener("open", () => {
            if (connection !== socket) return;
            retryMs = initialRetryMs;
            void recoverRecentReports(socket, 556);
            void recoverRecentReports(socket, 551);
        });
        socket.addEventListener("message", event => {
            if (connection !== socket || typeof event.data !== "string") return;
            let message;
            try {
                message = JSON.parse(event.data);
            } catch {
                return;
            }
            if (message?.code === 556) {
                acceptWarning(message);
                window.dispatchEvent(new CustomEvent("quake-monitor-news-warning", { detail: message }));
            } else {
                acceptObservation(observationFrom(message));
            }
        });
        socket.addEventListener("close", () => {
            if (connection !== socket) return;
            connection = undefined;
            reconnectTimer = window.setTimeout(connect, retryMs);
            retryMs = Math.min(retryMs * 2, 30_000);
        });
    }

    window.addEventListener("earthquake-catalog-checked", updatePopup);
    function resume() {
        if (suspended) return;
        updatePopup();
        connect();
    }

    function disconnect() {
        window.clearTimeout(reconnectTimer);
        const socket = connection;
        connection = undefined;
        socket?.close();
    }

    window.addEventListener("pageshow", resume);
    window.addEventListener("quake-monitor-resume", () => {
        suspended = false;
        resume();
    });
    window.addEventListener("quake-monitor-suspend", () => {
        suspended = true;
        disconnect();
    });
    window.addEventListener("online", resume);
    window.addEventListener("pagehide", disconnect);
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden) resume();
    });
    connect();
})();
