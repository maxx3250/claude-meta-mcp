import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCreativeBody, creativeKind } from "../src/lib/creative.js";

const base = { name: "c", page_id: "108", message: "Hallo", link: "https://shop.example/" };

test("carousel: cards keep their order, default to the top-level link and CTA", () => {
  const body = buildCreativeBody({
    ...base,
    call_to_action: "SHOP_NOW",
    instagram_user_id: "1784",
    carousel_items: [
      { image_hash: "h1", name: "Eins", description: "9,90 €", link: "https://shop.example/1" },
      { picture: "https://cdn.example/2.jpg", name: "Zwei" },
    ],
  });
  const spec = JSON.parse(body.object_story_spec);
  assert.equal(spec.page_id, "108");
  assert.equal(spec.instagram_user_id, "1784");
  assert.equal("instagram_actor_id" in spec, false);
  const cards = spec.link_data.child_attachments;
  assert.equal(cards.length, 2);
  assert.deepEqual(cards[0], {
    link: "https://shop.example/1",
    image_hash: "h1",
    name: "Eins",
    description: "9,90 €",
    call_to_action: { type: "SHOP_NOW", value: { link: "https://shop.example/1" } },
  });
  assert.equal(cards[1].link, "https://shop.example/");
  assert.equal(cards[1].picture, "https://cdn.example/2.jpg");
  assert.equal(spec.link_data.multi_share_optimized, false);
  assert.equal(spec.link_data.multi_share_end_card, false);
  assert.equal(spec.link_data.message, "Hallo");
});

test("carousel: needs 2–10 cards, a top-level link and media on every card", () => {
  assert.throws(() => buildCreativeBody({ ...base, carousel_items: [{ image_hash: "h" }] }), /2–10 cards/);
  assert.throws(
    () => buildCreativeBody({ ...base, link: undefined, carousel_items: [{ image_hash: "a" }, { image_hash: "b" }] }),
    /top-level `link`/
  );
  assert.throws(() => buildCreativeBody({ ...base, carousel_items: [{ image_hash: "a" }, { name: "leer" }] }), /card 2 has no media/);
  assert.throws(
    () => buildCreativeBody({ ...base, image_hash: "x", carousel_items: [{ image_hash: "a" }, { image_hash: "b" }] }),
    /carousel_items, not into image_hash/
  );
});

test("single image and video creatives", () => {
  const image = JSON.parse(buildCreativeBody({ ...base, image_hash: "h", link_title: "Titel", call_to_action: "LEARN_MORE" }).object_story_spec);
  assert.deepEqual(image.link_data, {
    image_hash: "h",
    link: "https://shop.example/",
    message: "Hallo",
    name: "Titel",
    call_to_action: { type: "LEARN_MORE", value: { link: "https://shop.example/" } },
  });
  const video = JSON.parse(buildCreativeBody({ ...base, video_id: "v1", thumbnail_url: "https://cdn.example/t.jpg" }).object_story_spec);
  assert.equal(video.video_data.video_id, "v1");
  assert.equal(video.video_data.image_url, "https://cdn.example/t.jpg");
  assert.equal(creativeKind({ name: "x", video_id: "v", image_hash: "thumb" }), "video");
});

test("existing post: only object_story_id is sent", () => {
  const body = buildCreativeBody({ name: "boost", object_story_id: "108_555", url_tags: "utm_source=fb" });
  assert.deepEqual(body, { name: "boost", url_tags: "utm_source=fb", object_story_id: "108_555" });
  assert.throws(() => buildCreativeBody({ name: "x", object_story_id: "1_2", image_hash: "h" }), /do not combine/);
});

test("missing page or media gives an actionable error", () => {
  assert.throws(() => buildCreativeBody({ name: "x", image_hash: "h" }), /page_id is required/);
  assert.throws(() => buildCreativeBody({ name: "x", page_id: "1" }), /No media given/);
});
