import { test } from "node:test";
import assert from "node:assert/strict";
import { duplicateAd, duplicateAdSet, duplicateCampaign, renameParam, type CopyClient } from "../src/lib/copy.js";
import { MetaApiError } from "../src/meta-client.js";

type Call = { method: "GET" | "POST"; path: string; params: Record<string, unknown> };

function fake(handlers: {
  get?: (path: string) => unknown;
  post?: (path: string, body: Record<string, unknown>, n: number) => unknown;
}): CopyClient & { calls: Call[] } {
  const calls: Call[] = [];
  let posts = 0;
  return {
    calls,
    async get<T>(path: string, params: Record<string, unknown> = {}): Promise<T> {
      calls.push({ method: "GET", path, params });
      return (handlers.get?.(path) ?? { data: [] }) as T;
    },
    async post<T>(path: string, body: Record<string, unknown> = {}): Promise<T> {
      calls.push({ method: "POST", path, params: body });
      posts += 1;
      return (handlers.post?.(path, body, posts) ?? {}) as T;
    },
  };
}

const ads = (n: number) => ({ data: Array.from({ length: n }, (_, i) => ({ id: `ad${i + 1}`, name: `Anzeige ${i + 1}` })) });

test("every copy is forced to PAUSED", async () => {
  const client = fake({ post: () => ({ copied_ad_id: "new" }) });
  const copy = await duplicateAd(client, { ad_id: "ad1", adset_id: "set9", rename: { rename_suffix: " B" } });
  assert.deepEqual(copy, { source_ad_id: "ad1", copied_ad_id: "new" });
  assert.equal(client.calls[0].path, "/ad1/copies");
  assert.equal(client.calls[0].params.status_option, "PAUSED");
  assert.equal(client.calls[0].params.adset_id, "set9");
  assert.equal(client.calls[0].params.rename_options, JSON.stringify({ rename_suffix: " B" }));
});

test("ad set with up to 3 ads: one native deep copy", async () => {
  const client = fake({
    get: () => ads(2),
    post: () => ({
      copied_adset_id: "S2",
      ad_object_ids: [
        { ad_object_type: "ad_set", source_id: "S1", copied_id: "S2" },
        { ad_object_type: "ad", source_id: "ad1", copied_id: "c1" },
        { ad_object_type: "ad", source_id: "ad2", copied_id: "c2" },
      ],
    }),
  });
  const res = await duplicateAdSet(client, { adset_id: "S1", campaign_id: "C9" });
  assert.equal(res.mode, "native_deep_copy");
  assert.equal(res.copied_adset_id, "S2");
  assert.deepEqual(res.ads.map((a) => a.copied_ad_id), ["c1", "c2"]);
  assert.equal(res.not_copied_ads.length, 0);
  const posts = client.calls.filter((c) => c.method === "POST");
  assert.equal(posts.length, 1);
  assert.equal(posts[0].params.deep_copy, true);
  assert.equal(posts[0].params.status_option, "PAUSED");
  assert.equal(posts[0].params.campaign_id, "C9");
});

test("ad set with more than 3 ads: container first, then each ad into it, names kept", async () => {
  const client = fake({
    get: () => ads(5),
    post: (path, _body, n) => (path === "/S1/copies" ? { copied_adset_id: "S2" } : { copied_ad_id: `c${n}` }),
  });
  const res = await duplicateAdSet(client, { adset_id: "S1" });
  assert.equal(res.mode, "step_by_step");
  assert.equal(res.ads.length, 5);
  const posts = client.calls.filter((c) => c.method === "POST");
  assert.equal(posts.length, 6);
  assert.equal(posts[0].params.deep_copy, false);
  for (const p of posts.slice(1)) {
    assert.equal(p.params.adset_id, "S2");
    assert.equal(p.params.status_option, "PAUSED");
    assert.equal(p.params.rename_options, JSON.stringify({ rename_strategy: "NO_RENAME" }));
  }
});

