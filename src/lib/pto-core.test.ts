import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatPtoHours, ptoAvailable, vacationSpan } from "./pto-core.ts";

describe("vacation days", () => {
  it("counts weekdays at the shop day length and skips the weekend", () => {
    const span = vacationSpan("2026-10-26", "2026-11-01", 8);
    assert.equal(span.days, 5);
    assert.equal(span.hours, 40);
    assert.deepEqual(vacationSpan("2026-10-31", "2026-11-01", 8), { days: 0, hours: 0 });
    assert.equal(ptoAvailable(80, 16), 64);
    assert.equal(ptoAvailable(8, 16), 0);
    assert.equal(formatPtoHours(8.5), "8.5");
  });
});
