import { forecastAreas, newerVersion, validVersion } from "./devices.mjs";
import { observationNotification, parseObservation, parseWarning, warningNotification } from "./warning.mjs";
import TsunamiBulletins from "../Resources/Web/assets/tsunami-bulletins.js";

const warningURL = "wss://api.p2pquake.net/v2/ws";
const eventLifetimeMs = 10 * 60_000;
const maxEvents = 64;
const firstRetryMs = 2_000;
const updateCheckMs = 10 * 60_000;
const updateReleaseHoldMs = 60 * 60_000;

async function deliver(devices, apns, store, makeNotification, concurrency) {
    const receipts = [];
    const failures = new Map();
    const iterator = devices[Symbol.iterator]();
    async function sendNext() {
        for (const device of iterator) {
            const notification = makeNotification(device);
            if (!notification || Date.now() / 1_000 >= notification.expiration) continue;
            try {
                const result = await apns.send(device.token, notification);
                if (result.status === 200) {
                    notification.accepted?.();
                    if (notification.offeredVersion) receipts.push({ device, offeredVersion: notification.offeredVersion });
                    if (notification.tsunamiKey) receipts.push({ device, tsunamiKey: notification.tsunamiKey });
                } else if (result.status === 410 || (result.status === 400
                        && ["BadDeviceToken", "DeviceTokenNotForTopic"].includes(result.reason))) {
                    const expiredAt = Number.isSafeInteger(result.timestamp) ? result.timestamp : device.registeredAt;
                    receipts.push({ device, expiredAt });
                } else {
                    const reason = `${result.status} ${result.reason ?? ""}`.trim();
                    failures.set(reason, (failures.get(reason) ?? 0) + 1);
                }
            } catch {
                failures.set("connection error", (failures.get("connection error") ?? 0) + 1);
            }
        }
    }
    await Promise.all(Array.from({ length: Math.min(devices.length, concurrency) }, sendNext));
    for (const [reason, count] of failures) console.warn(`FCM ${reason}: ${count} request(s).`);
    await store.applyReceipts(receipts);
}

export function warningDelivery(apns, store) {
    const handled = new Map();
    let pending = Promise.resolve();

    return frame => {
        if (!parseWarning(frame)) return pending;
        pending = pending.then(async () => {
            const report = parseWarning(frame);
            if (!report) return;
            for (const [eventId, event] of handled) {
                if (event.expiresAt <= Date.now()) handled.delete(eventId);
            }
            let event = handled.get(report.eventId);
            if (event && report.serial <= event.serial) return;
            if (!event) {
                if (report.cancelled) return;
                if (handled.size >= maxEvents) handled.delete(handled.keys().next().value);
                event = { tokens: new Set() };
                handled.set(report.eventId, event);
            }
            event.serial = report.serial;
            event.expiresAt = report.issued.milliseconds + eventLifetimeMs;

            const devices = [...store.values()].filter(device => device.warnings);
            const first = warningNotification(report, true);
            const followup = warningNotification(report, false);
            await deliver(devices, apns, store, device => {
                if (!store.get(device.token)?.warnings) return null;
                const firstAlert = !event.tokens.has(device.token);
                if (report.cancelled && firstAlert) return null;
                return {
                    ...(firstAlert ? first : followup),
                    accepted: () => event.tokens.add(device.token),
                };
            }, 16);
        }).catch(error => console.error("Warning dispatch failed:", error.message));
        return pending;
    };
}

export function observationDelivery(apns, store) {
    const handled = new Map();
    let pending = Promise.resolve();

    return frame => {
        const report = parseObservation(frame);
        if (!report) return pending;
        pending = pending.then(async () => {
            const expiresAt = report.occurred.milliseconds + eventLifetimeMs;
            if (expiresAt <= Date.now()) return;
            for (const [id, event] of handled) {
                if (event.expiresAt <= Date.now()) handled.delete(id);
            }

            // The feed assigns a new ID to each bulletin, not each earthquake.
            const minute = Math.floor(report.occurred.milliseconds / 60_000);
            let event = [...handled.values()].find(candidate => candidate.minute === minute
                && (!candidate.name || !report.name || candidate.name === report.name));
            if (!event) {
                if (handled.size >= maxEvents) handled.delete(handled.keys().next().value);
                event = { id: report.id, minute, name: report.name, expiresAt, scale: 0, sentScales: new Map() };
                handled.set(event.id, event);
            }
            if (report.scale < event.scale || report.issued.milliseconds < (event.issuedAt ?? 0)) return;
            event.scale = report.scale;
            event.issuedAt = report.issued.milliseconds;
            if (report.name) event.name = report.name;

            const devices = [...store.values()].filter(device => device.warnings);
            await deliver(devices, apns, store, device => {
                const sentScale = event.sentScales.get(device.token) ?? 0;
                if (sentScale >= report.scale || !store.get(device.token)?.warnings) return null;
                return {
                    ...observationNotification({ ...report, name: event.name }, event.id, sentScale === 0),
                    accepted: () => event.sentScales.set(device.token, report.scale),
                };
            }, 16);
        }).catch(error => console.error("Observation dispatch failed:", error.message));
        return pending;
    };
}

