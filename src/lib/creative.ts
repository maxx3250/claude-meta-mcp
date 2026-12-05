/**
 * Pure builder for the POST body of /act_x/adcreatives.
 *
 * Four shapes, picked from the input:
 *   - existing post     object_story_id                      (promote a Page post as it is)
 *   - carousel          carousel_items (2–10 cards)          link_data.child_attachments
 *   - video             video_id                             video_data
 *   - single image      image_hash                           link_data
 *
 * Kept free of I/O so the exact payload Meta receives is unit-tested.
 */

import { z } from "zod";

export const ctaSchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]*$/, "Upper-case Meta call-to-action type, e.g. SHOP_NOW")
  .describe(
    "Call-to-action button type. Common: SHOP_NOW, LEARN_MORE, ORDER_NOW, BUY_NOW, GET_OFFER, SIGN_UP, SUBSCRIBE, " +
      "CONTACT_US, GET_QUOTE, BOOK_TRAVEL, DOWNLOAD, APPLY_NOW, MESSAGE_PAGE, WHATSAPP_MESSAGE, CALL_NOW, NO_BUTTON"
  );

export const carouselItemSchema = z
  .object({
    image_hash: z.string().optional().describe("Image hash from upload_ad_image"),
    picture: z
      .string()
      .url()
      .optional()
      .describe("Public image URL instead of image_hash (e.g. a URL from list_assets)"),
    video_id: z.string().optional().describe("Video ID from upload_ad_video for a video card (add image_hash or picture as its thumbnail)"),
    link: z.string().url().optional().describe("Destination of this card (default: the creative's `link`)"),
    name: z.string().optional().describe("Headline of this card"),
    description: z.string().optional().describe("Description line of this card (e.g. price or one benefit)"),
    call_to_action: ctaSchema.optional().describe("Button of this card (default: the creative's call_to_action)"),
  })
  .describe("One carousel card");

export type CarouselItem = z.infer<typeof carouselItemSchema>;

export interface CreativeInput {
  name: string;
  page_id?: string;
  message?: string;
  link?: string;
  link_title?: string;
  link_description?: string;
  image_hash?: string;
  video_id?: string;
  thumbnail_url?: string;
  call_to_action?: string;
  instagram_user_id?: string;
  carousel_items?: CarouselItem[];
  multi_share_optimized?: boolean;
  multi_share_end_card?: boolean;
  object_story_id?: string;
  url_tags?: string;
}

export type CreativeKind = "existing_post" | "carousel" | "video" | "image";

export const CAROUSEL_MIN_ITEMS = 2;
export const CAROUSEL_MAX_ITEMS = 10;

function compact<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) out[key] = value;
  }
  return out as T;
}

function cta(type: string | undefined, link: string | undefined): Record<string, unknown> | undefined {
  if (!type) return undefined;
  return link ? { type, value: { link } } : { type };
}

export function creativeKind(input: CreativeInput): CreativeKind {
  if (input.object_story_id) return "existing_post";
  if (input.carousel_items && input.carousel_items.length > 0) return "carousel";
  if (input.video_id) return "video";
  return "image";
}

/**
 * Returns the form fields for POST /act_x/adcreatives. Throws with an
 * actionable message when the combination cannot work.
 */
export function buildCreativeBody(input: CreativeInput): Record<string, string> {
  const kind = creativeKind(input);
  const body: Record<string, string> = { name: input.name };
  if (input.url_tags) body.url_tags = input.url_tags;

  if (kind === "existing_post") {
    if (input.carousel_items?.length || input.image_hash || input.video_id) {
      throw new Error(
        "object_story_id promotes an existing post as it is — do not combine it with image_hash, video_id or carousel_items"
      );
    }
    body.object_story_id = input.object_story_id as string;
    return body;
  }

  if (!input.page_id) throw new Error("page_id is required (the Facebook Page that owns the ad)");

  let spec: Record<string, unknown>;

  if (kind === "carousel") {
    const items = input.carousel_items as CarouselItem[];
    if (items.length < CAROUSEL_MIN_ITEMS || items.length > CAROUSEL_MAX_ITEMS) {
      throw new Error(`A carousel needs ${CAROUSEL_MIN_ITEMS}–${CAROUSEL_MAX_ITEMS} cards, got ${items.length}`);
    }
    if (!input.link) {
      throw new Error("A carousel needs a top-level `link` (used for the end card and as default for every card)");
    }
    if (input.image_hash || input.video_id) {
      throw new Error("For a carousel put images / videos into carousel_items, not into image_hash / video_id");
    }
    const children = items.map((item, index) => {
      if (!item.image_hash && !item.picture && !item.video_id) {
        throw new Error(`Carousel card ${index + 1} has no media — give image_hash, picture or video_id`);
      }
      const link = item.link ?? (input.link as string);
      return compact({
        link,
        image_hash: item.image_hash,
        picture: item.image_hash ? undefined : item.picture,
        video_id: item.video_id,
        name: item.name,
        description: item.description,
        call_to_action: cta(item.call_to_action ?? input.call_to_action, link),
      });
    });
    spec = {
      page_id: input.page_id,
      link_data: compact({
        link: input.link,
        message: input.message,
        child_attachments: children,
        multi_share_optimized: input.multi_share_optimized ?? false,
        multi_share_end_card: input.multi_share_end_card ?? false,
        call_to_action: cta(input.call_to_action, input.link),
      }),
    };
  } else if (kind === "video") {
    spec = {
      page_id: input.page_id,
      video_data: compact({
        video_id: input.video_id,
        image_hash: input.image_hash,
        image_url: input.image_hash ? undefined : input.thumbnail_url,
        title: input.link_title,
        message: input.message,
        link_description: input.link_description,
        call_to_action: cta(input.call_to_action, input.link),
      }),
    };
  } else {
    if (!input.image_hash) {
      throw new Error(
        "No media given. Provide image_hash (single image), video_id (video), carousel_items (carousel) " +
          "or object_story_id (existing post)."
      );
    }
    spec = {
      page_id: input.page_id,
      link_data: compact({
        image_hash: input.image_hash,
        link: input.link,
        message: input.message,
        name: input.link_title,
        description: input.link_description,
        call_to_action: cta(input.call_to_action, input.link),
      }),
    };
  }

  if (input.instagram_user_id) spec.instagram_user_id = input.instagram_user_id;
  body.object_story_spec = JSON.stringify(spec);
  return body;
}
