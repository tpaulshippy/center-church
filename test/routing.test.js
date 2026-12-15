import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { SERMON_FEED_URL, PODCAST_FEED_URL, CLASS_FEED_URL } from "../src/feed.js";

const DIRECT = "https://example.com/ep1.mp3";
const TRACKING = "https://anchor.fm/s/abc/podcast/play/999/" + encodeURIComponent(DIRECT);

function rss(title, itemsXml) {
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>${title}</title>${itemsXml}</channel></rss>`;
}

const SERMON_RSS = rss("Sermons", `
<item><title>Acts 19:1-20</title><guid>https://example.com/ep1</guid><pubDate>Sun, 09 Nov 2025 17:00:00 GMT</pubDate><enclosure url="${TRACKING}" type="audio/mpeg"/><itunes:image href="https://example.com/art1.jpg"/><description><![CDATA[Speaker: Rich Richardson<br>Paul in Ephesus.]]></description></item>
<item><title>Acts 20:13-38</title><guid>https://example.com/ep2</guid><pubDate>Sun, 02 Nov 2025 17:00:00 GMT</pubDate><enclosure url="https://example.com/ep2.mp3" type="audio/mpeg"/><itunes:image href="https://example.com/art2.jpg"/><description><![CDATA[Speaker: Frank Lundy<br>Paul's farewell.]]></description></item>
<item><title>Sunday School Class: Psalms 131-134</title><guid>https://example.com/class1</guid><pubDate>Sun, 18 May 2025 17:00:00 GMT</pubDate><enclosure url="https://example.com/class1.mp3" type="audio/mpeg"/><itunes:image href="https://example.com/art3.jpg"/><description><![CDATA[Speaker: Jim Hubek<br>Psalms 131-134 class.]]></description></item>
<item><title>Core Studies: Ruth (Week 1)</title><guid>https://example.com/class2</guid><pubDate>Sun, 11 May 2025 17:00:00 GMT</pubDate><enclosure url="https://example.com/class2.mp3" type="audio/mpeg"/><itunes:image href="https://example.com/art4.jpg"/><description><![CDATA[A study of Ruth.]]></description></item>
<item><title>Core Study: Hebrews 8 &amp; 9a</title><guid>https://example.com/class3</guid><pubDate>Sun, 04 May 2025 17:00:00 GMT</pubDate><enclosure url="https://example.com/class3.mp3" type="audio/mpeg"/><description><![CDATA[Hebrews 8 and 9a.]]></description></item>`);

const CLASS_RSS = rss("Center Church | Classes", `
<item><title>Sunday School Class: Psalms 131-134</title><guid>https://example.com/class1</guid><pubDate>Sun, 18 May 2025 17:00:00 GMT</pubDate><enclosure url="https://example.com/classes-ep1.mp3" type="audio/mpeg"/><itunes:image href="https://example.com/art3.jpg"/><description><![CDATA[Speaker: Jim Hubek<br>Psalms 131-134 class.]]></description></item>
<item><title>Core Studies: Ruth (Week 1)</title><guid>https://example.com/class2</guid><pubDate>Sun, 11 May 2025 17:00:00 GMT</pubDate><enclosure url="https://example.com/classes-ep2.mp3" type="audio/mpeg"/><itunes:image href="https://example.com/art4.jpg"/><description><![CDATA[A study of Ruth.]]></description></item>
<item><title>Core Study: Hebrews 8 &amp; 9a</title><guid>https://example.com/class3</guid><pubDate>Sun, 04 May 2025 17:00:00 GMT</pubDate><enclosure url="https://example.com/classes-ep3.mp3" type="audio/mpeg"/><description><![CDATA[Hebrews 8 and 9a.]]></description></item>`);

const PODCAST_RSS = rss("Podcast", `
<item><title>Hello World Episode</title><guid>https://example.com/pod1</guid><pubDate>Sun, 09 Nov 2025 17:00:00 GMT</pubDate><enclosure url="https://example.com/pod1.mp3" type="audio/mpeg"/><description>Just chatting.</description></item>`);

let pcoPayload = null;

function makeCacheStore() {
  const m = new Map();
  return {
    async match(key) {
      const k = key instanceof Request ? key.url : String(key);
      const v = m.get(k);
      return v ? v.clone() : undefined;
    },
    async put(key, val) {
      m.set(key instanceof Request ? key.url : String(key), val.clone());
    },
  };
}

function makeEnv() {
  return {
    ASSETS: {
      fetch: async (req) => {
        const u = new URL(req instanceof Request ? req.url : String(req));
        if (u.pathname === "/") return new Response("static", { status: 200 });
        if (u.pathname === "/boom") throw new Error("asset fetch failed");
        if (u.pathname === "/add-sermon-guide.html")
          return new Response("<h1>guide</h1>", {
            status: 200,
            headers: { "content-type": "text/html;charset=UTF-8" },
          });
        if (u.pathname === "/404")
          return new Response("<h1>custom 404 page</h1>", {
            status: 200,
            headers: { "content-type": "text/html;charset=UTF-8" },
          });
        return new Response("not found", { status: 404 });
      },
    },
  };
}

beforeEach(() => {
  globalThis.caches = { default: makeCacheStore() };
  pcoPayload = null;
  globalThis.fetch = async (input) => {
    const u = String(input instanceof Request ? input.url : input);
    // getFeed appends a rotating cache-bucket query (?cb=...), so match on
    // the feed URL regardless of its query string.
    const base = u.split("?")[0];
    if (base === SERMON_FEED_URL) return new Response(SERMON_RSS, { status: 200 });
    if (base === CLASS_FEED_URL) return new Response(CLASS_RSS, { status: 200 });
    if (base === PODCAST_FEED_URL) return new Response(PODCAST_RSS, { status: 200 });
    if (u.includes("planningcenteronline.com")) {
      if (pcoPayload)
        return new Response(JSON.stringify(pcoPayload), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      throw new Error("unexpected PCO fetch with no payload configured: " + u);
    }
    throw new Error("unexpected network fetch (leak!): " + u);
  };
});

describe("routing", () => {
  it("GET /api/sermons returns latest + series", async () => {
    const res = await worker.fetch(new Request("https://centergilbert.com/api/sermons"), makeEnv(), {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.latest.length, 2);
    assert.ok(body.series, "expected series");
  });

  it("GET /api/sermons/search filters by q", async () => {
    const res = await worker.fetch(
      new Request("https://centergilbert.com/api/sermons/search?q=ephesus"),
      makeEnv(),
      {}
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.total, 1);
    assert.equal(body.items[0].title, "Acts 19:1-20");
    assert.equal(body.items[0].guid, "https://example.com/ep1");
  });

  it("GET /api/classes/search returns only class items", async () => {
    const res = await worker.fetch(
      new Request("https://centergilbert.com/api/classes/search"),
      makeEnv(),
      {}
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.total, 3);
    assert.deepEqual(
      body.items.map((it) => it.title).sort(),
      ["Core Studies: Ruth (Week 1)", "Core Study: Hebrews 8 & 9a", "Sunday School Class: Psalms 131-134"]
    );
    assert.ok(
      body.facets.speakers.some((s) => s.name === "Jim Hubek"),
      "expected facets.speakers to include Jim Hubek: " + JSON.stringify(body.facets.speakers)
    );
    const psalms = body.items.find((it) => it.title === "Sunday School Class: Psalms 131-134");
    assert.equal(psalms.audio, "https://example.com/classes-ep1.mp3");
  });

  it("GET /api/classes/search?q=ruth returns only the Core Studies item", async () => {
    const res = await worker.fetch(
      new Request("https://centergilbert.com/api/classes/search?q=ruth"),
      makeEnv(),
      {}
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.total, 1);
    assert.equal(body.items[0].title, "Core Studies: Ruth (Week 1)");
  });

  it("GET /api/classes/search facets name the study, not the track", async () => {
    const res = await worker.fetch(new Request("https://centergilbert.com/api/classes/search"), makeEnv(), {});
    assert.equal(res.status, 200);
    const body = await res.json();
    const names = body.facets.series.map((s) => s.name);
    assert.ok(!names.includes("Sunday School Class"), "unexpected track series: " + JSON.stringify(names));
    assert.ok(!names.includes("Core Studies"), "unexpected track series: " + JSON.stringify(names));
  });

  it("GET /api/classes/search?series=Psalms of Ascent narrows to that run", async () => {
    const res = await worker.fetch(
      new Request("https://centergilbert.com/api/classes/search?series=" + encodeURIComponent("Psalms of Ascent")),
      makeEnv(),
      {}
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.total, 1);
    assert.equal(body.items[0].title, "Sunday School Class: Psalms 131-134");
  });

  it("GET /api/sermons/search?q=psalms excludes classes and their facets", async () => {
    const res = await worker.fetch(
      new Request("https://centergilbert.com/api/sermons/search?q=psalms"),
      makeEnv(),
      {}
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.total, 0);
    assert.ok(
      !body.facets.series.some((s) => s.name === "Sunday School Class"),
      "expected sermon facets.series to exclude Sunday School Class: " + JSON.stringify(body.facets.series)
    );
  });

  it("GET /api/sermons excludes classes from total", async () => {
    const res = await worker.fetch(new Request("https://centergilbert.com/api/sermons"), makeEnv(), {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.total, 2);
  });

  it("GET /api/podcast returns 200", async () => {
    const res = await worker.fetch(new Request("https://centergilbert.com/api/podcast"), makeEnv(), {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.total, 1);
  });

  it("GET /api/calendar without credentials returns 502", async () => {
    const res = await worker.fetch(new Request("https://centergilbert.com/api/calendar"), makeEnv(), {});
    assert.equal(res.status, 502);
    const body = await res.json();
    assert.ok(body.error.includes("Calendar"), JSON.stringify(body));
  });

  it("GET /api/calendar with credentials filters to visible events", async () => {
    pcoPayload = {
      data: [
        {
          id: "1", type: "EventInstance",
          attributes: { starts_at: "2026-11-20T10:00:00Z", ends_at: "2026-11-20T11:00:00Z", all_day_event: false, location: "Room A", recurrence_description: "", church_center_url: "https://example.com/1" },
          relationships: { event: { data: { id: "10", type: "Event" } }, tags: { data: [] } },
        },
        {
          id: "2", type: "EventInstance",
          attributes: { starts_at: "2026-11-21T10:00:00Z", ends_at: "2026-11-21T11:00:00Z", all_day_event: false, location: "Room B", recurrence_description: "", church_center_url: "https://example.com/2" },
          relationships: { event: { data: { id: "11", type: "Event" } }, tags: { data: [] } },
        },
      ],
      included: [
        { id: "10", type: "Event", attributes: { name: "Visible Gathering", visible_in_church_center: true, description: "Fun" } },
        { id: "11", type: "Event", attributes: { name: "Hidden Meeting", visible_in_church_center: false } },
      ],
    };
    const env = { ...makeEnv(), PLANNING_CENTER_CLIENT_ID: "id", PLANNING_CENTER_SECRET: "secret" };
    const res = await worker.fetch(new Request("https://centergilbert.com/api/calendar"), env, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.events.length, 1);
    assert.equal(body.events[0].name, "Visible Gathering");
  });

  it("GET /add-sermon redirects to Spotify for Creators", async () => {
    const res = await worker.fetch(new Request("https://centergilbert.com/add-sermon"), makeEnv(), {});
    assert.equal(res.status, 302);
    assert.ok(res.headers.get("location").includes("creators.spotify.com"), res.headers.get("location"));
  });

  it("GET /classes-feed.xml 301s to the classes podcast feed", async () => {
    const res = await worker.fetch(new Request("https://centergilbert.com/classes-feed.xml"), makeEnv(), {});
    assert.equal(res.status, 301);
    assert.equal(res.headers.get("location"), CLASS_FEED_URL);
  });

  it("GET /go/shippy redirects to Church Center", async () => {
    const res = await worker.fetch(new Request("https://centergilbert.com/go/shippy"), makeEnv(), {});
    assert.equal(res.status, 302);
    assert.ok(res.headers.get("location").includes("churchcenter.com"), res.headers.get("location"));
  });

  it("GET /go/unknown falls through to ASSETS", async () => {
    const res = await worker.fetch(new Request("https://centergilbert.com/go/unknown"), makeEnv(), {});
    assert.equal(res.status, 404);
  });

  it("GET /some-page serves the custom 404 page", async () => {
    const res = await worker.fetch(new Request("https://centergilbert.com/some-page"), makeEnv(), {});
    assert.equal(res.status, 404);
    assert.ok((await res.text()).includes("custom 404 page"));
  });

  it("GET /go/constructor falls through to ASSETS (inherited key, no throw)", async () => {
    const res = await worker.fetch(new Request("https://centergilbert.com/go/constructor"), makeEnv(), {});
    assert.equal(res.status, 404);
    assert.equal(res.headers.get("location"), null);
  });

  it("router 500 path: ASSETS.fetch throw becomes a 500 Response", async () => {
    const res = await worker.fetch(new Request("https://centergilbert.com/boom"), makeEnv(), {});
    assert.equal(res.status, 500);
    assert.equal(await res.text(), "Something went wrong");
  });

  it("GET /api/podcast/search filters by q", async () => {
    const res = await worker.fetch(
      new Request("https://centergilbert.com/api/podcast/search?q=hello"),
      makeEnv(),
      {}
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.total, 1);
    assert.ok(body.items[0].title.includes("Hello World"));
    const empty = await worker.fetch(
      new Request("https://centergilbert.com/api/podcast/search?q=zzz-no-match"),
      makeEnv(),
      {}
    );
    assert.equal(empty.status, 200);
    assert.equal((await empty.json()).total, 0);
  });

  it("GET /email-signup 302s to /contact", async () => {
    const res = await worker.fetch(new Request("https://centergilbert.com/email-signup"), makeEnv(), {});
    assert.equal(res.status, 302);
    assert.ok(res.headers.get("location").endsWith("/contact"), res.headers.get("location"));
  });

  it("GET /add-sermon-guide serves the stubbed guide HTML", async () => {
    const res = await worker.fetch(new Request("https://centergilbert.com/add-sermon-guide"), makeEnv(), {});
    assert.equal(res.status, 200);
    assert.ok((await res.text()).includes("guide"));
  });

  it("extensionless 404 with missing /404 page still 404s without throwing", async () => {
    const env = {
      ASSETS: {
        fetch: async (req) => {
          const u = new URL(req instanceof Request ? req.url : String(req));
          if (u.pathname === "/") return new Response("static", { status: 200 });
          return new Response("not found", { status: 404 });
        },
      },
    };
    const res = await worker.fetch(new Request("https://centergilbert.com/some-missing-page"), env, {});
    assert.equal(res.status, 404);
  });
});
