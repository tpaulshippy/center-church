import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { bookFromTitle, seriesKeyOf, detectSeries, classSeriesOf } from "../src/series.js";

describe("bookFromTitle", () => {
  it("matches a plain book reference", () => {
    assert.equal(bookFromTitle("Acts 19:1-20"), "Acts");
  });

  it("matches a numbered book reference", () => {
    assert.equal(bookFromTitle("2 Corinthians 1:12-22"), "2 Corinthians");
  });

  it("returns null for non-references", () => {
    assert.equal(bookFromTitle("Ask God Anything: Why Suffering?"), null);
    assert.equal(bookFromTitle("Hello world"), null);
  });
});

describe("seriesKeyOf", () => {
  it("groups book titles", () => {
    assert.deepEqual(seriesKeyOf("Acts 19:1-20"), { kind: "book", name: "Acts" });
  });

  it("groups topical colon titles", () => {
    assert.deepEqual(seriesKeyOf("Ask God Anything: Why is there suffering?"), {
      kind: "topical",
      name: "Ask God Anything",
    });
  });

  it("groups a verse-range tail after a dash separator", () => {
    assert.deepEqual(seriesKeyOf("Grace - Romans 8:1-11"), { kind: "book", name: "Romans" });
  });

  it("strips the Sunday Sermon prefix", () => {
    assert.deepEqual(seriesKeyOf("Sunday Sermon: Acts 19:1-20"), { kind: "book", name: "Acts" });
  });
});

describe("detectSeries", () => {
  it("detects a repeated book series with blurb, artwork, and sermons", () => {
    const items = [
      { title: "Acts 19:1-20", image: "art.jpg" },
      { title: "Acts 20:13-38", image: "art2.jpg" },
      { title: "Acts 21:1-14", image: "art3.jpg" },
      { title: "Easter Sunday", image: "other.jpg" },
    ];
    const s = detectSeries(items);
    assert.equal(s.kind, "book");
    assert.equal(s.name, "Acts");
    assert.ok(s.blurb && s.blurb.length > 0, "expected a blurb");
    assert.equal(s.artwork, "art.jpg");
    assert.equal(s.sermons.length, 3);
  });

  it("forms a series with exactly two matching titles", () => {
    const items = [
      { title: "Acts 19:1-20", image: "art.jpg" },
      { title: "Acts 20:13-38", image: "art2.jpg" },
      { title: "Easter Sunday", image: "other.jpg" },
    ];
    const s = detectSeries(items);
    assert.equal(s.kind, "book");
    assert.equal(s.name, "Acts");
    assert.equal(s.sermons.length, 2);
  });

  it("caps sermons at five with six matching titles", () => {
    const items = [
      { title: "Acts 19:1-20", image: "art1.jpg" },
      { title: "Acts 20:13-38", image: "art2.jpg" },
      { title: "Acts 21:1-14", image: "art3.jpg" },
      { title: "Acts 22:1-10", image: "art4.jpg" },
      { title: "Acts 23:1-11", image: "art5.jpg" },
      { title: "Acts 24:1-12", image: "art6.jpg" },
      { title: "Easter Sunday", image: "other.jpg" },
    ];
    const s = detectSeries(items);
    assert.equal(s.kind, "book");
    assert.equal(s.name, "Acts");
    assert.equal(s.sermons.length, 5);
  });

  it("falls back to latest when titles are all different", () => {
    const items = [
      { title: "Easter Sunday", image: "a.jpg" },
      { title: "Christmas Eve", image: "b.jpg" },
      { title: "Guest Speaker Night", image: "c.jpg" },
    ];
    const s = detectSeries(items);
    assert.equal(s.kind, "latest");
    assert.equal(s.sermons.length, 1);
    assert.equal(s.sermons[0].title, "Easter Sunday");
  });
});

describe("classSeriesOf", () => {
  it("uses the study, not the track prefix, as the series", () => {
    assert.deepEqual(classSeriesOf("Sunday School Class: Philippians - Rejoice in the Lord Part 4"), {
      kind: "book",
      name: "Philippians",
    });
    assert.deepEqual(classSeriesOf("Core Studies: Ephesians 1-3 (Week 7)"), { kind: "book", name: "Ephesians" });
    assert.deepEqual(classSeriesOf("Core Studies: Ruth (Week 1)"), { kind: "book", name: "Ruth" });
  });

  it("groups the Psalms of Ascent block under its own series", () => {
    for (const t of ["Sunday School Class: Psalms 120-122", "Sunday School Class: Psalms 131-134"]) {
      assert.deepEqual(classSeriesOf(t), { kind: "book", name: "Psalms of Ascent" });
    }
    assert.deepEqual(classSeriesOf("Sunday School Class: Psalms 51"), { kind: "book", name: "Psalms" });
  });

  it("merges one book taught across both tracks and title spellings", () => {
    for (const t of [
      "Sunday School Class: Hebrews 10-11 Week 4",
      "Core Studies: Hebrews 5-9",
      "Core Study: Hebrews 8 & 9a",
      "Core Studies: Hebrews chapter 7",
      "Core Studies: Hebrews  6",
    ]) {
      assert.equal(classSeriesOf(t).name, "Hebrews", t);
    }
  });

  it("keeps topical runs and drops installment qualifiers", () => {
    assert.deepEqual(classSeriesOf("Core Studies: What We Believe - About the Trinity (Week 4)"), {
      kind: "topical",
      name: "What We Believe",
    });
    assert.deepEqual(classSeriesOf("Core Studies: Elijah + Elisha Week 4"), {
      kind: "topical",
      name: "Elijah + Elisha",
    });
    assert.deepEqual(classSeriesOf("Core Studies: Ecclesiology"), { kind: "topical", name: "Ecclesiology" });
  });

  it("falls back to sermon series rules for unprefixed titles", () => {
    assert.deepEqual(classSeriesOf("Acts 19:1-20"), { kind: "book", name: "Acts" });
  });
});
