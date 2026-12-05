# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.7.0] — 2026-12-05

A model can now run a campaign end to end: build carousels, duplicate what works, create the audiences it needs — and it is told so.

### Added — creatives
- `create_ad_creative` builds four kinds: **carousel** (`carousel_items`, 2–10 cards, each with `image_hash` or `picture` URL, `name`, `description`, `link`, optional `call_to_action`; `multi_share_optimized` / `multi_share_end_card` default to off so the given order is kept), single image, video (`thumbnail_url` or `image_hash` as thumbnail), and **existing post** (`object_story_id`). New: `url_tags`.
- `get_ad_creative` and `get_ad` read tools (carousel cards, video, existing-post reference, review feedback, preview link).

### Added — duplication
- `duplicate_campaign`, `duplicate_adset`, `duplicate_ad` on Meta's `/copies` edges. Copies are always `PAUSED`; the source is not modified; Meta copies the creative along with each ad (new creative id, identical content), so carousels come along unchanged.
- Up to 3 children are copied with Meta's native `deep_copy` in one call; larger structures are copied step by step (container, then each child). When Meta's rate limit interrupts, the tool stops and returns `complete: false` with `not_copied_*` lists and the next step, instead of failing.

### Added — audiences
- `create_website_audience` (all visitors, event or URL filter, optional exclusion group), `create_engagement_audience` (Page or Instagram), `create_lookalike_audience` (countries, ratio, bands via `starting_ratio`), `update_custom_audience`, `delete_custom_audience`.
- `delete_custom_audience` reads the account's ACTIVE ad sets first and refuses when one of them includes or excludes the audience, unless `confirm_in_use: true`.
- Rule payloads mirror what Meta stores for audiences created in Ads Manager (verified against a live account). Customer-list audiences are deliberately not supported (personal data would pass through the chat).

### Added — guidance for the model
- MCP `instructions` at initialize (`src/instructions.ts`): what the connector can do, the standard workflows, and what Meta's API does not allow — above all that unpublished Ads Manager drafts are invisible.

### Changed
- Rate limits: the `x-business-use-case-usage` header is parsed; rate-limit errors now say how long Meta wants the caller to wait and that nothing is broken. The per-object edit limit (613) is still retried; account-level limits get one short retry and none when Meta announces a wait of a minute or more.
- `create_ad_creative`: `page_id` and `message` are optional in the schema (validated per kind); `call_to_action` accepts any Meta CTA type.

### Learned from the live test (documented in tool descriptions)
- Duplicating an ad makes Meta copy its creative too (new creative id, same content).
- A creative cannot be deleted while any ad references it — deleted ads included. `delete_ad_creative` says so.
- Meta's ad image hash is not the file's MD5; catalog `image_url`s can be stale (404) and then fail in `upload_ad_image` with a clear download error.

### Fixed
- `create_ad_creative` sent the deprecated `instagram_actor_id`; it now sends `instagram_user_id`, the field current creatives carry.

### Tool count
- v0.6.0: 57 tools
- **v0.7.0: 67 tools** (+3 duplicate, +5 audience writes, +2 reads)

## [0.6.0] — 2026-10-04

Files finally get into the connector: from a ChatGPT attachment, from a built-in upload page, or from a URL — and out again as stable public asset URLs.

### Added
- **ChatGPT file hand-over**: `upload_ad_image`, `upload_ad_video` and `create_instagram_post` declare `_meta["openai/fileParams"] = ["file"]` and accept a `file` object (`download_url`, `file_id`, optional `mime_type`, `file_name`). The connector downloads the bytes itself; other clients see an optional parameter.
- **Asset store** (`src/lib/assets.ts`, enabled by `UPLOAD_DIR`): files are stored as `<128-bit-random-id>.<ext>` and served immutably at `PUBLIC_URL/assets/…`; metadata lives in a private `.meta/` sidecar directory the static server refuses to serve. Only `image/*` and `video/*`.
- **Upload page** `GET /upload` (drag & drop, `de`/`en` via `UPLOAD_PAGE_LANG`), `PUT /upload` (raw body, `X-File-Name`), `GET /upload/list`. Served only over loopback — the reverse proxy authenticates (nginx `auth_basic`), see `docs/DEPLOYMENT.md` §9.
- **`list_assets`** read tool: recent uploads with public URLs, so "use the image I just uploaded" works.
- Upload tools return `asset_url` / `asset_id` for files that did not come from a public URL (ChatGPT file, base64), so the same file can be posted to Instagram.
- `HOST` env to bind to `127.0.0.1` behind a local proxy; `/health` reports `asset_store`.

### Changed
- `upload_ad_image` / `upload_ad_video`: `source` is now optional (one of `source` or `file` is required; a missing one gives an actionable error pointing at the upload page).
- Unit tests for the asset store and the ChatGPT file schema.

### Tool count
- v0.5.0: 56 tools
- **v0.6.0: 57 tools** (+ `list_assets`)

## [0.5.0] — 2026-09-13

