const jstOffsetMs = 9 * 60 * 60 * 1_000;
const notificationLifetimeMs = 10 * 60 * 1_000;
const issueTimePattern = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{3}))?$/;
const strongObservedScales = new Map([[45, "5弱"], [50, "5強"], [55, "6弱"], [60, "6強"], [70, "7"]]);

function issueTime(value) {
    const match = typeof value === "string" && issueTimePattern.exec(value);
    if (!match) return null;

    const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
    const millis = Number(match[7] ?? 0);
    // Interpret the provider's wall-clock timestamp as JST and reject rollover dates.
    const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millis));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
        || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || date.getUTCSeconds() !== second) {
        return null;
    }

    const asDisplayed = `${month}/${day} ${match[4]}:${match[5]}:${match[6]} JST`;
    return { milliseconds: date.getTime() - jstOffsetMs, asDisplayed };
}

function isFlagged(value) {
    return value === true || (typeof value === "string" && value.toLowerCase() === "true");
}

function numericText(value) {
    return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

function decodeFrame(frame) {
    if (typeof frame !== "string" || frame.length > 131_072) return null;
    try {
        return JSON.parse(frame);
    } catch {
        return null;
    }
}

export function parseWarning(frame, now = Date.now()) {
    const message = decodeFrame(frame);
    if (![556, "556"].includes(message?.code) || isFlagged(message.training) || isFlagged(message.test)
        || typeof message.cancelled !== "boolean") return null;

    const eventId = numericText(message.issue?.eventId);
    const serialText = numericText(message.issue?.serial);
    const serial = Number(serialText);
    const issued = issueTime(message.issue?.time);
    if (!/^\d{14}$/.test(eventId) || !/^\+?\d+$/.test(serialText) || serial < 1 || serial > 2_147_483_647
        || !issued || issued.milliseconds < now - 30_000 || issued.milliseconds > now + 5_000) return null;

    const areas = new Set();
    if (Array.isArray(message.areas)) {
        for (const target of message.areas) {
            if (typeof target?.name === "string" && target.name.trim()) areas.add(target.name.trim());
        }
    }
    return { eventId, serial, issued, areas: [...areas], cancelled: message.cancelled };
}

export function parseObservation(frame, now = Date.now()) {
    const message = decodeFrame(frame);
    if (![551, "551"].includes(message?.code) || isFlagged(message.training) || isFlagged(message.test)
        || isFlagged(message.cancelled) || !["ScalePrompt", "ScaleAndDestination", "DetailScale"].includes(message.issue?.type)) return null;

    const id = message.id;
    const scale = message.earthquake?.maxScale;
    const intensity = strongObservedScales.get(scale);
    const occurred = issueTime(message.earthquake?.time);
    const issued = issueTime(message.issue?.time);
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,48}$/.test(id) || !intensity || !occurred || !issued
        || occurred.milliseconds < now - notificationLifetimeMs || occurred.milliseconds > now + 5_000
        || issued.milliseconds < occurred.milliseconds - 5_000 || issued.milliseconds > now + 5_000
        || issued.milliseconds < now - 120_000) return null;

    const epicenter = message.earthquake?.hypocenter?.name;
    const name = typeof epicenter === "string" ? [...epicenter.trim()].slice(0, 100).join("") : "";
    return { id, scale, intensity, occurred, issued, name };
}

export function observationNotification(report, eventId, firstAlert) {
    const { intensity, name, occurred } = report;
    const body = `${name ? `震源 ${name}\n` : ""}発生 ${occurred.asDisplayed}\nP2P地震情報による観測情報`;
    const identifier = `observation-${eventId}`;
    const payload = {
        aps: {
            alert: { title: `地震情報（最大震度${intensity}）`, body },
            category: "earthquake-warning",
            "thread-id": identifier,
        },
        kind: "observation",
    };
    if (firstAlert) payload.aps.sound = "default";
    return {
        payload,
        collapseId: identifier,
        expiration: Math.floor((occurred.milliseconds + notificationLifetimeMs) / 1_000),
        priority: "10",
    };
}

export function warningNotification(report, firstAlert) {
    const { eventId, serial, issued, areas, cancelled } = report;
    const title = cancelled ? "緊急地震速報（警報）の取消" : "緊急地震速報（警報）";
    const defaultSummary = cancelled ? "P2P地震情報から取消報を受信しました。" : "P2P地震情報から警報を受信しました。";
    const bodySuffix = `\n警報発表 ${issued.asDisplayed}\nP2P地震情報による補助通知`;
    const payload = {
        aps: {
            alert: { title, body: defaultSummary + bodySuffix },
            category: "earthquake-warning",
            "thread-id": `earthquake-${eventId}`,
        },
        kind: "warning",
        eventId,
        serial,
        cancelled,
    };
    if (firstAlert && !cancelled) payload.aps.sound = "default";

    if (!cancelled && areas.length) {
        const names = areas.join("・");
        payload.aps.alert.body = `対象地域 ${names}${bodySuffix}`;
        if (Buffer.byteLength(JSON.stringify(payload)) > 4_096) {
            payload.aps.alert.body = `対象地域 ${[...names].slice(0, 500).join("")}…${bodySuffix}`;
            if (Buffer.byteLength(JSON.stringify(payload)) > 4_096) {
                payload.aps.alert.body = defaultSummary + bodySuffix;
            }
        }
    }
    return {
        payload,
        collapseId: `earthquake-${eventId}`,
        expiration: Math.floor((issued.milliseconds + notificationLifetimeMs) / 1_000),
        priority: "10",
    };
}
