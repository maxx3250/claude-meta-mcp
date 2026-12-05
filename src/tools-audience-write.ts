/**
 * Custom Audience writes: create website / engagement / lookalike audiences,
 * rename them, delete them.
 *
 * Deliberately NOT here: customer-list audiences. They need the customers'
 * e-mail addresses or phone numbers, and those would have to travel through
 * the chat as plain text before the connector could hash them. Upload lists
 * in Ads Manager, then use the audience here by id.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MetaClient } from "./meta-client.js";
import {
  buildEngagementRule,
  buildLookalikeSpec,
  buildWebsiteRule,
  targetingReferencesAudience,
  DEFAULT_ENGAGEMENT_EVENT,
} from "./lib/audience-rules.js";

function asJson(value: unknown): { content: { type: "text"; text: string }[] } {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function normalizeAdAccountId(id: string): string {
  return id.startsWith("act_") ? id : `act_${id}`;
}

const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: true } as const;
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, openWorldHint: true } as const;

const rawRuleSchema = z
  .record(z.unknown())
  .optional()
  .describe(
    "Expert option: a complete Meta audience rule object ({inclusions:{operator,rules:[…]}, exclusions:{…}}). " +
      "When given it replaces the rule built from the simple parameters. See get_custom_audience on an existing " +
      "audience for the exact shape."
  );

const AUDIENCE_READBACK = "id,name,subtype,description,retention_days,rule,lookalike_spec,operation_status,delivery_status";

export function registerAudienceWriteTools(server: McpServer, meta: MetaClient): void {
  server.registerTool(
    "create_website_audience",
    {
      description:
        "Create a website Custom Audience from pixel data: all visitors, or people who fired an event (Purchase, " +
        "AddToCart, InitiateCheckout, ViewContent, …) or visited URLs containing a text, within the last N days — " +
        "optionally minus another group (exclude), e.g. 'visitors of the last 30 days who did not purchase'. " +
        "Use list_pixels / get_pixel_events for the pixel id and the events that really fire. The audience needs some " +
        "time to fill; use its id in targeting.custom_audiences or targeting.excluded_custom_audiences. WRITE OPERATION.",
      inputSchema: {
        account_id: z.string().describe("Ad account ID, with or without 'act_' prefix"),
        name: z.string().min(1).describe("Audience name as shown in Ads Manager"),
        pixel_id: z.string().describe("Pixel / dataset ID (list_pixels)"),
        retention_days: z.number().int().min(1).max(180).optional().describe("Look-back window in days, 1–180 (default 30)"),
        event: z
          .string()
          .optional()
          .describe("Pixel event name exactly as get_pixel_events reports it, e.g. Purchase. Omit for all website visitors."),
        url_contains: z.string().optional().describe("Only visits whose URL contains this text, e.g. /produktkategorie/wild"),
        exclude: z
          .object({
            event: z.string().optional(),
            url_contains: z.string().optional(),
            retention_days: z.number().int().min(1).max(180).optional(),
          })
          .optional()
          .describe("People to remove from the audience, same options (e.g. {event:'Purchase'} = without buyers)"),
        description: z.string().optional(),
        rule: rawRuleSchema,
      },
      annotations: WRITE,
    },
    async ({ account_id, name, pixel_id, retention_days, event, url_contains, exclude, description, rule }) => {
      const finalRule =
        rule ?? buildWebsiteRule({ pixel_id, retention_days: retention_days ?? 30, event, url_contains, exclude });
      const created = await meta.post<{ id: string }>(`/${normalizeAdAccountId(account_id)}/customaudiences`, {
        name,
        description,
        rule: JSON.stringify(finalRule),
        prefill: true,
      });
      return asJson({ ...created, name, rule: finalRule });
    }
  );

  server.registerTool(
    "create_engagement_audience",
    {
      description:
        "Create a Custom Audience of people who interacted with the Facebook Page or the Instagram account in the last " +
        "N days (default: any interaction). Get the ids from list_pages / list_instagram_accounts. WRITE OPERATION.",
      inputSchema: {
        account_id: z.string().describe("Ad account ID, with or without 'act_' prefix"),
        name: z.string().min(1),
        source: z.enum(["page", "instagram"]).describe("Where the interaction happened"),
        source_id: z.string().describe("Facebook Page ID (source=page) or Instagram account ID (source=instagram)"),
        retention_days: z.number().int().min(1).max(365).optional().describe("Look-back window in days, 1–365 (default 365)"),
        event: z
          .string()
          .optional()
          .describe(
            `Interaction type. Default: ${DEFAULT_ENGAGEMENT_EVENT.page} (page) / ${DEFAULT_ENGAGEMENT_EVENT.instagram} (instagram). ` +
              "Others e.g. page_visited, page_messaged, page_cta_clicked, page_post_interaction, page_liked, " +
              "ig_business_profile_visit, ig_business_profile_engaged, ig_user_messaged_business"
          ),
        description: z.string().optional(),
        rule: rawRuleSchema,
      },
      annotations: WRITE,
    },
    async ({ account_id, name, source, source_id, retention_days, event, description, rule }) => {
      const finalRule = rule ?? buildEngagementRule({ source, source_id, retention_days: retention_days ?? 365, event });
      const created = await meta.post<{ id: string }>(`/${normalizeAdAccountId(account_id)}/customaudiences`, {
        name,
        description,
        rule: JSON.stringify(finalRule),
        prefill: true,
      });
      return asJson({ ...created, name, rule: finalRule });
    }
  );

  server.registerTool(
    "create_lookalike_audience",
    {
      description:
        "Create a Lookalike Audience: people in the given countries who resemble an existing audience " +
        "(origin_audience_id from list_custom_audiences — it needs at least ~100 people from one country). " +
        "ratio 0.01 = the most similar 1%; with starting_ratio you get a band, e.g. 0.01 → 0.03 = the 1%–3% slice. " +
        "Meta needs up to a few hours to compute it. WRITE OPERATION.",
      inputSchema: {
        account_id: z.string().describe("Ad account ID, with or without 'act_' prefix"),
        name: z.string().min(1),
        origin_audience_id: z.string().describe("Source Custom Audience ID"),
        countries: z.array(z.string().length(2)).min(1).describe("ISO country codes, e.g. ['AT'] or ['AT','DE']"),
        ratio: z.number().gt(0).max(0.2).optional().describe("Size as a fraction of the country population, 0.01–0.20 (default 0.01)"),
        starting_ratio: z.number().min(0).max(0.19).optional().describe("Lower edge for a band, e.g. 0.01 with ratio 0.03"),
        description: z.string().optional(),
      },
      annotations: WRITE,
    },
    async ({ account_id, name, origin_audience_id, countries, ratio, starting_ratio, description }) => {
      const spec = buildLookalikeSpec({ countries, ratio: ratio ?? 0.01, starting_ratio });
      const created = await meta.post<{ id: string }>(`/${normalizeAdAccountId(account_id)}/customaudiences`, {
        name,
        description,
        subtype: "LOOKALIKE",
        origin_audience_id,
        lookalike_spec: JSON.stringify(spec),
      });
      return asJson({ ...created, name, origin_audience_id, lookalike_spec: spec });
    }
  );

  server.registerTool(
    "update_custom_audience",
    {
      description:
        "Rename a Custom Audience, change its description, or replace the rule of a website / engagement audience " +
        "(expert option). Ad sets that use the audience keep using it. WRITE OPERATION.",
      inputSchema: {
        audience_id: z.string().describe("Custom Audience ID"),
        name: z.string().min(1).optional(),
        description: z.string().optional(),
        rule: rawRuleSchema,
      },
      annotations: WRITE,
    },
    async ({ audience_id, name, description, rule }) => {
      const body: Record<string, string> = {};
      if (name !== undefined) body.name = name;
      if (description !== undefined) body.description = description;
      if (rule) body.rule = JSON.stringify(rule);
      if (Object.keys(body).length === 0) throw new Error("Nothing to update — give name, description or rule");
      const result = await meta.post(`/${audience_id}`, body);
      const after = await meta.get(`/${audience_id}`, { fields: AUDIENCE_READBACK });
      return asJson({ result, changed_fields: Object.keys(body), audience: after });
    }
  );

  server.registerTool(
    "delete_custom_audience",
    {
      description:
        "Delete a Custom Audience. DESTRUCTIVE — cannot be undone, and lookalikes built from it stop updating. " +
        "Refused while an ACTIVE ad set includes or excludes the audience, unless confirm_in_use=true is passed after " +
        "the user explicitly agreed.",
      inputSchema: {
        audience_id: z.string().describe("Custom Audience ID"),
        confirm_in_use: z
          .boolean()
          .optional()
          .describe("Set true only after the user agreed to delete an audience that running ad sets rely on"),
      },
      annotations: DESTRUCTIVE,
    },
    async ({ audience_id, confirm_in_use }) => {
      const audience = await meta.get<{ id: string; name?: string; account_id?: string }>(`/${audience_id}`, {
        fields: "id,name,account_id",
      });
      let usedBy: { id: string; name?: string }[] = [];
      if (audience.account_id) {
        const active = await meta.get<{ data?: { id: string; name?: string; targeting?: unknown }[] }>(
          `/act_${audience.account_id}/adsets`,
          {
            fields: "id,name,targeting",
            effective_status: JSON.stringify(["ACTIVE"]),
            limit: 200,
          }
        );
        usedBy = (active.data ?? [])
          .filter((adset) => targetingReferencesAudience(adset.targeting, audience_id))
          .map((adset) => ({ id: adset.id, name: adset.name }));
      }
      if (usedBy.length > 0 && !confirm_in_use) {
        throw new Error(
          `Refused: audience "${audience.name ?? audience_id}" is used by ${usedBy.length} ACTIVE ad set(s): ` +
            usedBy.map((a) => `${a.name ?? "?"} (${a.id})`).join(", ") +
            ". Deleting it changes who these ad sets reach. Ask the user, then call again with confirm_in_use=true."
        );
      }
      const result = await meta.delete(`/${audience_id}`);
      return asJson({ result, deleted: { id: audience_id, name: audience.name }, was_used_by_active_adsets: usedBy });
    }
  );
}
