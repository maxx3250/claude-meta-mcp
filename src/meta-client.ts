/**
 * Thin wrapper around the Meta Graph API.
 *
 * Handles auth, base URL, and turns Graph API errors into useful messages
 * before they propagate up to MCP tool handlers.
 */

import axios, { AxiosError, AxiosInstance } from "axios";

export interface MetaErrorPayload {
  message: string;
  type?: string;
  code?: number;
  error_subcode?: number;
  error_user_title?: string;
  error_user_msg?: string;
  fbtrace_id?: string;
}

/** Human-readable one-liner that keeps Meta's explanatory fields (they are the useful part). */
export function describeMetaError(meta: MetaErrorPayload): string {
  const code = `${meta.code ?? "?"}${meta.error_subcode ? `/${meta.error_subcode}` : ""}`;
  let text = `Meta Graph API error ${code}: ${meta.message}`;
  if (meta.error_user_title) text += ` — ${meta.error_user_title}`;
  if (meta.error_user_msg && meta.error_user_msg !== meta.error_user_title) text += `: ${meta.error_user_msg}`;
  return text;
}

/** Parsed from Meta's `x-business-use-case-usage` response header. */
export interface MetaUsage {
  /** Minutes until Meta lets this ad account call again (0 = not blocked). */
  regainMinutes: number;
  /** e.g. "development_access" (tight budget) or "standard_access". */
  tier?: string;
  /** Highest of call_count / total_cputime / total_time, in percent of the budget. */
  usedPct?: number;
}

export function parseUsageHeader(raw: unknown): MetaUsage | undefined {
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    let usage: MetaUsage | undefined;
    for (const entries of Object.values(parsed)) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries as Record<string, unknown>[]) {
        const regain = Number(entry.estimated_time_to_regain_access ?? 0) || 0;
        const used = Math.max(
          Number(entry.call_count ?? 0) || 0,
          Number(entry.total_cputime ?? 0) || 0,
          Number(entry.total_time ?? 0) || 0
        );
        if (!usage || regain > usage.regainMinutes || used > (usage.usedPct ?? 0)) {
          usage = {
            regainMinutes: Math.max(regain, usage?.regainMinutes ?? 0),
            usedPct: Math.max(used, usage?.usedPct ?? 0),
            tier: typeof entry.ads_api_access_tier === "string" ? entry.ads_api_access_tier : usage?.tier,
          };
        }
      }
    }
    return usage;
  } catch {
    return undefined;
  }
}

export class MetaApiError extends Error {
  readonly httpStatus: number;
  readonly meta: MetaErrorPayload;
  readonly usage?: MetaUsage;
  constructor(httpStatus: number, meta: MetaErrorPayload, usage?: MetaUsage) {
    super(describeMetaError(meta) + describeUsage(meta, usage));
    this.name = "MetaApiError";
    this.httpStatus = httpStatus;
    this.meta = meta;
    this.usage = usage;
  }
}

const RATE_LIMIT_CODES = [4, 17, 32, 613];

function describeUsage(meta: MetaErrorPayload, usage: MetaUsage | undefined): string {
  if (!RATE_LIMIT_CODES.includes(meta.code ?? -1)) return "";
  const parts: string[] = [];
  if (usage?.regainMinutes) parts.push(`Meta estimates ${usage.regainMinutes} min until this ad account may call again`);
  if (usage?.tier === "development_access") {
    parts.push("the app is on Meta's development access tier, which allows roughly 20 writes per 5 minutes per ad account");
  }
  parts.push("nothing is broken — wait and repeat the call");
  return ` [rate limit: ${parts.join("; ")}]`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Meta's throttling family: 4 = app-level, 17 = ad-account-level ("User request
 * limit reached"), 32 = page-level, 613 = per-object edit limit (1 per 30 s).
 * All are transient — waiting out the window and retrying is the documented fix.
 */
export function isRateLimit(err: MetaApiError): boolean {
  return RATE_LIMIT_CODES.includes(err.meta.code ?? -1);
}

const RATE_LIMIT_RETRY_MS = 31_000;

/**
 * 613 is the per-object edit limit (1 edit / 30 s): waiting 31 s reliably
 * clears it, so try three times. The account-level limits (4 / 17 / 32) clear
 * on a minutes scale — one short retry, and none at all when Meta already
 * told us the wait is a minute or more (a tool call must not hang that long).
 */
export function maxAttempts(err: MetaApiError): number {
  if (err.meta.code === 613) return 3;
  if ((err.usage?.regainMinutes ?? 0) >= 1) return 1;
  return 2;
}

async function withRateLimitRetry<T>(path: string, fn: () => Promise<T>, wrap: (e: unknown) => Error): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      const wrapped = wrap(err);
      if (wrapped instanceof MetaApiError && isRateLimit(wrapped) && attempt < maxAttempts(wrapped)) {
        console.error(
          JSON.stringify({
            ts: new Date().toISOString(),
            level: "warn",
            msg: `Meta rate limit (${wrapped.meta.code}) hit, retrying after ${RATE_LIMIT_RETRY_MS / 1000}s`,
            path,
            attempt,
          })
        );
        await sleep(RATE_LIMIT_RETRY_MS);
        continue;
      }
      throw wrapped;
    }
  }
}