export function startWarningStream(receive, makeSocket = url => new WebSocket(url)) {
    let connected = false;
    let stopped = false;
    let socket;
    let retry;
    let connectionTimeout;
    let retryMs = firstRetryMs;

    function reconnect() {
        if (stopped) return;
        retry = setTimeout(connect, retryMs);
        retryMs = Math.min(retryMs * 2, 30_000);
    }

    function connect() {
        let connection;
        try {
            connection = makeSocket(warningURL);
        } catch {
            reconnect();
            return;
        }
        socket = connection;
        connectionTimeout = setTimeout(() => connection.close(), 10_000);
        connection.addEventListener("open", () => {
            if (stopped || socket !== connection) return;
            clearTimeout(connectionTimeout);
            connected = true;
            retryMs = firstRetryMs;
            console.info("P2P earthquake warning stream connected.");
        });
        connection.addEventListener("message", event => {
            if (!stopped && socket === connection) receive(event.data);
        });
        connection.addEventListener("error", () => connection.close());
        connection.addEventListener("close", () => {
            if (socket !== connection) return;
            clearTimeout(connectionTimeout);
            socket = undefined;
            if (connected) console.warn("P2P earthquake warning stream disconnected.");
            connected = false;
            reconnect();
        });
    }

    connect();
    return {
        get connected() { return connected; },
        close() {
            stopped = true;
            clearTimeout(retry);
            clearTimeout(connectionTimeout);
            socket?.close();
        },
    };
}