test("rate limit mid-way stops cleanly and lists what is missing", async () => {
  const client = fake({
    get: () => ads(5),
    post: (path, _body, n) => {
      if (path === "/S1/copies") return { copied_adset_id: "S2" };
      if (n >= 4) throw new MetaApiError(400, { message: "User request limit reached", code: 17 });
      return { copied_ad_id: `c${n}` };
    },
  });
  const res = await duplicateAdSet(client, { adset_id: "S1" });
  assert.equal(res.ads.length, 2);
  assert.deepEqual(res.not_copied_ads.map((n) => n.source_id), ["ad3", "ad4", "ad5"]);
  assert.match(res.not_copied_ads[0].reason, /rate limit/);
  // after the limit hit, no further writes are attempted
  assert.equal(client.calls.filter((c) => c.method === "POST").length, 4);
});

test("an ordinary error on one ad does not stop the others", async () => {
  const client = fake({
    get: () => ads(4),
    post: (path, _body, n) => {
      if (path === "/S1/copies") return { copied_adset_id: "S2" };
      if (n === 3) throw new MetaApiError(400, { message: "Invalid parameter", code: 100 });
      return { copied_ad_id: `c${n}` };
    },
  });
  const res = await duplicateAdSet(client, { adset_id: "S1" });
  assert.equal(res.ads.length, 3);
  assert.equal(res.not_copied_ads.length, 1);
  assert.equal(res.not_copied_ads[0].source_id, "ad2");
});

test("include_ads=false copies only the ad set and reads nothing", async () => {
  const client = fake({ post: () => ({ copied_adset_id: "S2" }) });
  const res = await duplicateAdSet(client, { adset_id: "S1", include_ads: false });
  assert.equal(res.mode, "without_ads");
  assert.equal(client.calls.length, 1);
});

test("small campaign: one native deep copy with the id mapping", async () => {
  const client = fake({
    get: () => ({ data: [{ id: "S1", name: "Set", ads: ads(1) }] }),
    post: () => ({
      copied_campaign_id: "C2",
      ad_object_ids: [
        { ad_object_type: "campaign", source_id: "C1", copied_id: "C2" },
        { ad_object_type: "ad_set", source_id: "S1", copied_id: "S2" },
        { ad_object_type: "ad", source_id: "ad1", copied_id: "c1" },
      ],
    }),
  });
  const res = await duplicateCampaign(client, { campaign_id: "C1" });
  assert.equal(res.mode, "native_deep_copy");
  assert.equal(res.complete, true);
  assert.equal(res.adsets[0].copied_adset_id, "S2");
  assert.equal(res.adsets[0].ads[0].copied_ad_id, "c1");
  assert.equal(client.calls.filter((c) => c.method === "POST").length, 1);
});

test("larger campaign: step by step, ad sets go into the new campaign; incomplete copies say so", async () => {
  const client = fake({
    get: () => ({
      data: [
        { id: "S1", name: "A", ads: ads(2) },
        { id: "S2", name: "B", ads: ads(2) },
      ],
    }),
    post: (path, body, n) => {
      if (path === "/C1/copies") return { copied_campaign_id: "C2" };
      if (path === "/S2/copies") throw new MetaApiError(400, { message: "limit", code: 17 });
      return {
        copied_adset_id: "S1b",
        ad_object_ids: [
          { ad_object_type: "ad", source_id: "ad1", copied_id: "x1" },
          { ad_object_type: "ad", source_id: "ad2", copied_id: "x2" },
        ],
      };
    },
  });
  const res = await duplicateCampaign(client, { campaign_id: "C1", rename: { rename_suffix: " – Test" } });
  assert.equal(res.mode, "step_by_step");
  assert.equal(res.copied_campaign_id, "C2");
  assert.equal(res.adsets.length, 1);
  assert.equal(res.not_copied_adsets[0].source_id, "S2");
  assert.equal(res.complete, false);
  assert.match(res.next_step ?? "", /duplicate_adset/);
  const posts = client.calls.filter((c) => c.method === "POST");
  assert.equal(posts[0].params.deep_copy, false);
  assert.equal(posts[1].params.campaign_id, "C2");
  // ad sets were read together with their ads: exactly one read
  assert.equal(client.calls.filter((c) => c.method === "GET").length, 1);
});

test("renameParam only emits what was asked for", () => {
  assert.equal(renameParam(undefined), undefined);
  assert.equal(renameParam({}), undefined);
  assert.equal(renameParam({ rename_strategy: "NO_RENAME" }), '{"rename_strategy":"NO_RENAME"}');
});
