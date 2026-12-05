/**
 * Duplicating campaigns, ad sets and ads through Meta's `/copies` edges.
 *
 * Meta copies an ad set together with its ads in one call only up to 3
 * children (`deep_copy`, synchronous limit). Above that we copy step by step:
 * the container first, then every child into it. Each write costs rate-limit
 * budget, so a step-by-step copy can be interrupted by Meta — in that case we
 * stop cleanly and report exactly what is still missing instead of failing
 * the whole call.
 *
 * Every copy is forced to PAUSED; the source is never modified.
 */

import { MetaApiError, isRateLimit } from "../meta-client.js";

type Params = Record<string, string | number | boolean | undefined>;

export interface CopyClient {
  get<T = unknown>(path: string, params?: Params): Promise<T>;
  post<T = unknown>(path: string, body?: Params): Promise<T>;
}

export interface RenameOptions {
  rename_strategy?: "DEEP_RENAME" | "ONLY_TOP_LEVEL_RENAME" | "NO_RENAME";
  rename_prefix?: string;
  rename_suffix?: string;
}

export const NATIVE_DEEP_COPY_MAX_CHILDREN = 3;
export const MAX_ADS_PER_ADSET = 50;
export const MAX_ADSETS_PER_CAMPAIGN = 25;

const KEEP_NAMES: RenameOptions = { rename_strategy: "NO_RENAME" };

interface Named {
  id: string;
  name?: string;
}

interface AdObjectId {
  ad_object_type?: string;
  source_id?: string;
  copied_id?: string;
}

export interface CopiedAd {
  source_ad_id: string;
  copied_ad_id: string;
  name?: string;
}

export interface NotCopied {
  source_id: string;
  name?: string;
  reason: string;
}

export interface AdSetCopyResult {
  source_adset_id: string;
  copied_adset_id: string;
  name?: string;
  mode: "native_deep_copy" | "step_by_step" | "without_ads";
  status: "PAUSED";
  ads: CopiedAd[];
  not_copied_ads: NotCopied[];
}

export interface CampaignCopyResult {
  source_campaign_id: string;
  copied_campaign_id: string;
  mode: "native_deep_copy" | "step_by_step" | "without_children";
  status: "PAUSED";
  adsets: AdSetCopyResult[];
  not_copied_adsets: NotCopied[];
  complete: boolean;
  next_step?: string;
}

export function renameParam(opts: RenameOptions | undefined): string | undefined {
  if (!opts) return undefined;
  const out: Record<string, string> = {};
  if (opts.rename_strategy) out.rename_strategy = opts.rename_strategy;
  if (opts.rename_prefix !== undefined) out.rename_prefix = opts.rename_prefix;
  if (opts.rename_suffix !== undefined) out.rename_suffix = opts.rename_suffix;
  return Object.keys(out).length > 0 ? JSON.stringify(out) : undefined;
}

function reasonOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function rateLimited(err: unknown): boolean {
  return err instanceof MetaApiError && isRateLimit(err);
}

export async function duplicateAd(
  client: CopyClient,
  opts: { ad_id: string; adset_id?: string; rename?: RenameOptions }
): Promise<CopiedAd> {
  const res = await client.post<{ copied_ad_id?: string }>(`/${opts.ad_id}/copies`, {
    adset_id: opts.adset_id,
    status_option: "PAUSED",
    rename_options: renameParam(opts.rename),
  });
  if (!res.copied_ad_id) throw new Error(`Meta returned no copied_ad_id for ad ${opts.ad_id}`);
  return { source_ad_id: opts.ad_id, copied_ad_id: res.copied_ad_id };
}

async function listAds(client: CopyClient, adsetId: string): Promise<Named[]> {
  const res = await client.get<{ data?: Named[] }>(`/${adsetId}/ads`, {
    fields: "id,name",
    limit: MAX_ADS_PER_ADSET + 1,
  });
  return res.data ?? [];
}

