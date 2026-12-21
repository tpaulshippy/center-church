import { SPEAKER_MAP, SPEAKER_NAMES } from "../speakers.js";
import { cleanText, cleanRichText, directAudio, linkifyHtml } from "./text.js";
import { seriesKeyOf } from "./series.js";

// hub.centergilbert.com/media/podcast/30626/feed.rss 301s to this Anchor
// URL; fetch it directly so the Authorization cache-buster in getFeed is
// not stripped on the cross-origin redirect (Workers strips it by default
// for compatibility_date >= 2025-09-01).
export const SERMON_FEED_URL = "https://anchor.fm/s/119cbef70/podcast/rss";
export const PODCAST_FEED_URL = "https://anchor.fm/s/e750e370/podcast/rss";
// Classes podcast (Center Church | Classes); its episode GUIDs match the hub-feed copies.
export const CLASS_FEED_URL = "https://anchor.fm/s/11b69e79c/podcast/rss";
export const SERMON_API_TTL = 300; // seconds to cache the parsed feed; short so newly published sermons show up within minutes
export const CALENDAR_API_TTL = 300;

// Class episodes are identified by title prefix; this guards both sides —
// sermons exclude class copies still in the hub feed, and the classes
// include predicate is a safety net over the classes feed.
export function isClassTitle(title) {
  return /^(Sunday School Class|Core Studies|Core Study):\s/.test(String(title || "").trim());
}