export class MetaClient {
  private readonly http: AxiosInstance;
  private readonly accessToken: string;

  constructor(accessToken: string, apiVersion: string) {
    this.accessToken = accessToken;
    this.http = axios.create({
      baseURL: `https://graph.facebook.com/${apiVersion}`,
      timeout: 30_000,
      headers: { "User-Agent": "claude-meta-mcp/0.7.0" },
    });
  }

  /**
   * GET a Graph API endpoint with the access_token appended automatically.
   */
  async get<T = unknown>(
    path: string,
    params: Record<string, string | number | boolean | undefined> = {}
  ): Promise<T> {
    const finalParams: Record<string, string | number | boolean> = {
      access_token: this.accessToken,
    };
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) finalParams[key] = value;
    }
    return withRateLimitRetry(
      path,
      async () => {
        const response = await this.http.get<T>(path, { params: finalParams });
        return response.data;
      },
      (e) => this.wrap(e)
    );
  }

  /**
   * POST to a Graph API endpoint. Body fields are sent as
   * application/x-www-form-urlencoded (Graph's native format).
   * Pass `access_token` in `params` to override the default token —
   * useful for Page tokens.
   */
  async post<T = unknown>(
    path: string,
    body: Record<string, string | number | boolean | undefined> = {},
    params: Record<string, string | number | boolean | undefined> = {}
  ): Promise<T> {
    const finalParams: Record<string, string | number | boolean> = {
      access_token: this.accessToken,
    };
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) finalParams[key] = value;
    }
    const finalBody = new URLSearchParams();
    for (const [key, value] of Object.entries(body)) {
      if (value !== undefined) finalBody.append(key, String(value));
    }
    // Meta throttles edits of the same ad object to 1 call per 30 s (error 613)
    // and bursts per ad account (error 17). A model doing two edits in a row
    // would otherwise fail on the second one, so wait out the window and retry.
    return withRateLimitRetry(
      path,
      async () => {
        const response = await this.http.post<T>(path, finalBody, {
          params: finalParams,
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
        });
        return response.data;
      },
      (e) => this.wrap(e)
    );
  }

  /**
   * POST a multipart/form-data request. Used for Ad Image uploads (small),
   * for unchunked video uploads, and for the start/finish phases of chunked
   * video uploads. The `parts` map can contain strings, numbers, booleans
   * (sent as form fields) or Blobs (sent as file parts).
   */
  async postMultipart<T = unknown>(
    path: string,
    parts: Record<string, string | number | boolean | Blob | undefined>,
    params: Record<string, string | number | boolean | undefined> = {}
  ): Promise<T> {
    const finalParams: Record<string, string | number | boolean> = {
      access_token: this.accessToken,
    };
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) finalParams[key] = value;
    }
    const form = new FormData();
    for (const [key, value] of Object.entries(parts)) {
      if (value === undefined) continue;
      if (value instanceof Blob) {
        form.append(key, value, (value as { name?: string }).name ?? "upload");
      } else {
        form.append(key, String(value));
      }
    }
    try {
      const response = await this.http.post<T>(path, form, {
        params: finalParams,
        // axios + Node 22 FormData: let axios pick the boundary
        headers: { "Content-Type": "multipart/form-data" },
        // Increase limits for video uploads
        maxBodyLength: 200 * 1024 * 1024,
        maxContentLength: 200 * 1024 * 1024,
      });
      return response.data;
    } catch (err) {
      throw this.wrap(err);
    }
  }

  /**
   * Fetch binary content from a URL into a Blob, or decode a base64 payload.
   * Tools accept either `url` or `data_base64` — this normalizes both.
   */
  async fetchAsBlob(input: { url?: string; data_base64?: string; mime?: string; filename?: string }): Promise<Blob> {
    if (input.url) {
      const res = await fetch(input.url);
      if (!res.ok) {
        throw new Error(`Failed to download asset (${res.status} ${res.statusText}) from ${input.url}`);
      }
      const buf = await res.arrayBuffer();
      const type = input.mime ?? res.headers.get("content-type") ?? "application/octet-stream";
      const blob = new Blob([buf], { type });
      Object.assign(blob, { name: input.filename ?? "upload.bin" });
      return blob;
    }
    if (input.data_base64) {
      const buf = Buffer.from(input.data_base64, "base64");
      const type = input.mime ?? "application/octet-stream";
      const blob = new Blob([buf], { type });
      Object.assign(blob, { name: input.filename ?? "upload.bin" });
      return blob;
    }
    throw new Error("Provide either `url` or `data_base64` for the asset");
  }

  /**
   * DELETE a Graph API resource. Returns Graph's `{ success: true }` payload.
   */
  async delete<T = unknown>(
    path: string,
    params: Record<string, string | number | boolean | undefined> = {}
  ): Promise<T> {
    const finalParams: Record<string, string | number | boolean> = {
      access_token: this.accessToken,
    };
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) finalParams[key] = value;
    }
    return withRateLimitRetry(
      path,
      async () => {
        const response = await this.http.delete<T>(path, { params: finalParams });
        return response.data;
      },
      (e) => this.wrap(e)
    );
  }

  /**
   * Fetch the Page Access Token for a Page the authenticated user manages.
   * Required for Page-scoped writes (creating posts, etc.).
   */
  async getPageAccessToken(pageId: string): Promise<string> {
    const result = await this.get<{ access_token?: string }>(`/${pageId}`, {
      fields: "access_token",
    });
    if (!result.access_token) {
      throw new Error(
        `No Page Access Token returned for page ${pageId}. ` +
          "Check that the System User has 'Manage Page' rights on this Page."
      );
    }
    return result.access_token;
  }

  /**
   * Convenience: list all pages of a paginated edge into a flat array.
   * Stops at `maxPages` to avoid runaway queries.
   */
  async listAll<T = unknown>(
    path: string,
    params: Record<string, string | number | boolean | undefined> = {},
    maxPages = 5
  ): Promise<T[]> {
    const all: T[] = [];
    let nextPath: string | null = path;
    let nextParams: Record<string, string | number | boolean | undefined> = {
      ...params,
    };
    let pages = 0;

    interface Page<U> {
      data: U[];
      paging?: { next?: string };
    }

    while (nextPath && pages < maxPages) {
      const page: Page<T> = await this.get<Page<T>>(nextPath, nextParams);
      if (Array.isArray(page.data)) all.push(...page.data);
      if (page.paging?.next) {
        // The "next" URL is absolute and includes query params + token.
        // Strip the base + token to feed back into our axios instance.
        const url: URL = new URL(page.paging.next);
        nextPath = url.pathname.replace(/^\/v\d+\.\d+/, "");
        const next: Record<string, string> = Object.fromEntries(
          url.searchParams
        );
        delete next.access_token;
        nextParams = next;
      } else {
        nextPath = null;
      }
      pages += 1;
    }
    return all;
  }

  private wrap(err: unknown): Error {
    if (err instanceof AxiosError && err.response?.data?.error) {
      const meta = err.response.data.error as MetaErrorPayload;
      const usage = parseUsageHeader(err.response.headers?.["x-business-use-case-usage"]);
      return new MetaApiError(err.response.status, meta, usage);
    }
    if (err instanceof AxiosError) {
      return new Error(`Network error calling Meta Graph API: ${err.message}`);
    }
    return err as Error;
  }
}