export async function duplicateAdSet(
  client: CopyClient,
  opts: {
    adset_id: string;
    campaign_id?: string;
    include_ads?: boolean;
    rename?: RenameOptions;
    start_time?: string;
    end_time?: string;
    /** Ads of the source if the caller already knows them (saves one read). */
    knownAds?: Named[];
    name?: string;
  }
): Promise<AdSetCopyResult> {
  const includeAds = opts.include_ads ?? true;
  const allAds = includeAds ? (opts.knownAds ?? (await listAds(client, opts.adset_id))) : [];
  const ads = allAds.slice(0, MAX_ADS_PER_ADSET);
  const overflow: NotCopied[] = allAds.slice(MAX_ADS_PER_ADSET).map((ad) => ({
    source_id: ad.id,
    name: ad.name,
    reason: `more than ${MAX_ADS_PER_ADSET} ads in one ad set — copy the rest with duplicate_ad`,
  }));

  const base: Params = {
    campaign_id: opts.campaign_id,
    status_option: "PAUSED",
    rename_options: renameParam(opts.rename),
    start_time: opts.start_time,
    end_time: opts.end_time,
  };

  // One call copies the ad set and its ads while Meta's synchronous limit allows it.
  if (includeAds && ads.length > 0 && ads.length <= NATIVE_DEEP_COPY_MAX_CHILDREN && overflow.length === 0) {
    const res = await client.post<{ copied_adset_id?: string; ad_object_ids?: AdObjectId[] }>(
      `/${opts.adset_id}/copies`,
      { ...base, deep_copy: true }
    );
    if (!res.copied_adset_id) throw new Error(`Meta returned no copied_adset_id for ad set ${opts.adset_id}`);
    const names = new Map(ads.map((ad) => [ad.id, ad.name]));
    const copied: CopiedAd[] = (res.ad_object_ids ?? [])
      .filter((o) => o.ad_object_type === "ad" && o.source_id && o.copied_id)
      .map((o) => ({ source_ad_id: o.source_id as string, copied_ad_id: o.copied_id as string, name: names.get(o.source_id as string) }));
    const done = new Set(copied.map((c) => c.source_ad_id));
    return {
      source_adset_id: opts.adset_id,
      copied_adset_id: res.copied_adset_id,
      name: opts.name,
      mode: "native_deep_copy",
      status: "PAUSED",
      ads: copied,
      // Meta normally reports every child; anything it left out is surfaced, never assumed.
      not_copied_ads: ads
        .filter((ad) => !done.has(ad.id))
        .map((ad) => ({ source_id: ad.id, name: ad.name, reason: "not reported as copied by Meta — check with list_ads" })),
    };
  }

  const res = await client.post<{ copied_adset_id?: string }>(`/${opts.adset_id}/copies`, { ...base, deep_copy: false });
  if (!res.copied_adset_id) throw new Error(`Meta returned no copied_adset_id for ad set ${opts.adset_id}`);
  const result: AdSetCopyResult = {
    source_adset_id: opts.adset_id,
    copied_adset_id: res.copied_adset_id,
    name: opts.name,
    mode: includeAds && ads.length > 0 ? "step_by_step" : "without_ads",
    status: "PAUSED",
    ads: [],
    not_copied_ads: [...overflow],
  };

  let stopped: string | undefined;
  for (const ad of ads) {
    if (stopped) {
      result.not_copied_ads.push({ source_id: ad.id, name: ad.name, reason: stopped });
      continue;
    }
    try {
      const copy = await duplicateAd(client, { ad_id: ad.id, adset_id: res.copied_adset_id, rename: KEEP_NAMES });
      result.ads.push({ ...copy, name: ad.name });
    } catch (err) {
      if (rateLimited(err)) {
        stopped = `stopped by Meta's rate limit — copy later with duplicate_ad into ad set ${res.copied_adset_id}`;
        result.not_copied_ads.push({ source_id: ad.id, name: ad.name, reason: `${stopped} (${reasonOf(err)})` });
      } else {
        result.not_copied_ads.push({ source_id: ad.id, name: ad.name, reason: reasonOf(err) });
      }
    }
  }
  return result;
}

interface AdSetWithAds extends Named {
  ads?: { data?: Named[] };
}

