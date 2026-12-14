import { SERMON_FEED_URL, PODCAST_FEED_URL, CLASS_FEED_URL, SERMON_API_TTL, getFeed, feedError, handleFeedSearch, isClassTitle } from "./feed.js";
import { detectSeries, classSeriesOf } from "./series.js";

export async function handleSermons(request, ctx) {
  try {
    const feed = await getFeed(request, ctx, SERMON_FEED_URL, "/api/sermons-feed");
    const items = feed.items.filter((it) => !isClassTitle(it.title));
    const payload = {
      updated: feed.updated,
      total: items.length,
      latest: items.slice(0, 6),
      series: detectSeries(items),
    };
    return new Response(JSON.stringify(payload), {
      headers: {
        "content-type": "application/json;charset=UTF-8",
        "cache-control": "public, max-age=60, s-maxage=" + SERMON_API_TTL + ", stale-while-revalidate=3600",
      },
    });
  } catch (err) {
    return feedError(err, "Sermon");
  }
}

export async function handleSermonSearch(request, ctx) {
  return handleFeedSearch(request, ctx, SERMON_FEED_URL, "/api/sermons-feed", "Sermon", (it) => !isClassTitle(it.title));
}

// Classes have their own feed and cache entry ("/api/classes-feed"); the
// isClassTitle include predicate is a safety-net partition over that feed.
// Class series come from the study, not the track prefix (see classSeriesOf),
// so the filter lists Philippians, Psalms of Ascent, Hebrews… rather than
// "Sunday School Class" and "Core Studies".
export async function handleClassesSearch(request, ctx) {
  return handleFeedSearch(request, ctx, CLASS_FEED_URL, "/api/classes-feed", "Class", (it) => isClassTitle(it.title), classSeriesOf);
}

export async function handlePodcast(request, ctx) {
  try {
    const feed = await getFeed(request, ctx, PODCAST_FEED_URL, "/api/podcast-feed");
    const payload = {
      updated: feed.updated,
      total: feed.items.length,
      latest: feed.items.slice(0, 6).map((it) => ({
        title: it.title,
        speaker: it.speaker,
        date: it.date,
        description: it.description,
        description_html: it.description_html,
        audio: it.audio,
        link: it.link,
        ...(it.duration ? { duration: it.duration } : {}),
      })),
    };
    return new Response(JSON.stringify(payload), {
      headers: {
        "content-type": "application/json;charset=UTF-8",
        "cache-control": "public, max-age=60, s-maxage=" + SERMON_API_TTL + ", stale-while-revalidate=3600",
      },
    });
  } catch (err) {
    return feedError(err, "Podcast");
  }
}

export async function handlePodcastSearch(request, ctx) {
  return handleFeedSearch(request, ctx, PODCAST_FEED_URL, "/api/podcast-feed", "Podcast");
}
