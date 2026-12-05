/**
 * Duplicate tools — copy an ad, an ad set (with its ads) or a whole campaign.
 *
 * Copies are always PAUSED and the source is never touched, so these are
 * plain (non-destructive) writes. Carousel, video, catalog and existing-post
 * creatives are carried over as they are: Meta copies the creative along
 * with the ad (the copy gets its own creative id with identical content).
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MetaClient } from "./meta-client.js";
import { duplicateAd, duplicateAdSet, duplicateCampaign, type RenameOptions } from "./lib/copy.js";

function asJson(value: unknown): { content: { type: "text"; text: string }[] } {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: true } as const;

const renameShape = {
  rename_suffix: z
    .string()
    .optional()
    .describe("Text appended to the copy's name, e.g. ' – AT only'. Default: Meta appends ' - Copy' in the account language."),
  rename_prefix: z.string().optional().describe("Text put in front of the copy's name"),
  rename_strategy: z
    .enum(["ONLY_TOP_LEVEL_RENAME", "DEEP_RENAME", "NO_RENAME"])
    .optional()
    .describe(
      "ONLY_TOP_LEVEL_RENAME (default): only the copied object gets the prefix/suffix, children keep their names. " +
        "DEEP_RENAME: children too. NO_RENAME: identical names."
    ),
};

function rename(args: { rename_suffix?: string; rename_prefix?: string; rename_strategy?: RenameOptions["rename_strategy"] }): RenameOptions | undefined {
  if (args.rename_suffix === undefined && args.rename_prefix === undefined && !args.rename_strategy) return undefined;
  return {
    rename_strategy: args.rename_strategy,
    rename_prefix: args.rename_prefix,
    rename_suffix: args.rename_suffix,
  };
}

const PAUSED_NOTE =
  "The copy is always PAUSED and the original is not changed. Edit the copy with update_* tools; go live only with " +
  "set_*_status after the user agreed.";

export function registerCopyTools(server: McpServer, meta: MetaClient): void {
  server.registerTool(
    "duplicate_ad",
    {
      description:
        "Duplicate one ad, optionally into another ad set (adset_id). Meta copies the creative along unchanged, so " +
        `carousel, video and existing-post ads are copied as they are. ${PAUSED_NOTE} WRITE OPERATION.`,
      inputSchema: {
        ad_id: z.string().describe("Ad to copy"),
        adset_id: z.string().optional().describe("Target ad set (default: the ad's own ad set)"),
        ...renameShape,
      },
      annotations: WRITE,
    },
    async (args) => {
      const copy = await duplicateAd(meta, { ad_id: args.ad_id, adset_id: args.adset_id, rename: rename(args) });
      return asJson({ ...copy, adset_id: args.adset_id ?? "same as source", status: "PAUSED" });
    }
  );

  server.registerTool(
    "duplicate_adset",
    {
      description:
        "Duplicate an ad set including its ads (targeting, budget, optimization, placements and every ad with its " +
        "creative — carousels included), optionally into another campaign (campaign_id). Typical use: copy a working ad " +
        "set, then change the copy's targeting with update_adset (e.g. AT only, or exclude buyers). " +
        `${PAUSED_NOTE} Up to 3 ads are copied in one call; larger ad sets are copied ad by ad — if Meta's rate limit ` +
        "interrupts, not_copied_ads lists what is still missing. WRITE OPERATION.",
      inputSchema: {
        adset_id: z.string().describe("Ad set to copy"),
        campaign_id: z.string().optional().describe("Target campaign (default: the ad set's own campaign)"),
        include_ads: z.boolean().optional().describe("Copy the ads too (default true)"),
        start_time: z.string().optional().describe("ISO 8601 start time of the copy (default: inherited)"),
        end_time: z.string().optional().describe("ISO 8601 end time of the copy (default: inherited)"),
        ...renameShape,
      },
      annotations: WRITE,
    },
    async (args) => {
      const result = await duplicateAdSet(meta, {
        adset_id: args.adset_id,
        campaign_id: args.campaign_id,
        include_ads: args.include_ads,
        rename: rename(args),
        start_time: args.start_time,
        end_time: args.end_time,
      });
      return asJson({
        ...result,
        complete: result.not_copied_ads.length === 0,
        ...(result.not_copied_ads.length > 0
          ? {
              next_step:
                "Not every ad was copied. Copy the ads under not_copied_ads with duplicate_ad (adset_id = " +
                `${result.copied_adset_id}) — after a few minutes if Meta's rate limit was the reason. Tell the user what is missing.`,
            }
          : {}),
      });
    }
  );

  server.registerTool(
    "duplicate_campaign",
    {
      description:
        "Duplicate a campaign with all its ad sets and ads. " +
        `${PAUSED_NOTE} Small campaigns (up to 3 ad sets + ads in total) are copied in one call; larger ones step by ` +
        "step — if Meta's rate limit interrupts, the result says `complete: false` and lists exactly what is missing. " +
        "WRITE OPERATION.",
      inputSchema: {
        campaign_id: z.string().describe("Campaign to copy"),
        include_children: z.boolean().optional().describe("Copy ad sets and ads too (default true)"),
        start_time: z.string().optional().describe("ISO 8601 start time for the copied ad sets (default: inherited)"),
        end_time: z.string().optional().describe("ISO 8601 end time for the copied ad sets (default: inherited)"),
        ...renameShape,
      },
      annotations: WRITE,
    },
    async (args) => {
      const result = await duplicateCampaign(meta, {
        campaign_id: args.campaign_id,
        include_children: args.include_children,
        rename: rename(args),
        start_time: args.start_time,
        end_time: args.end_time,
      });
      return asJson(result);
    }
  );
}
