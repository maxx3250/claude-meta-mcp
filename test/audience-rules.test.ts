import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildEngagementRule,
  buildLookalikeSpec,
  buildWebsiteRule,
  targetingReferencesAudience,
} from "../src/lib/audience-rules.js";

test("all website visitors: same shape Meta stores for Ads Manager audiences", () => {
  assert.deepEqual(buildWebsiteRule({ pixel_id: "3153954814727081", retention_days: 180 }), {
    inclusions: {
      operator: "or",
      rules: [
        {
          event_sources: [{ type: "pixel", id: "3153954814727081" }],
          retention_seconds: 15552000,
          filter: { operator: "and", filters: [{ field: "url", operator: "i_contains", value: "" }] },
          template: "ALL_VISITORS",
        },
      ],
    },
  });
});

test("event audience with exclusion: visitors 30 days without buyers", () => {
  const rule = buildWebsiteRule({ pixel_id: "1", retention_days: 30, exclude: { event: "Purchase", retention_days: 180 } }) as any;
  assert.equal(rule.inclusions.rules[0].retention_seconds, 30 * 86400);
  assert.deepEqual(rule.exclusions.rules[0].filter.filters, [{ field: "event", operator: "eq", value: "Purchase" }]);
  assert.equal(rule.exclusions.rules[0].retention_seconds, 180 * 86400);
  assert.equal("template" in rule.exclusions.rules[0], false);
});

test("event + url filters are combined, retention is validated", () => {
  const rule = buildWebsiteRule({ pixel_id: "1", retention_days: 14, event: "ViewContent", url_contains: "/wild" }) as any;
  assert.deepEqual(rule.inclusions.rules[0].filter.filters, [
    { field: "event", operator: "eq", value: "ViewContent" },
    { field: "url", operator: "i_contains", value: "/wild" },
  ]);
  assert.throws(() => buildWebsiteRule({ pixel_id: "1", retention_days: 181 }), /between 1 and 180/);
  assert.throws(() => buildWebsiteRule({ pixel_id: "abc", retention_days: 30 }), /numeric pixel ID/);
});

test("engagement rules for page and instagram", () => {
  const page = buildEngagementRule({ source: "page", source_id: "108", retention_days: 365 }) as any;
  assert.deepEqual(page.inclusions.rules[0].event_sources, [{ type: "page", id: "108" }]);
  assert.equal(page.inclusions.rules[0].filter.filters[0].value, "page_engaged");
  const ig = buildEngagementRule({ source: "instagram", source_id: "1784", retention_days: 90, event: "ig_business_profile_visit" }) as any;
  assert.deepEqual(ig.inclusions.rules[0].event_sources, [{ type: "ig_business", id: "1784" }]);
  assert.equal(ig.inclusions.rules[0].filter.filters[0].value, "ig_business_profile_visit");
  assert.throws(() => buildEngagementRule({ source: "page", source_id: "108", retention_days: 366 }), /between 1 and 365/);
});

test("lookalike spec: one country, several countries, bands", () => {
  assert.deepEqual(buildLookalikeSpec({ countries: ["at"], ratio: 0.01 }), { type: "custom_ratio", ratio: 0.01, country: "AT" });
  assert.deepEqual(buildLookalikeSpec({ countries: ["AT", "DE"], ratio: 0.03, starting_ratio: 0.01 }), {
    type: "custom_ratio",
    ratio: 0.03,
    starting_ratio: 0.01,
    location_spec: { geo_locations: { countries: ["AT", "DE"] } },
  });
  assert.throws(() => buildLookalikeSpec({ countries: ["AT"], ratio: 0.5 }), /0\.01 \(1%\) and 0\.20/);
  assert.throws(() => buildLookalikeSpec({ countries: ["AT"], ratio: 0.02, starting_ratio: 0.02 }), /smaller than ratio/);
});

test("audience usage is found in includes, excludes and flexible specs", () => {
  assert.equal(targetingReferencesAudience({ custom_audiences: [{ id: "7" }] }, "7"), true);
  assert.equal(targetingReferencesAudience({ excluded_custom_audiences: [{ id: 7 }] }, "7"), true);
  assert.equal(targetingReferencesAudience({ flexible_spec: [{ custom_audiences: [{ id: "7" }] }] }, "7"), true);
  assert.equal(targetingReferencesAudience({ custom_audiences: [{ id: "8" }] }, "7"), false);
  assert.equal(targetingReferencesAudience(undefined, "7"), false);
});
