import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";

export const deviceTokenPattern = /^[A-Za-z0-9_-]{22}$/;
const versionPattern = /^\d{1,9}(?:\.\d{1,9}){0,2}$/;
const regionCodes = new Set(JSON.parse(readFileSync(new URL("../Resources/Web/assets/tsunami-regions.json", import.meta.url), "utf8"))
    .map(region => region.code));

export function forecastAreas(device) {
    return device.tsunamiRegion ? [device.tsunamiRegion, ...(device.tsunamiSubregions ?? [])] : [];
}

export function validPreferences(value) {
    if (!value || typeof value.warnings !== "boolean" || typeof value.updates !== "boolean"
            || (value.appVersion !== undefined && !validVersion(value.appVersion))) return false;
    const additional = value.tsunamiSubregions;
    if (additional !== undefined && (!Array.isArray(additional) || additional.length > 2)) return false;
    if (value.tsunamiRegion === undefined) return !additional?.length;
    if (!regionCodes.has(value.tsunamiRegion)) return false;
    const areas = forecastAreas(value);
    return value.warnings && areas.length === new Set(areas).size && areas.every(code => regionCodes.has(code));
}

export function validVersion(value) {
    return typeof value === "string" && value.trim() === value && versionPattern.test(value);
}

export function newerVersion(candidate, current) {
    if (!current) return true;
    const left = candidate.split(".").map(Number);
    const right = current.split(".").map(Number);
    for (let index = 0; index < 3; index++) {
        const difference = (left[index] ?? 0) - (right[index] ?? 0);
        if (difference) return difference > 0;
    }
    return false;
}

export class StoreFullError extends Error {}
export class OwnershipConflictError extends Error {}

export class DeviceStore {
    #file;
    #maxDevices;
    #rows;
    #pending = Promise.resolve();

    constructor(file, maxDevices, rows) {
        this.#file = file;
        this.#maxDevices = maxDevices;
        this.#rows = rows;
    }

    static async open(file, maxDevices) {
        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
        let rows = [];
        try {
            rows = JSON.parse(await readFile(file, "utf8"));
        } catch (error) {
            if (error.code !== "ENOENT") throw error;
        }
        if (!Array.isArray(rows) || rows.some(row => !validPreferences(row)
                || typeof row.token !== "string" || !deviceTokenPattern.test(row.token)
                || (row.ownerUid !== undefined && (typeof row.ownerUid !== "string" || !row.ownerUid))
                || !Number.isSafeInteger(row.registeredAt)
                || (row.offeredVersion !== undefined && !validVersion(row.offeredVersion)))) {
            throw new Error("Device data is invalid.");
        }
        const devices = rows.map(row => ({ ...row, token: row.token }));
        return new DeviceStore(file, maxDevices, new Map(devices.map(row => [row.token, row])));
    }

    get(token) { return this.#rows.get(token); }

    values() { return this.#rows.values(); }

    setPreferences(token, preferences, ownerUid) {
        const { warnings, updates, appVersion, tsunamiRegion, tsunamiSubregions } = preferences;
        const regions = forecastAreas(preferences);
        return this.#change(rows => {
            const previous = rows.get(token);
            if (previous?.ownerUid && previous.ownerUid !== ownerUid) throw new OwnershipConflictError();
            if (!warnings && !updates && !ownerUid) return rows.delete(token);
            if (!previous && rows.size >= this.#maxDevices) throw new StoreFullError();
            // Refresh the registration time periodically so a delayed APNs response cannot remove a new registration.
            if (previous && previous.ownerUid === ownerUid && previous.warnings === warnings && previous.updates === updates
                    && previous.appVersion === appVersion && forecastAreas(previous).join() === regions.join()
                    && Date.now() - previous.registeredAt < 60_000) return false;
            const retainedKeys = previous?.tsunamiKey?.split("|").filter(key => regions.includes(key.split(":")[0]));
            rows.set(token, { token, ownerUid, warnings, updates, appVersion, tsunamiRegion, tsunamiSubregions,
                registeredAt: Date.now(), offeredVersion: previous?.offeredVersion,
                tsunamiKey: retainedKeys?.join("|") || undefined });
            return true;
        });
    }

    deleteAccountDevices(uid) {
        return this.#change(rows => {
            let changed = false;
            for (const [token, device] of rows) {
                if (device.ownerUid === uid) {
                    rows.delete(token);
                    changed = true;
                }
            }
            return changed;
        });
    }

    applyReceipts(receipts) {
        if (!receipts.length) return Promise.resolve();
        return this.#change(rows => {
            let changed = false;
            for (const { device, expiredAt, offeredVersion, tsunamiKey } of receipts) {
                const current = rows.get(device.token);
                if (!current || current.ownerUid !== device.ownerUid) continue;
                if (expiredAt !== undefined && current.registeredAt <= expiredAt) {
                    rows.delete(device.token);
                    changed = true;
                } else if (offeredVersion && current.updates && newerVersion(offeredVersion, current.offeredVersion)) {
                    rows.set(current.token, { ...current, offeredVersion });
                    changed = true;
                } else if (tsunamiKey !== undefined && current.warnings && forecastAreas(current).join() === forecastAreas(device).join()
                        && current.tsunamiKey === device.tsunamiKey && current.tsunamiKey !== tsunamiKey) {
                    rows.set(current.token, { ...current, tsunamiKey: tsunamiKey ?? undefined });
                    changed = true;
                }
            }
            return changed;
        });
    }

    #change(edit) {
        const next = this.#pending.then(async () => {
            const rows = new Map(this.#rows);
            if (!edit(rows)) return;
            const temporary = `${this.#file}.tmp`;
            await writeFile(temporary, JSON.stringify([...rows.values()]), { mode: 0o600, flush: true });
            await rename(temporary, this.#file);
            this.#rows = rows;
        });
        this.#pending = next.catch(() => {});
        return next;
    }
}