Ad sets become fully steerable from a conversation, with a safety layer in front of everything that moves money.

### Added — Ad set targeting & conversion setup
- Shared targeting schema (`src/lib/targeting.ts`) for `create_adset`, `update_adset`, `estimate_audience`: geo incl. `excluded_geo_locations`, age, gender, `locales`, interests, behaviors, `custom_audiences`, `excluded_custom_audiences`, `publisher_platforms` + `facebook_positions` / `instagram_positions` / `messenger_positions` / `audience_network_positions`, `device_platforms`, `targeting_automation.advantage_audience`, `flexible_spec`, `exclusions`. Unknown keys pass through.
- `update_adset` now updates targeting as a **merge** (read-modify-write, because Meta replaces the whole spec): `targeting` patches, `targeting_unset` removes keys (dotted paths), `targeting_mode: "replace"` overwrites. Response carries `targeting_before`, `targeting_after`, `targeting_changed_keys`. Also: bid strategy / bid amount, attribution spec, schedule, EU DSA fields.
- `create_adset`: `promoted_object` (pixel + `custom_event_type`), `bid_strategy`, `bid_amount_cents`, `attribution_spec`, `destination_type`, `dsa_beneficiary` / `dsa_payor`; `optimization_goal` and `billing_event` accept any Meta value.
- `create_campaign`: `is_adset_budget_sharing_enabled` (Meta rejects budget-less campaigns without it — this was silently broken before), `bid_strategy`.

### Added — read tools (6)
- `get_adset` — full configuration incl. `promoted_object`, attribution, learning phase
- `estimate_audience` — `/act_x/delivery_estimate` for a targeting spec
- `list_custom_audiences`, `get_custom_audience`
- `list_pixels`, `get_pixel_events` (aggregated `/pixel/stats` per event over N days)

### Added — safety layer
- `set_campaign_status`, `set_adset_status`, `set_ad_status` are the only tools that can activate anything.
- Creates are always `PAUSED` (`status` parameter removed from `create_campaign` / `create_adset` / `create_ad`).
- Budget raises on `update_campaign` / `update_adset` require `confirm_budget_increase: true`; lowering does not.
- Optional hard caps `MAX_DAILY_BUDGET_CENTS` / `MAX_LIFETIME_BUDGET_CENTS`, enforced on create and update.
- MCP tool annotations on all 56 tools (`readOnlyHint` for reads, `destructiveHint` for deletes).

### Changed
- Meta client retries once/twice after rate-limit errors 4 / 17 / 32 / 613 (31 s wait) instead of failing the tool call.
- Graph error messages now include Meta's `error_user_title` / `error_user_msg` and subcode.
- Default `META_API_VERSION` is `v26.0`.
- Unit tests (`npm test`, node:test via tsx) for the targeting merge and budget guards; CI runs them.

### Breaking
- `status` removed from `update_campaign`, `update_adset`, `update_ad` and from all `create_*` tools → use `set_*_status`.
- `update_adset` no longer accepts `optimization_goal`, `billing_event`, `promoted_object`: Meta rejects changes to these on an existing ad set ("create a new ad set instead"), verified live.

### Tool count
- v0.4.0: 47 tools
- **v0.5.0: 56 tools** (+6 reads, +3 status)

## [0.4.0] — 2026-05-11

Added read-only Product Catalog tools (catalog discovery, feeds, products, diagnostics) — Phase 1 of the Catalog Management roadmap.

### Added — Product Catalogs
- 6 new read-only tools:
  - `list_businesses` — Business Manager discovery via dedup over `/me/adaccounts` and `/me/accounts` (System User tokens get empty `/me/businesses`)
  - `list_product_catalogs` — `/{business_id}/owned_product_catalogs`
  - `get_product_catalog` — single catalog details with business edge
  - `list_product_feeds` — feeds attached to a catalog with `latest_upload` summary
  - `list_catalog_products` — paginated product listing with availability/condition filters
  - `get_catalog_diagnostics` — `/{catalog_id}/diagnostics`; falls back to latest feed-upload error reports when /diagnostics is empty

### Required scopes (additional)
- `catalog_management` — required for all six Catalog tools

In the Meta Developer App, add the Use Case:
- "Produkte mit Catalog API verwalten" (Manage products with Catalog API)

Plus the System User needs explicit asset access to each Catalog in Business Manager → Settings → System Users → `claude-mcp` → Add Assets → **Catalogs**.

### Changed
- `docs/META_APP_SETUP.md`: catalog_management added to required scopes, removed from "deliberately not requested" list.

### Tool count
- v0.3.0: 41 tools
- **v0.4.0: 47 tools** (+6 catalog reads)

### Roadmap (v0.5)
- Phase 1b — Catalog writes: `create_product_catalog`, `create_product_feed`, `update_product_feed_schedule`
- Phase 2 — Signal Diagnostics (Pixel + CAPI health, read-only)

### Breaking
- None. All additive.