export async function lookupVersion(config, fetchStore = fetch) {
    if (!config.appStoreID) {
        const url = "https://api.github.com/repos/B24023/earthquake-monitor-2-iOS/releases/latest";
        const response = await fetchStore(url, { redirect: "error", signal: AbortSignal.timeout(10_000) });
        if (!response.ok) throw new Error(`GitHub release lookup returned HTTP ${response.status}.`);
        const release = await response.json();
        const version = release?.tag_name?.startsWith("v") ? release.tag_name.slice(1) : "";
        return !release.draft && !release.prerelease && validVersion(version)
            && release.assets?.some(asset => asset.name === `EarthquakeMonitor-${version}-unsigned.ipa`) ? version : undefined;
    }
    const url = new URL("https://itunes.apple.com/lookup");
    url.searchParams.set("id", config.appStoreID);
    url.searchParams.set("country", "jp");
    url.searchParams.set("entity", "software");
    // App Store lookup responses can be cached for a day after a new release.
    url.searchParams.set("_", String(Date.now()));
    const response = await fetchStore(url, {
        redirect: "error",
        cache: "no-store",
        headers: { "Cache-Control": "no-cache", "Pragma": "no-cache" },
        signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`App Store lookup returned HTTP ${response.status}.`);
    const result = await response.json();
    if (!Array.isArray(result?.results)) throw new Error("App Store lookup returned an invalid result.");
    const app = result.results.find(item => String(item?.trackId) === config.appStoreID && item.bundleId === config.topic);
    const releaseDate = Date.parse(app?.currentVersionReleaseDate);
    if (Number.isFinite(releaseDate) && releaseDate > Date.now()) return undefined;
    return validVersion(app?.version) ? app.version : undefined;
}

export async function sendUpdates(config, apns, store, confirmation, fetchStore = fetch, now = () => performance.now()) {
    const subscribed = [...store.values()].filter(device => device.updates && device.appVersion);
    if (!subscribed.length) {
        confirmation.version = undefined;
        return;
    }
    let version;
    try {
        version = await lookupVersion(config, fetchStore);
    } catch (error) {
        confirmation.version = undefined;
        throw error;
    }
    if (!version) {
        confirmation.version = undefined;
        return;
    }
    const devices = subscribed.filter(device => newerVersion(version, device.appVersion)
        && newerVersion(version, device.offeredVersion));
    if (config.appStoreID) {
        const checkedAt = now();
        // The lookup API can announce a version before devices can download it.
        // Wait for repeated observations of the same version over an hour.
        if (confirmation.version !== version) {
            confirmation.version = version;
            confirmation.firstSeenAt = checkedAt;
        }
        const remaining = updateReleaseHoldMs - (checkedAt - confirmation.firstSeenAt);
        if (remaining > 0) {
            console.info(`App update check: detected ${version}, ${devices.length} eligible registration(s), waiting ${Math.ceil(remaining / 60_000)} minute(s) for App Store release propagation.`);
            return;
        }
    }
    console.info(`App update check: published ${version}, ${devices.length} eligible registration(s).`);
    const payload = {
        aps: {
            alert: {
                title: "地震観測モニタのアップデート",
                body: `バージョン ${version} を ${config.appStoreID ? "App Store" : "GitHub Releases"} で入手できます。`,
            },
            sound: "default",
        },
        kind: "update",
        tag: version,
    };
    const expiration = Math.floor(Date.now() / 1_000) + 86_400;
    await deliver(devices, apns, store, device => {
        const current = store.get(device.token);
        if (!current?.updates || !current.appVersion || !newerVersion(version, current.appVersion)
                || !newerVersion(version, current.offeredVersion)) return null;
        return { payload, expiration, collapseId: "app-update", priority: "10", offeredVersion: version };
    }, 4);
}

export function startUpdateChecks(config, apns, store) {
    let running = false;
    const confirmation = {};
    async function check() {
        if (running) return;
        running = true;
        try {
            await sendUpdates(config, apns, store, confirmation);
        } catch (error) {
            console.warn("App update check failed:", error.message);
        } finally {
            running = false;
        }
    }
    void check();
    const timer = setInterval(check, updateCheckMs);
    return () => clearInterval(timer);
}

export async function sendTsunamiAlerts(snapshot, apns, store) {
    const devices = [...store.values()].filter(device => device.warnings && device.tsunamiRegion);
    const cleared = [];
    await deliver(devices, apns, store, device => {
        const current = store.get(device.token);
        if (!current?.warnings || current.ownerUid !== device.ownerUid
                || forecastAreas(current).join() !== forecastAreas(device).join()) return null;
        const alerts = TsunamiBulletins.forRegions(snapshot, forecastAreas(current));
        const keys = alerts.map(item => item.key).sort();
        const tsunamiKey = keys.join("|") || null;
        const previous = new Set(current.tsunamiKey?.split("|"));
        if (keys.every(key => previous.has(key))) {
            if (previous.size > keys.length) cleared.push({ device: current, tsunamiKey });
            return null;
        }
        const alert = alerts[0];
        const body = alerts.length === 1 ? alert.name
            : alerts.map(item => item.name + "（" + TsunamiBulletins.labels.get(item.level) + "）").join("、");
        const action = alert.level === "advisory" ? "海から離れて！" : "すぐに避難！";
        return {
            payload: {
                aps: { alert: { title: `${TsunamiBulletins.labels.get(alert.level)} · ${action}`, body },
                    sound: "default", category: "earthquake-warning" },
                kind: "tsunami",
            },
            expiration: Math.floor(Date.now() / 1_000) + 60,
            collapseId: "registered-tsunami", priority: "10", tsunamiKey,
        };
    }, 16);
    await store.applyReceipts(cleared);
}

export function startTsunamiChecks(apns, store) {
    let snapshot;
    let running = false;
    let stopped = false;
    async function check() {
        if (running || stopped || ![...store.values()].some(device => device.warnings && device.tsunamiRegion)) return;
        running = true;
        try {
            snapshot = await TsunamiBulletins.refresh(snapshot, async file => {
                const response = await fetch(`https://www.jma.go.jp/bosai/tsunami/data/${file}`, {
                    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000),
                });
                if (!response.ok) throw new Error(`JMA returned HTTP ${response.status}.`);
                return response.json();
            });
            if (!stopped) await sendTsunamiAlerts(snapshot, apns, store);
        } catch (error) {
            console.warn("Tsunami check failed:", error.message);
        } finally {
            running = false;
        }
    }
    void check();
    const timer = setInterval(check, 25_000);
    return () => { stopped = true; clearInterval(timer); };
}
