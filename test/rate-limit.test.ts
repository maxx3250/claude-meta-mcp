import { test } from "node:test";
import assert from "node:assert/strict";
import { MetaApiError, maxAttempts, parseUsageHeader } from "../src/meta-client.js";

const HEADER = JSON.stringify({
  "379595453228684": [
    { type: "ads_management", call_count: 100, total_cputime: 3, total_time: 12, estimated_time_to_regain_access: 4, ads_api_access_tier: "development_access" },
  ],
});

test("usage header: wait time, tier and load are extracted", () => {
  assert.deepEqual(parseUsageHeader(HEADER), { regainMinutes: 4, usedPct: 100, tier: "development_access" });
  assert.equal(parseUsageHeader(undefined), undefined);
  assert.equal(parseUsageHeader("not json"), undefined);
});

test("rate-limit errors tell the model how long to wait and that nothing is broken", () => {
  const err = new MetaApiError(400, { message: "User request limit reached", code: 17, error_subcode: 2446079 }, parseUsageHeader(HEADER));
  assert.match(err.message, /4 min/);
  assert.match(err.message, /development access tier/);
  assert.match(err.message, /nothing is broken/);
  const other = new MetaApiError(400, { message: "Invalid parameter", code: 100 }, parseUsageHeader(HEADER));
  assert.equal(/rate limit/.test(other.message), false);
});

test("retry policy: per-object limit retries, a long account block does not", () => {
  assert.equal(maxAttempts(new MetaApiError(400, { message: "x", code: 613 })), 3);
  assert.equal(maxAttempts(new MetaApiError(400, { message: "x", code: 17 })), 2);
  assert.equal(maxAttempts(new MetaApiError(400, { message: "x", code: 17 }, { regainMinutes: 4 })), 1);
});