export function parseFeed(xml) {
  const items = [];
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
  for (const b of blocks) {
    const get = (re) => {
      const m = b.match(re);
      return m ? cleanText(m[1]) : "";
    };
    const enclosure = directAudio((b.match(/<enclosure[^>]*url="([^"]+)"/i) || [])[1] || "");
    const guid = get(/<guid[^>]*>([\s\S]*?)<\/guid>/i);
    const image = (b.match(/<itunes:image[^>]*href="([^"]+)"/i) || [])[1] || "";
    const duration = get(/<itunes:duration>([\s\S]*?)<\/itunes:duration>/i);
    const rawDesc = (b.match(/<(?:itunes:summary|description)>([\s\S]*?)<\/(?:itunes:summary|description)>/i) || [])[1] || "";
    // Speaker convention for Spotify episodes: end the description with
    // "Speaker: Full Name" on its own line (see PUBLISHING.md) so it stays
    // out of the preview on Spotify/Apple Podcasts. The line is stripped
    // from the displayed description below. The match is intentionally
    // position-independent so legacy episodes with the line on top keep
    // working.
    const richDesc = cleanRichText(rawDesc);
    const tagMatch = richDesc.match(/^\s*Speaker\s*:\s*(.+?)\s*$/im);
    const tagSpeaker = tagMatch ? tagMatch[1].split("|")[0].replace(/\s+/g, " ").trim() : "";
    const flatDesc = cleanText(rawDesc);
    const proseSpeaker =
      SPEAKER_NAMES.find((n) => new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(flatDesc)) || "";
    // Editors (Spotify for Creators) sometimes save the whole description as
    // one <p>, so the "Speaker:" tag lands mid-sentence at the end instead of
    // on its own line. Strip that trailing tag too, otherwise it reads as
    // "...class notes: <url>Speaker: Jim Hubek".
    let descBody = richDesc;
    if (!tagMatch) {
      const inline = descBody.match(/\s*(?:^|\s)Speaker\s*:\s*[^.\n]{2,60}\s*$/i);
      if (inline && inline.index !== undefined && descBody.length - inline.index < 90) {
        descBody = descBody.slice(0, inline.index);
      }
    }
    const shownDesc = descBody
      .split("\n")
      .filter((line) => !/^\s*Speaker\s*:/i.test(line))
      .join("\n")
      .trim();
    const pubRaw = get(/<pubDate>([\s\S]*?)<\/pubDate>/i);
    const time = Date.parse(pubRaw);
    // Nucleus carried per-episode <itunes:author>; Spotify/Anchor does not.
    // Chain: feed tag -> "Speaker:" line -> known name in prose -> backfill map.
    const speaker =
      get(/<itunes:author>([\s\S]*?)<\/itunes:author>/i) || tagSpeaker || proseSpeaker || SPEAKER_MAP[guid] || "";
    items.push({
      title: get(/<title>([\s\S]*?)<\/title>/i),
      speaker,
      guid,
      description: shownDesc,
      description_html: linkifyHtml(shownDesc),
      link: get(/<link>([\s\S]*?)<\/link>/i),
      audio: enclosure.trim(),
      image: image.trim(),
      duration: duration.trim(),
      date: isNaN(time) ? null : new Date(time).toISOString(),
    });
  }
  return items.filter((it) => it.title);
}

// Fetches and parses a podcast feed, cached for SERMON_API_TTL so a newly
// published episode shows up within minutes. Shared by the spotlight
// (/api/sermons, /api/podcast) and the archive search handlers.
export async function getFeed(request, ctx, feedUrl, cachePath) {
  const cache = caches.default;
  // "-v3": flush parsed entries cached from the pre-fix feed fetch below.
  const key = new Request(new URL(cachePath + "-v3", request.url).toString(), request);
  const cached = await cache.match(key);
  if (cached) {
    const data = await cached.json();
    if (data && data.items && data.items.length) return data;
  }
  // Anchor sits behind Fastly Varnish with s-maxage≈1 week on the RSS, so a
  // POP can hand back a week-old feed and edits made in Spotify for
  // Creators (dates, descriptions, new episodes) never show up. The
  // ?cb= bucket rotation alone does not fix this: Fastly's cache key
  // ignores the query string (Age is unchanged across ?cb= values), but
  // the response Varies on Authorization — so a dummy bearer token varies
  // the Fastly key and forces a miss straight to origin, which ignores
  // it on the public RSS. The token is not a credential. Use a fresh
  // nonce per fetch (not just per TTL bucket): a bucket-only value can
  // still hit a Cloudflare subrequest-cache entry stored earlier in the
  // same bucket. Fetches are rare (only on parsed-cache misses, which
  // the Cache API above bounds to SERMON_API_TTL per colo), so bypassing
  // every shared cache per fetch is cheap. Freshness then depends only
  // on our own TTL, never on a stale POP copy. (2026-12-20: Matthew
  // 1:18–25 was first upstream for 7h while /api/sermons served the
  // pre-publish cache.)
  const fetchFeed = (withAuth) => {
    const nonce =
      Math.floor(Date.now() / (SERMON_API_TTL * 1000)) +
      "-" +
      Date.now().toString(36) +
      "-" +
      Math.random().toString(36).slice(2, 8);
    const headers = { "user-agent": "CenterChurchSite/1.0 (+https://centergilbert.com)" };
    if (withAuth) headers.authorization = "Bearer centerchurch-feed-cache-" + nonce;
    const bust = (feedUrl.includes("?") ? "&" : "?") + "cb=" + nonce;
    return fetch(feedUrl + bust, {
      headers,
      cf: { cacheTtl: SERMON_API_TTL, cacheEverything: true },
    });
  };
  let rssRes = await fetchFeed(true);
  if (!rssRes.ok) {
    // Fall back unauthenticated in case Anchor ever rejects unknown
    // credentials on the public RSS.
    rssRes = await fetchFeed(false);
  }
  if (!rssRes.ok) throw new Error("feed status " + rssRes.status);
  const items = parseFeed(await rssRes.text());
  if (!items.length) throw new Error("empty feed");
  const data = { updated: new Date().toISOString(), items };
  const res = new Response(JSON.stringify(data), {
    headers: {
      "content-type": "application/json;charset=UTF-8",
      "cache-control": "public, max-age=60, s-maxage=" + SERMON_API_TTL,
    },
  });
  const put = cache.put(key, res.clone());
  if (ctx && ctx.waitUntil) ctx.waitUntil(put);
  else await put;
  return data;
}

export function feedError(err, label) {
  return new Response(JSON.stringify({ error: label + " feed unavailable", detail: String(err && err.message || err) }), {
    status: 502,
    headers: { "content-type": "application/json;charset=UTF-8", "cache-control": "no-store" },
  });
}

export function monthLabel(id) {
  const m = String(id || "").match(/^(\d{4})-(\d{2})$/);
  if (!m) return id;
  try {
    return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" })
      .format(new Date(Date.UTC(+m[1], +m[2] - 1, 1)));
  } catch (e) {
    return id;
  }
}

// Filter dropdown contents, computed over the full feed so the lists stay
// complete: distinct speakers (A–Z), series grouped like detectSeries
// (most recent first), and months present in the feed (newest first).
export function buildFacets(items, seriesOf = seriesKeyOf) {
  const speakers = new Map();
  const series = new Map();
  const months = new Map();
  items.forEach((it, idx) => {
    if (it.speaker) {
      const e = speakers.get(it.speaker) || { name: it.speaker, count: 0 };
      e.count += 1;
      speakers.set(it.speaker, e);
    }
    const k = seriesOf(it.title);
    if (k) {
      const id = k.kind + ":" + k.name.toLowerCase();
      const e = series.get(id) || { name: k.name, kind: k.kind, count: 0, last: idx };
      e.count += 1;
      e.last = Math.min(e.last, idx);
      series.set(id, e);
    }
    if (it.date && /^\d{4}-\d{2}/.test(it.date)) {
      const id = it.date.slice(0, 7);
      const e = months.get(id) || { id, label: monthLabel(id), count: 0 };
      e.count += 1;
      months.set(id, e);
    }
  });
  return {
    speakers: [...speakers.values()].sort((a, b) => a.name.localeCompare(b.name)),
    series: [...series.values()]
      .sort((a, b) => a.last - b.last)
      .filter((e) => e.count >= 2)
      .map((e) => ({ name: e.name, kind: e.kind, count: e.count })),
    months: [...months.values()].sort((a, b) => (a.id < b.id ? 1 : -1)),
  };
}

// Paginated, searchable, filterable archive over a full feed. q matches
// title, speaker, and description; speaker/series/month narrow it further
// (all combined with AND). Empty values browse everything, newest first.
export async function handleFeedSearch(request, ctx, feedUrl, cachePath, label, include, seriesOf = seriesKeyOf) {
  try {
    const url = new URL(request.url);
    const qRaw = (url.searchParams.get("q") || "").trim().slice(0, 60);
    const q = qRaw.toLowerCase();
    const speakerRaw = (url.searchParams.get("speaker") || "").trim().slice(0, 60);
    const seriesRaw = (url.searchParams.get("series") || "").trim().slice(0, 60);
    const monthParam = (url.searchParams.get("month") || "").trim();
    const month = /^\d{4}-\d{2}$/.test(monthParam) ? monthParam : "";
    const per = Math.min(50, Math.max(5, parseInt(url.searchParams.get("per") || "10", 10) || 10));
    const feed = await getFeed(request, ctx, feedUrl, cachePath);
    const partitioned = include ? feed.items.filter(include) : feed.items;
    const facets = buildFacets(partitioned, seriesOf);
    let filtered = partitioned;
    if (q) {
      filtered = filtered.filter((it) => ((it.title || "") + " " + (it.speaker || "") + " " + (it.description || "")).replace(/\s+/g, " ").toLowerCase().includes(q));
    }
    if (speakerRaw) {
      const s = speakerRaw.toLowerCase();
      filtered = filtered.filter((it) => (it.speaker || "").toLowerCase() === s);
    }
    if (seriesRaw) {
      const s = seriesRaw.toLowerCase();
      filtered = filtered.filter((it) => {
        const k = seriesOf(it.title);
        return k && k.name.toLowerCase() === s;
      });
    }
    if (month) {
      filtered = filtered.filter((it) => it.date && it.date.slice(0, 7) === month);
    }
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / per));
    const page = Math.min(totalPages, Math.max(1, parseInt(url.searchParams.get("page") || "1", 10) || 1));
    const items = filtered.slice((page - 1) * per, page * per).map((it) => ({
      title: it.title,
      speaker: it.speaker,
      guid: it.guid,
      date: it.date,
      description: it.description,
      description_html: it.description_html,
      audio: it.audio,
      link: it.link,
      ...(it.duration ? { duration: it.duration } : {}),
    }));
    return new Response(JSON.stringify({
      q: qRaw, speaker: speakerRaw, series: seriesRaw, month,
      month_label: month ? monthLabel(month) : "",
      total, page, per_page: per, total_pages: totalPages, items, facets,
    }), {
      headers: {
        "content-type": "application/json;charset=UTF-8",
        "cache-control": "public, max-age=60, s-maxage=" + SERMON_API_TTL,
      },
    });
  } catch (err) {
    return feedError(err, label);
  }
}
