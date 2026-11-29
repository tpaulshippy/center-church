import { feedError } from "./feed.js";
import { cleanText } from "./text.js";

export const BANNER_API_TTL = 120;
export const BANNER_ERROR_TTL = 30;

const PCO_ORIGIN = "https://api.planningcenteronline.com";
const ANNOUNCEMENTS_URL =
  PCO_ORIGIN + "/publishing/v2/announcements?filter=active&order=position&per_page=20";

function isHttpUrl(s) {
  return typeof s === "string" && /^https?:\/\//i.test(s.trim());
}

function findLink(attrs) {
  // Only known link keys: never fall back to a blind scan of every
  // attribute, which mistook an image-only announcement's image
  // URL for a link. PCO's `link` field is often a RELATIVE path
  // (e.g. "/registrations/events/123"), so the canonical absolute
  // public URL is `church_center_url` — check it first.
  const preferred = ["church_center_url", "link", "url", "button_url", "cta_url", "action_url"];
  for (const k of preferred) {
    if (isHttpUrl(attrs[k])) return attrs[k].trim();
  }
  return "";
}

function findImage(attrs) {
  // PCO's `image` is a File object ({ attributes: { variants: { original:
  // "https://..." } } }), not a bare string — so traverse into it.
  // Still returns "" when nothing usable is found.
  const keys = ["image", "image_url", "thumbnail", "thumbnail_url", "cover", "cover_url", "artwork", "artwork_url"];
  const nested = ["url", "original", "original_url", "large", "large_url", "medium", "medium_url", "src", "file_url"];
  for (const k of keys) {
    const v = attrs[k];
    if (isHttpUrl(v)) return v.trim();
    if (v && typeof v === "object") {
      const inner = (v.attributes && typeof v.attributes === "object") ? v.attributes : v;
      const variants = (inner.variants && typeof inner.variants === "object") ? inner.variants : null;
      if (variants) {
        for (const uv of Object.values(variants)) {
          if (isHttpUrl(uv)) return uv.trim();
        }
      }
      for (const nk of nested) {
        if (isHttpUrl(inner[nk])) return inner[nk].trim();
      }
    }
  }
  return "";
}

function isActiveItem(item, now) {
  const attrs = (item && item.attributes) || {};
  const status = attrs.status;
  if (typeof status === "string" && status.trim() !== "") {
    const s = status.trim().toLowerCase();
    if (/(^|[^a-z])(active|published|live|visible)([^a-z]|$)/.test(s)) {
      // fall through to date checks
    } else if (/(draft|archiv|inactive|hidden|expired|disabled)/.test(s)) {
      return false;
    } else {
      // Unknown status string: only treat as active if featured.
      if (attrs.featured !== true) return false;
    }
  }
  const showAt = attrs.show_at || attrs.showAt || attrs.starts_at;
  const hideAt = attrs.hide_at || attrs.hideAt || attrs.expires_at || attrs.ends_at;
  if (showAt) {
    const t = Date.parse(showAt);
    if (!Number.isNaN(t) && t > now) return false;
  }
  if (hideAt) {
    const t = Date.parse(hideAt);
    if (!Number.isNaN(t) && t < now) return false;
  }
  return true;
}

function mapBanner(item) {
  const attrs = (item && item.attributes) || {};
  const title = cleanText(attrs.title || attrs.name || "");
  const summary = cleanText(attrs.summary || attrs.description || "");
  let text = title;
  if (title && summary) text = title + " — " + summary;
  else if (!title && summary) text = summary;
  text = text.trim();
  if (text.length > 200) {
    const head = text.slice(0, 199);
    const space = head.lastIndexOf(" ");
    text = (space > 0 ? head.slice(0, space) : head).trimEnd() + "…";
  }
  const link = findLink(attrs);
  const image = findImage(attrs);
  if (!text && !link && !image) return null;
  return { text, link, image };
}

