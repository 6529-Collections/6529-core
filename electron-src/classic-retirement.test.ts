import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CLASSIC_RETIREMENT_REMIND_AFTER_MS,
  DESKTOP_DOWNLOAD_PAGE,
  msUntilClassicRetirementReminder,
  readDismissedAt,
  shouldShowClassicRetirementNotice,
} from "../shared/classic-retirement";

const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);

describe("Classic retirement notice timing", () => {
  it("shows until it is dismissed", () => {
    assert.equal(shouldShowClassicRetirementNotice(undefined, NOW), true);
    assert.equal(shouldShowClassicRetirementNotice(null, NOW), true);
    assert.equal(msUntilClassicRetirementReminder(undefined, NOW), 0);
  });

  it("stays hidden for three days after Remind me later, then returns", () => {
    const dismissed = NOW - CLASSIC_RETIREMENT_REMIND_AFTER_MS + 1000;
    assert.equal(CLASSIC_RETIREMENT_REMIND_AFTER_MS, 3 * 24 * 60 * 60 * 1000);
    assert.equal(shouldShowClassicRetirementNotice(dismissed, NOW), false);
    assert.equal(msUntilClassicRetirementReminder(dismissed, NOW), 1000);
    assert.equal(shouldShowClassicRetirementNotice(dismissed, NOW + 1000), true);
  });

  it("ignores unusable or future dismissal times", () => {
    for (const value of ["1", Number.NaN, -1, 0, Infinity, {}]) {
      assert.equal(readDismissedAt(value), null);
      assert.equal(shouldShowClassicRetirementNotice(value, NOW), true);
    }
    assert.equal(shouldShowClassicRetirementNotice(NOW + 60_000, NOW), true);
  });

  it("points to the website's 6529 Desktop download page", () => {
    assert.equal(DESKTOP_DOWNLOAD_PAGE, "https://6529.io/desktop");
  });
});
