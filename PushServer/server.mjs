import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { APNs } from "./apns.mjs";
import { DeviceStore, StoreFullError, deviceTokenPattern, validPreferences } from "./devices.mjs";
import { startTsunamiChecks, startUpdateChecks, startWarningStream, warningDelivery } from "./delivery.mjs";

const bodyLimit = 1_024;
const devicePath = "/v1/devices/";

class RequestError extends Error {
    constructor(status) {
        super(`HTTP ${status}`);
        this.status = status;
    }
}

function readConfig(env) {
    function required(name, pattern) {
        const value = env[name];
        if (!value || (pattern && !pattern.test(value))) throw new Error(`Set a valid ${name}.`);
        return value;
    }

    function positiveInteger(name, fallback, maximum) {
        const value = Number(env[name] ?? fallback);
        if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new Error(`Set a valid ${name}.`);
        return value;
    }

    const appStoreID = env.APP_STORE_ID || undefined;
    if (appStoreID && !/^\d{1,20}$/.test(appStoreID)) throw new Error("Set a valid APP_STORE_ID.");
    return {
        host: env.HOST || "127.0.0.1",
        port: positiveInteger("PORT", 8787, 65_535),
        database: resolve(env.DEVICE_STORE_PATH || "./data/devices.json"),
        maxDevices: positiveInteger("MAX_DEVICES", 10_000, 100_000),
        environment: required("APNS_ENVIRONMENT", /^(development|production)$/),
        keyId: required("APNS_KEY_ID", /^[A-Z0-9]{10}$/),
        teamId: required("APNS_TEAM_ID", /^[A-Z0-9]{10}$/),
        topic: required("APNS_TOPIC", /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/),
        keyPath: resolve(required("APNS_KEY_PATH")),
        appStoreID,
    };
}

async function preferences(request) {
    const type = request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase();
    if (type !== "application/json") throw new RequestError(415);
    if (Number(request.headers["content-length"]) > bodyLimit) throw new RequestError(413);
    const chunks = [];
    let size = 0;
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > bodyLimit) throw new RequestError(413);
        chunks.push(chunk);
    }
    let value;
    try {
        value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
        throw new RequestError(400);
    }
    if (!validPreferences(value)) throw new RequestError(400);
    return value;
}

export function createAPI(store, warningStream) {
    const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000, maxHeaderSize: 8_192 },
        async (request, response) => {
            response.setHeader("Cache-Control", "no-store");
            try {
                if (request.method === "GET" && request.url === "/healthz") {
                    const warningConnected = warningStream.connected;
                    response.writeHead(warningConnected ? 200 : 503, { "Content-Type": "application/json" });
                    response.end(JSON.stringify({ warningConnected }));
                    return;
                }

                const token = request.url?.startsWith(devicePath) && request.url.slice(devicePath.length);
                if (!token || !deviceTokenPattern.test(token)) throw new RequestError(404);
                if (request.method !== "PUT") {
                    response.setHeader("Allow", "PUT");
                    throw new RequestError(405);
                }
                await store.setPreferences(token.toLowerCase(), await preferences(request));
                response.writeHead(204).end();
            } catch (error) {
                let status = 500;
                if (error instanceof RequestError) status = error.status;
                else if (error instanceof StoreFullError) status = 503;
                else console.error("Could not save device preferences:", error.message);
                if (!request.complete) {
                    response.setHeader("Connection", "close");
                    request.resume();
                }
                response.writeHead(status).end();
            }
        });
    return server;
}

async function main() {
    const config = readConfig(process.env);
    const apns = new APNs(config);
    const store = await DeviceStore.open(config.database, config.maxDevices);
    const stream = startWarningStream(warningDelivery(apns, store));
    const stopUpdates = startUpdateChecks(config, apns, store);
    const stopTsunami = startTsunamiChecks(apns, store);
    const server = createAPI(store, stream);
    let stopping = false;

    function stop() {
        if (stopping) return;
        stopping = true;
        stream.close();
        stopUpdates?.();
        stopTsunami();
        server.close();
        apns.close();
    }

    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    server.once("error", error => {
        console.error("Push server could not listen:", error.message);
        process.exitCode = 1;
        stop();
    });
    server.listen(config.port, config.host, () => {
        console.info(`Push server listening on ${config.host}:${config.port} (${config.environment}).`);
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
