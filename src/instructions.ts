/**
 * Server-level instructions sent to the MCP client at initialize.
 *
 * Clients show a model only the tool list; without this text a model
 * under-reports what it can do and sends the user back to Ads Manager.
 * ChatGPT reads roughly the first 512 characters most reliably — the first
 * paragraph is therefore self-contained.
 */
export const SERVER_INSTRUCTIONS = [
  "Meta Ads connector. You can build and change complete campaigns here: campaigns, ad sets (full targeting), " +
    "ads, creatives (single image, video, CAROUSEL, existing post), duplicate campaigns / ad sets / ads, and create " +
    "website, engagement and lookalike audiences. Everything is created PAUSED; only set_campaign_status / " +
    "set_adset_status / set_ad_status can switch something on — call them only after the user explicitly agreed. " +
    "Not possible: unpublished Ads Manager drafts are invisible to Meta's API.",
  "",
  "Drafts: a campaign that only exists as an unpublished draft in the user's Ads Manager cannot be read or edited. " +
    "Two ways out — (a) the user publishes the draft switched OFF (nothing is spent, it then appears in list_campaigns), " +
    "or (b) build the structure here with create_campaign → create_adset → create_ad_creative → create_ad.",
  "",
  "Carousel ad: upload each image with upload_ad_image (source.url from list_assets, or an attached file) → " +
    "create_ad_creative with carousel_items (2–10 cards) → create_ad. Inspect an existing carousel with get_ad_creative.",
  "",
  "Duplicate: duplicate_adset copies an ad set with all its ads and creatives (carousels included); then adjust the " +
    "copy with update_adset (targeting is merged, e.g. only AT, or excluded_custom_audiences). duplicate_campaign and " +
    "duplicate_ad work the same way. Copies are PAUSED, the original is untouched.",
  "",
  "Audiences: list_custom_audiences / get_custom_audience to look up, create_website_audience (e.g. buyers 180 days, " +
    "visitors without purchase), create_engagement_audience, create_lookalike_audience to create, then reference the " +
    "ids in targeting.custom_audiences / targeting.excluded_custom_audiences. Customer-list uploads are not supported " +
    "here on purpose (personal data) — the user uploads those in Ads Manager.",
  "",
  "Fixed by Meta after an ad set exists: pixel, conversion event and optimization goal — create a new ad set " +
    "(or duplicate and recreate) to change them.",
  "",
  "Safety: raising a budget needs confirm_budget_increase=true after the user agreed. Deletes are final. " +
    "Before and after a change, read the object (get_adset, get_ad, get_campaign) and show the user what changed.",
  "",
  "Rate limits: Meta allows roughly 20 writes per 5 minutes per ad account for this app, and one edit per object " +
    "per 30 seconds. The connector waits out short limits itself. On a rate-limit error nothing is broken: tell the " +
    "user, wait a few minutes, continue where the result says.",
].join("\n");
