import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../Resources/Web/assets/monitor.js", import.meta.url), "utf8");
const hour = 3600000;
const clock = (issued, headline) => runInNewContext(
    source.slice(source.indexOf("function hokkaidoCallEnd"), source.indexOf("function renderAdvisories"))
        + "\nhokkaidoCallEnd({ reportedAt: issued }, headline)",
    { dayMs: 24 * hour, issued: issued + "+09:00", headline }
);

test("Hokkaido uses the earthquake time and the next full hour in Japan", () => {
    for (const [issued, headline, end] of [
        ["2026-12-19T00:15", "昨日（１８日）２１時５４分に北海道東方沖を震源とする", "2026-12-25T22:00"],
        ["2026-04-20T19:30", "本日（２０日）１６時５３分", "2026-04-27T17:00"],
        ["2025-12-09T02:00", "８日２３時１５分", "2025-12-16T00:00"],
        ["2027-01-01T01:12", "昨日（１２月３１日）２３時００分", "2027-01-07T23:00"],
        ["2026-12-19T00:15", "", "2026-12-26T01:00"],
    ]) assert.equal(clock(issued, headline), Date.parse(end + "+09:00"));
});