## [0.3.0] — 2026-05-06

Added write tools for Meta Ads (campaign/ad set/ad CRUD + asset uploads + creatives) and full Instagram Business account support (publishing, comments, insights).

### Added — Ads write
- 5 asset upload tools: `upload_ad_image`, `list_ad_images`, `upload_ad_video`, `get_video_processing_status`, `list_ad_videos`
- 9 Ads-side write tools: `create_campaign`, `update_campaign`, `delete_campaign`, `create_adset`, `update_adset`, `delete_adset`, `create_ad`, `update_ad`, `delete_ad`
- 2 ad creative tools: `create_ad_creative`, `delete_ad_creative`
- 1 QA tool: `preview_ad` (renders an ad preview HTML for any placement)
- All write tools default to `status: PAUSED` for safety — explicit `ACTIVE` is required to launch ads

### Added — Instagram Business
- 11 Instagram tools:
  - Discovery: `list_instagram_accounts`
  - Read: `list_instagram_posts`, `get_instagram_insights`, `get_instagram_post_insights`
  - Publish: `create_instagram_post` (image/video/reel/story), `create_instagram_carousel`, `delete_instagram_media`
  - Comments: `list_instagram_comments`, `reply_instagram_comment`, `delete_instagram_comment`, `hide_instagram_comment`
- Container-publish 2-phase flow with automatic FINISHED-polling for video/reel processing (up to 90s)

### Added — Client
- `MetaClient.postMultipart()` for multipart/form-data uploads (uses Node 22 native `FormData`/`Blob`)
- `MetaClient.fetchAsBlob()` helper — accepts URL or base64 input, normalizes to Blob

### Required scopes (System User token)
The new tools require these additions to your existing v0.2 scopes:
- `ads_management` (was: `ads_read` only)
- `instagram_basic`, `instagram_content_publish`, `instagram_manage_comments`, `instagram_manage_insights`

In the Meta Developer App, add the following Use Cases:
- "Werbeanzeigen mit Marketing API erstellen und verwalten" (Create and manage ads)
- "Messaging und Content auf Instagram verwalten" (Manage messaging and content on Instagram)

For own ad accounts and own IG Business accounts, **no App Review is required** (Standard Access). Advanced Access (App Review + Business Verification) is only needed when other businesses' accounts are managed via this connector.

### Breaking
- None. Existing v0.2 tools continue to work unchanged. New tools are additive.

## [0.2.0] — 2026-05-06

Added Facebook Pages support and switched the recommended token type to System User tokens.

### Added
- 5 new tools for Facebook Pages:
  - `list_pages` (read) — Pages the authenticated System User manages
  - `list_page_posts` (read) — recent posts on a Page
  - `get_page_insights` (read) — Page-level metrics with 2026-valid metric names
  - `create_page_post` (**write**) — publish a new post (text + optional link)
  - `delete_page_post` (**destructive**) — remove a post from a Page
- `MetaClient.post()` and `MetaClient.delete()` for write operations
- `MetaClient.getPageAccessToken()` helper — Page tokens are needed for any Page-scoped write

### Changed
- README + setup docs now recommend Meta System User tokens (never expire) over user access tokens (60-day rotation)
- v0.2 still single-tenant — same `META_ACCESS_TOKEN` + `AUTH_TOKEN` model as v0.1
- Connector is no longer fully read-only. Two write tools require `pages_manage_posts` scope; if you only want read access, remove that scope from the System User and the write tools will fail with 403

### Notes
- `read_insights`, `pages_manage_metadata`, `pages_read_user_content` are *not* required by the current toolset. The 2026 Page Insights metric names changed: `page_impressions` and `page_fans` were deprecated. New defaults: `page_impressions_unique`, `page_post_engagements`, `page_follows`, `page_views_total`.

## [0.1.0] — 2026-05-05

Initial single-tenant alpha release.

### Added
- MCP Streamable HTTP server at `POST /mcp`
- Liveness probe at `GET /health`
- Bearer token auth middleware (single shared secret via `AUTH_TOKEN`)
- Meta Graph API client (axios, v22.0) with pagination helper and structured error wrapping
- 8 read-only tools:
  - `list_ad_accounts`, `get_ad_account`
  - `list_campaigns`, `get_campaign`
  - `list_adsets`, `list_ads`
  - `get_insights` (account / campaign / ad set / ad level, date presets + custom ranges + breakdowns)
  - `list_creatives`
- pm2 example config (`ecosystem.config.cjs`)
- Documentation: `README.md`, `docs/ARCHITECTURE.md`, `docs/DEPLOYMENT.md`, `docs/META_APP_SETUP.md`

### Known limitations
- Single-tenant only — one Meta token, one shared bearer secret.
- No OAuth flow on either side. v0.2 will add OAuth 2.1 + DCR for the Claude side; v0.3 will add Meta OAuth user flow.
- No persistence layer. The Meta token must be refreshed manually every ~60 days.
- No caching. Every tool call hits Graph API directly.
