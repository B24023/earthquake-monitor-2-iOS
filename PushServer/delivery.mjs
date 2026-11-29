import { newerVersion, validVersion } from "./devices.mjs";
import { parseWarning, warningNotification } from "./warning.mjs";

const warningURL = "wss://api.p2pquake.net/v2/ws";
const eventLifetimeMs = 10 * 60_000;
const maxEvents = 64;
const firstRetryMs = 2_000;
const updateCheckMs = 60 * 60_000;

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
    for (const [reason, count] of failures) console.warn(`APNs ${reason}: ${count} request(s).`);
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
    const url = new URL("https://itunes.apple.com/lookup");
    url.searchParams.set("id", config.appStoreID);
    url.searchParams.set("country", "jp");
    const response = await fetchStore(url, { redirect: "error", signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`App Store lookup returned HTTP ${response.status}.`);
    const result = await response.json();
    if (!Array.isArray(result?.results)) throw new Error("App Store lookup returned an invalid result.");
    const app = result.results.find(item => String(item?.trackId) === config.appStoreID && item.bundleId === config.topic);
    return validVersion(app?.version) ? app.version : undefined;
}

export async function sendUpdates(config, apns, store, fetchStore) {
    const subscribed = [...store.values()].filter(device => device.updates && device.appVersion);
    if (!subscribed.length) return;
    const version = await lookupVersion(config, fetchStore);
    if (!version) return;
    const devices = subscribed.filter(device => newerVersion(version, device.appVersion)
        && newerVersion(version, device.offeredVersion));
    const payload = {
        aps: {
            alert: {
                title: "地震観測モニタのアップデート",
                body: `バージョン ${version} を App Store で入手できます。`,
            },
            sound: "default",
        },
        kind: "update",
        tag: version,
    };
    const expiration = Math.floor(Date.now() / 1_000) + 86_400;
    await deliver(devices, apns, store, device => {
        const current = store.get(device.token);
        if (!current?.updates || !current.appVersion || !newerVersion(version, current.appVersion)) return null;
        return { payload, expiration, collapseId: "app-update", priority: "5", offeredVersion: version };
    }, 4);
}

export function startUpdateChecks(config, apns, store) {
    let running = false;
    async function check() {
        if (running) return;
        running = true;
        try {
            await sendUpdates(config, apns, store);
        } catch (error) {
            console.warn("App Store update check failed:", error.message);
        } finally {
            running = false;
        }
    }
    if (!config.appStoreID) return undefined;
    void check();
    const timer = setInterval(check, updateCheckMs);
    return () => clearInterval(timer);
}