export async function duplicateCampaign(
  client: CopyClient,
  opts: {
    campaign_id: string;
    include_children?: boolean;
    rename?: RenameOptions;
    start_time?: string;
    end_time?: string;
  }
): Promise<CampaignCopyResult> {
  const includeChildren = opts.include_children ?? true;
  let adsets: AdSetWithAds[] = [];
  if (includeChildren) {
    const res = await client.get<{ data?: AdSetWithAds[] }>(`/${opts.campaign_id}/adsets`, {
      fields: `id,name,ads.limit(${MAX_ADS_PER_ADSET + 1}){id,name}`,
      limit: MAX_ADSETS_PER_CAMPAIGN + 1,
    });
    adsets = res.data ?? [];
  }
  const overflow: NotCopied[] = adsets.slice(MAX_ADSETS_PER_CAMPAIGN).map((a) => ({
    source_id: a.id,
    name: a.name,
    reason: `more than ${MAX_ADSETS_PER_CAMPAIGN} ad sets in one campaign — copy the rest with duplicate_adset`,
  }));
  adsets = adsets.slice(0, MAX_ADSETS_PER_CAMPAIGN);
  const adsOf = (a: AdSetWithAds): Named[] => a.ads?.data ?? [];
  const children = adsets.length + adsets.reduce((sum, a) => sum + adsOf(a).length, 0);

  const base: Params = {
    status_option: "PAUSED",
    rename_options: renameParam(opts.rename),
    start_time: opts.start_time,
    end_time: opts.end_time,
  };

  if (includeChildren && children > 0 && children <= NATIVE_DEEP_COPY_MAX_CHILDREN && overflow.length === 0) {
    const res = await client.post<{ copied_campaign_id?: string; ad_object_ids?: AdObjectId[] }>(
      `/${opts.campaign_id}/copies`,
      { ...base, deep_copy: true }
    );
    if (!res.copied_campaign_id) throw new Error(`Meta returned no copied_campaign_id for campaign ${opts.campaign_id}`);
    const copiedId = new Map<string, string>();
    for (const o of res.ad_object_ids ?? []) {
      if (o.source_id && o.copied_id) copiedId.set(o.source_id, o.copied_id);
    }
    const resultSets: AdSetCopyResult[] = [];
    const missing: NotCopied[] = [];
    for (const adset of adsets) {
      const newId = copiedId.get(adset.id);
      if (!newId) {
        missing.push({ source_id: adset.id, name: adset.name, reason: "not reported as copied by Meta — check with list_adsets" });
        continue;
      }
      const ads = adsOf(adset);
      resultSets.push({
        source_adset_id: adset.id,
        copied_adset_id: newId,
        name: adset.name,
        mode: "native_deep_copy",
        status: "PAUSED",
        ads: ads
          .filter((ad) => copiedId.has(ad.id))
          .map((ad) => ({ source_ad_id: ad.id, copied_ad_id: copiedId.get(ad.id) as string, name: ad.name })),
        not_copied_ads: ads
          .filter((ad) => !copiedId.has(ad.id))
          .map((ad) => ({ source_id: ad.id, name: ad.name, reason: "not reported as copied by Meta — check with list_ads" })),
      });
    }
    return finish({
      source_campaign_id: opts.campaign_id,
      copied_campaign_id: res.copied_campaign_id,
      mode: "native_deep_copy",
      status: "PAUSED",
      adsets: resultSets,
      not_copied_adsets: missing,
      complete: true,
    });
  }

  const res = await client.post<{ copied_campaign_id?: string }>(`/${opts.campaign_id}/copies`, { ...base, deep_copy: false });
  if (!res.copied_campaign_id) throw new Error(`Meta returned no copied_campaign_id for campaign ${opts.campaign_id}`);
  const result: CampaignCopyResult = {
    source_campaign_id: opts.campaign_id,
    copied_campaign_id: res.copied_campaign_id,
    mode: includeChildren && adsets.length > 0 ? "step_by_step" : "without_children",
    status: "PAUSED",
    adsets: [],
    not_copied_adsets: [...overflow],
    complete: true,
  };

  let stopped: string | undefined;
  for (const adset of adsets) {
    if (stopped) {
      result.not_copied_adsets.push({ source_id: adset.id, name: adset.name, reason: stopped });
      continue;
    }
    try {
      const copy = await duplicateAdSet(client, {
        adset_id: adset.id,
        campaign_id: res.copied_campaign_id,
        include_ads: true,
        rename: KEEP_NAMES,
        start_time: opts.start_time,
        end_time: opts.end_time,
        knownAds: adsOf(adset),
        name: adset.name,
      });
      result.adsets.push(copy);
      if (copy.not_copied_ads.some((n) => n.reason.startsWith("stopped by Meta's rate limit"))) {
        stopped = `stopped by Meta's rate limit — copy later with duplicate_adset into campaign ${res.copied_campaign_id}`;
      }
    } catch (err) {
      if (rateLimited(err)) {
        stopped = `stopped by Meta's rate limit — copy later with duplicate_adset into campaign ${res.copied_campaign_id}`;
        result.not_copied_adsets.push({ source_id: adset.id, name: adset.name, reason: `${stopped} (${reasonOf(err)})` });
      } else {
        result.not_copied_adsets.push({ source_id: adset.id, name: adset.name, reason: reasonOf(err) });
      }
    }
  }
  return finish(result);
}

function finish(result: CampaignCopyResult): CampaignCopyResult {
  const missingAds = result.adsets.reduce((sum, a) => sum + a.not_copied_ads.length, 0);
  result.complete = result.not_copied_adsets.length === 0 && missingAds === 0;
  if (!result.complete) {
    result.next_step =
      "The copy is incomplete. Everything listed under not_copied_adsets / not_copied_ads still has to be copied — " +
      "wait a few minutes if Meta's rate limit was the reason, then use duplicate_adset (with campaign_id = " +
      `${result.copied_campaign_id}) or duplicate_ad (with the copied ad set id). Tell the user what is missing.`;
  }
  return result;
}
