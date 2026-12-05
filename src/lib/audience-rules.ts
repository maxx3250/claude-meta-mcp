/**
 * Pure builders for Custom Audience payloads.
 *
 * The rule shapes mirror what Meta itself stores for audiences created in Ads
 * Manager (read back from a live account), so an audience created here looks
 * the same in the UI:
 *
 *   website     event_sources[{type:"pixel"}]        + event / url filter
 *   engagement  event_sources[{type:"page"|"ig_business"}] + event filter
 *   lookalike   lookalike_spec {type:"custom_ratio", ratio, country | location_spec}
 */

const DAY = 86_400;

export const WEBSITE_MAX_RETENTION_DAYS = 180;
export const ENGAGEMENT_MAX_RETENTION_DAYS = 365;

export interface WebsiteRulePart {
  /** Pixel standard or custom event name as the pixel reports it, e.g. "Purchase", "AddToCart". Omit = any visit. */
  event?: string;
  /** Only visits whose URL contains this text (case-insensitive). */
  url_contains?: string;
  retention_days?: number;
}

function assertRetention(days: number, max: number, what: string): void {
  if (!Number.isInteger(days) || days < 1 || days > max) {
    throw new Error(`${what}: retention_days must be a whole number between 1 and ${max}, got ${days}`);
  }
}

function websiteRule(pixelId: string, part: WebsiteRulePart, retentionDays: number): Record<string, unknown> {
  assertRetention(retentionDays, WEBSITE_MAX_RETENTION_DAYS, "Website audience");
  const filters: Record<string, string>[] = [];
  if (part.event) filters.push({ field: "event", operator: "eq", value: part.event });
  if (part.url_contains) filters.push({ field: "url", operator: "i_contains", value: part.url_contains });
  const allVisitors = filters.length === 0;
  if (allVisitors) filters.push({ field: "url", operator: "i_contains", value: "" });
  return {
    event_sources: [{ type: "pixel", id: pixelId }],
    retention_seconds: retentionDays * DAY,
    filter: { operator: "and", filters },
    ...(allVisitors ? { template: "ALL_VISITORS" } : {}),
  };
}

export function buildWebsiteRule(input: {
  pixel_id: string;
  retention_days: number;
  event?: string;
  url_contains?: string;
  exclude?: WebsiteRulePart;
}): Record<string, unknown> {
  if (!/^\d+$/.test(input.pixel_id)) throw new Error("pixel_id must be the numeric pixel ID (see list_pixels)");
  const rule: Record<string, unknown> = {
    inclusions: {
      operator: "or",
      rules: [websiteRule(input.pixel_id, { event: input.event, url_contains: input.url_contains }, input.retention_days)],
    },
  };
  if (input.exclude) {
    rule.exclusions = {
      operator: "or",
      rules: [websiteRule(input.pixel_id, input.exclude, input.exclude.retention_days ?? input.retention_days)],
    };
  }
  return rule;
}

export type EngagementSource = "page" | "instagram";

export const DEFAULT_ENGAGEMENT_EVENT: Record<EngagementSource, string> = {
  page: "page_engaged",
  instagram: "ig_business_profile_all",
};

export function buildEngagementRule(input: {
  source: EngagementSource;
  source_id: string;
  retention_days: number;
  event?: string;
}): Record<string, unknown> {
  assertRetention(input.retention_days, ENGAGEMENT_MAX_RETENTION_DAYS, "Engagement audience");
  if (!/^\d+$/.test(input.source_id)) throw new Error("source_id must be the numeric Page ID / Instagram account ID");
  return {
    inclusions: {
      operator: "or",
      rules: [
        {
          event_sources: [{ type: input.source === "page" ? "page" : "ig_business", id: input.source_id }],
          retention_seconds: input.retention_days * DAY,
          filter: {
            operator: "and",
            filters: [{ field: "event", operator: "eq", value: input.event ?? DEFAULT_ENGAGEMENT_EVENT[input.source] }],
          },
        },
      ],
    },
  };
}

export function buildLookalikeSpec(input: {
  countries: string[];
  ratio: number;
  starting_ratio?: number;
}): Record<string, unknown> {
  const countries = input.countries.map((c) => c.toUpperCase());
  if (countries.length === 0) throw new Error("Give at least one country for the lookalike audience");
  if (!(input.ratio > 0 && input.ratio <= 0.2)) {
    throw new Error(`ratio is a fraction between 0.01 (1%) and 0.20 (20%), got ${input.ratio}`);
  }
  if (input.starting_ratio !== undefined && !(input.starting_ratio >= 0 && input.starting_ratio < input.ratio)) {
    throw new Error("starting_ratio must be smaller than ratio (e.g. 0.01 → 0.03 for the 1%–3% band)");
  }
  return {
    type: "custom_ratio",
    ratio: input.ratio,
    ...(input.starting_ratio ? { starting_ratio: input.starting_ratio } : {}),
    ...(countries.length === 1
      ? { country: countries[0] }
      : { location_spec: { geo_locations: { countries } } }),
  };
}

/** Does an ad set targeting include or exclude this audience anywhere? */
export function targetingReferencesAudience(targeting: unknown, audienceId: string): boolean {
  if (!targeting || typeof targeting !== "object") return false;
  const t = targeting as Record<string, unknown>;
  const lists: unknown[] = [t.custom_audiences, t.excluded_custom_audiences];
  if (Array.isArray(t.flexible_spec)) {
    for (const spec of t.flexible_spec) {
      if (spec && typeof spec === "object") lists.push((spec as Record<string, unknown>).custom_audiences);
    }
  }
  if (t.exclusions && typeof t.exclusions === "object") {
    lists.push((t.exclusions as Record<string, unknown>).custom_audiences);
  }
  return lists.some(
    (list) =>
      Array.isArray(list) &&
      list.some((entry) => entry && typeof entry === "object" && String((entry as { id?: unknown }).id) === audienceId)
  );
}
