import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { handleBanner, BANNER_API_TTL } from "../src/banner.js";

const ENV = { PLANNING_CENTER_CLIENT_ID: "id", PLANNING_CENTER_SECRET: "secret" };

const PCO_BASE =
  "https://api.planningcenteronline.com/publishing/v2/announcements?filter=active&order=position&per_page=20";

function announcement(id, attrs) {
  return { id: String(id), type: "Announcement", attributes: attrs };
}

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

let fetchCount;
let pages;
let lastHeaders;

beforeEach(() => {
  globalThis.caches = { default: makeCacheStore() };
  fetchCount = 0;
  pages = new Map();
  lastHeaders = null;
  globalThis.fetch = async (input, init) => {
    const u = String(input instanceof Request ? input.url : input);
    if (u.includes("planningcenteronline.com")) {
      fetchCount++;
      lastHeaders = (init && init.headers) || null;
      if (pages.has(u))
        return new Response(JSON.stringify(pages.get(u)), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      throw new Error("unexpected PCO fetch (leak!): " + u);
    }
    throw new Error("unexpected network fetch (leak!): " + u);
  };
});

describe("banner", () => {
  it("prefers featured announcement and maps text/link/image", async () => {
    assert.equal(BANNER_API_TTL, 120);
    pages.set(PCO_BASE, {
      data: [
        announcement("1", {
          title: "First Thing",
          summary: "First summary",
          link: "https://centergilbert.com/first",
          image_url: "https://centergilbert.com/first.jpg",
          status: "active",
        }),
        announcement("2", {
          title: "Featured Night",
          description: "Doors at 6",
          url: "https://centergilbert.com/featured",
          image_url: "https://centergilbert.com/featured.jpg",
          featured: true,
          status: "active",
        }),
      ],
    });
    const res = await handleBanner(new Request("https://centergilbert.com/api/banner"), ENV, {});
    assert.equal(res.status, 200);
    assert.ok(res.headers.get("cache-control").includes("s-maxage=120"));
    const body = await res.json();
    assert.ok(body.banner, JSON.stringify(body));
    assert.ok(body.banner.text.includes("Featured Night"), body.banner.text);
    assert.ok(body.banner.text.includes("Doors at 6"), body.banner.text);
    assert.equal(body.banner.link, "https://centergilbert.com/featured");
    assert.equal(body.banner.image, "https://centergilbert.com/featured.jpg");
    assert.ok(body.updated);
    // Auth + User-Agent sent server-side
    const h = lastHeaders || {};
    const auth = h.Authorization || h.authorization;
    assert.ok(auth && auth.startsWith("Basic "), JSON.stringify(h));
    const ua = h["User-Agent"] || h["user-agent"];
    assert.ok(ua && ua.includes("CenterChurchSite"), JSON.stringify(h));
  });

  it("empty data returns banner null (200, not error)", async () => {
    pages.set(PCO_BASE, { data: [] });
    const res = await handleBanner(new Request("https://centergilbert.com/api/banner"), ENV, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.banner, null);
  });

  it("without credentials returns 502", async () => {
    const res = await handleBanner(new Request("https://centergilbert.com/api/banner"), {}, {});
    assert.equal(res.status, 502);
    const body = await res.json();
    assert.ok(body.error.includes("Banner"), JSON.stringify(body));
  });

  it("PCO 500 responds 502 with error body and no banner", async () => {
    globalThis.fetch = async () => new Response("boom", { status: 500 });
    const res = await handleBanner(new Request("https://centergilbert.com/api/banner"), ENV, {});
    assert.equal(res.status, 502);
    assert.ok(res.headers.get("cache-control").includes("s-maxage=30"));
    const body = await res.json();
    assert.ok(body.error.includes("Banner"), JSON.stringify(body));
    assert.ok(!body.banner, JSON.stringify(body));
  });

  it("ignores cross-origin links.next so credentials never leave PCO", async () => {
    pages.set(PCO_BASE, {
      data: [announcement("1", { title: "Hello", status: "active" })],
      links: { next: "https://evil.example.com/pco?page=2" },
    });
    const res = await handleBanner(new Request("https://centergilbert.com/api/banner"), ENV, {});
    assert.equal(res.status, 200);
    assert.equal(fetchCount, 1);
    const body = await res.json();
    assert.ok(body.banner, JSON.stringify(body));
  });

  it("prefers church_center_url when link is a relative path", async () => {
    pages.set(PCO_BASE, {
      data: [
        announcement("40977", {
          title: "Men's Conference",
          summary: "All men invited",
          link: "/registrations/events/3960662",
          link_type: "registration",
          church_center_url: "https://centerchurchgilbert.churchcenter.com/registrations/events/3960662",
          status: "featured",
          featured: true,
        }),
      ],
    });
    const res = await handleBanner(new Request("https://centergilbert.com/api/banner"), ENV, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(
      body.banner.link,
      "https://centerchurchgilbert.churchcenter.com/registrations/events/3960662",
      JSON.stringify(body)
    );
  });

  it("maps PCO File image objects via attributes.variants", async () => {
    pages.set(PCO_BASE, {
      data: [
        announcement("40977", {
          title: "Men's Conference",
          status: "featured",
          featured: true,
          image: {
            type: "File",
            id: 35300073,
            attributes: {
              variants: { original: "https://images.planningcenterusercontent.com/v1/transform/x.jpg" },
            },
          },
        }),
      ],
    });
    const res = await handleBanner(new Request("https://centergilbert.com/api/banner"), ENV, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(
      body.banner.image,
      "https://images.planningcenterusercontent.com/v1/transform/x.jpg",
      JSON.stringify(body)
    );
  });
});