export async function handleBanner(request, env, ctx) {
  try {
    const id = env.PLANNING_CENTER_CLIENT_ID;
    const secret = env.PLANNING_CENTER_SECRET;
    if (!id || !secret) throw new Error("banner credentials not configured");
    const cache = caches.default;
    const key = new Request(new URL("/api/banner-feed", request.url).toString(), request);
    const cached = await cache.match(key);
    let updated;
    let banner;
    let hasCache = false;
    let cachedError = false;
    if (cached) {
      const data = await cached.json();
      if (data && data.error === true && data.banner === null) {
        updated = data.updated;
        banner = null;
        hasCache = true;
        cachedError = true;
      } else if (data && (data.banner === null || (data.banner && typeof data.banner === "object"))) {
        updated = data.updated;
        banner = data.banner;
        hasCache = true;
      }
    }
    if (!hasCache) {
      const headers = {
        "Authorization": "Basic " + btoa(id + ":" + secret),
        "Accept": "application/json",
        "User-Agent": "CenterChurchSite/1.0 (+https://centergilbert.com)",
      };
      let currentUrl = ANNOUNCEMENTS_URL;
      const allData = [];
      try {
        for (let page = 0; page < 10; page++) {
          const apiRes = await fetch(currentUrl, { headers });
          if (!apiRes.ok) throw new Error("banner status " + apiRes.status);
          const payload = await apiRes.json();
          for (const item of (payload && payload.data) || []) allData.push(item);
          const next = payload && payload.links && payload.links.next;
          if (!next) break;
          // Never send our Basic credential to another host: only follow
          // same-origin pagination links.
          const resolved = new URL(next, currentUrl);
          if (resolved.origin !== PCO_ORIGIN) break;
          currentUrl = resolved.toString();
        }
      } catch (err) {
        // Cache failures briefly so an outage doesn't fan out upstream
        // per page view. Missing-credential config errors stay uncached
        // (thrown above, before the cache) so a fresh deploy picks up
        // newly-set secrets immediately.
        const failedAt = new Date().toISOString();
        const failRes = new Response(JSON.stringify({ banner: null, error: true, updated: failedAt }), {
          headers: {
            "content-type": "application/json;charset=UTF-8",
            "cache-control": "public, max-age=0, s-maxage=" + BANNER_ERROR_TTL,
          },
        });
        const failPut = cache.put(key, failRes.clone());
        if (ctx && ctx.waitUntil) ctx.waitUntil(failPut);
        else await failPut;
        const errRes = feedError(err, "Banner");
        errRes.headers.set("cache-control", "public, max-age=0, s-maxage=" + BANNER_ERROR_TTL);
        return errRes;
      }
      const now = Date.now();
      const active = allData.filter((item) => {
        const attrs = (item && item.attributes) || {};
        if (attrs.featured === true) return true;
        return isActiveItem(item, now);
      });
      let picked = active.find((item) => item && item.attributes && item.attributes.featured === true);
      if (!picked) picked = active[0] || null;
      banner = picked ? mapBanner(picked) : null;
      updated = new Date().toISOString();
      const toCache = { updated, banner };
      const cacheRes = new Response(JSON.stringify(toCache), {
        headers: {
          "content-type": "application/json;charset=UTF-8",
          "cache-control": "public, max-age=60, s-maxage=" + BANNER_API_TTL,
        },
      });
      const put = cache.put(key, cacheRes.clone());
      if (ctx && ctx.waitUntil) ctx.waitUntil(put);
      else await put;
    }
    if (cachedError) {
      const errRes = feedError(new Error("cached banner error"), "Banner");
      errRes.headers.set("cache-control", "public, max-age=0, s-maxage=" + BANNER_ERROR_TTL);
      return errRes;
    }
    return new Response(JSON.stringify({ banner, updated }), {
      headers: {
        "content-type": "application/json;charset=UTF-8",
        "cache-control": "public, max-age=60, s-maxage=" + BANNER_API_TTL,
      },
    });
  } catch (err) {
    return feedError(err, "Banner");
  }
}
