import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { FCM } from "./fcm.mjs";
import { DeviceStore, OwnershipConflictError, StoreFullError, deviceTokenPattern, validPreferences } from "./devices.mjs";
import { observationDelivery, startTsunamiChecks, startUpdateChecks, startWarningStream, warningDelivery } from "./delivery.mjs";
import { Registration, RequestError } from "./registration.mjs";

const bodyLimit = 1_024;
const devicePath = "/v1/devices/";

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
    const database = resolve(env.DEVICE_STORE_PATH || "./data/fcm-devices.json");
    return {
        host: env.HOST || "127.0.0.1",
        port: positiveInteger("PORT", 8787, 65_535),
        database,
        deletionDatabase: resolve(dirname(database), "account-deletions.json"),
        maxDevices: positiveInteger("MAX_DEVICES", 10_000, 100_000),
        environment: "FCM",
        firebaseAppId: required("FIREBASE_APP_ID", /^1:\d+:ios:[a-f0-9]+$/),
        topic: required("APP_BUNDLE_ID", /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/),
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

export function createAPI(registration, warningStream) {
    const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000, maxHeaderSize: 16_384 },
        async (request, response) => {
            response.setHeader("Cache-Control", "no-store");
            try {
                if (request.method === "GET" && request.url === "/healthz") {
                    const warningConnected = warningStream.connected;
                    response.writeHead(warningConnected ? 200 : 503, { "Content-Type": "application/json" });
                    response.end(JSON.stringify({ warningConnected }));
                    return;
                }

                if (request.url === "/v1/account") {
                    if (request.method !== "DELETE") {
                        response.setHeader("Allow", "DELETE");
                        throw new RequestError(405);
                    }
                    await registration.verifyApp(request.headers);
                    await registration.deleteAccount(request.headers);
                    response.writeHead(204).end();
                    return;
                }
                const token = request.url?.startsWith(devicePath) && request.url.slice(devicePath.length);
                if (!token || !deviceTokenPattern.test(token)) throw new RequestError(404);
                if (request.method !== "PUT") {
                    response.setHeader("Allow", "PUT");
                    throw new RequestError(405);
                }
                await registration.verifyApp(request.headers);
                await registration.register(request.headers, token, await preferences(request));
                response.writeHead(204).end();
            } catch (error) {
                let status = 500;
                if (error instanceof RequestError) status = error.status;
                else if (error instanceof StoreFullError) status = 503;
                else if (error instanceof OwnershipConflictError) status = 409;
                else console.error("Request failed:", error.code || error.name);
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
    const apns = new FCM(config);
    const store = await DeviceStore.open(config.database, config.maxDevices);
    const registration = await Registration.open(store, apns, config.firebaseAppId, config.deletionDatabase, config.maxDevices);
    const deliverWarning = warningDelivery(apns, store);
    const deliverObservation = observationDelivery(apns, store);
    const stream = startWarningStream(frame => {
        deliverWarning(frame);
        deliverObservation(frame);
    });
    const stopUpdates = startUpdateChecks(config, apns, store);
    const stopTsunami = startTsunamiChecks(apns, store);
    const server = createAPI(registration, stream);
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
