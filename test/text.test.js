import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cleanText, cleanRichText, directAudio, linkifyHtml } from "../src/text.js";

describe("cleanText", () => {
  it("strips tags and decodes entities", () => {
    assert.equal(cleanText("<p>Hello &amp; <b>world</b></p>"), "Hello & world");
  });

  it("decodes CDATA content", () => {
    assert.equal(cleanText("<![CDATA[fish &amp; chips]]>"), "fish & chips");
  });

  it("collapses whitespace and trims", () => {
    assert.equal(cleanText("  hello   \n\t  world  "), "hello world");
  });

  it("decodes entities after stripping tags", () => {
    assert.equal(cleanText("5 &lt; 6 and 7 &gt; 3"), "5 < 6 and 7 > 3");
  });
});

describe("cleanRichText", () => {
  it("keeps paragraph breaks as newlines", () => {
    assert.equal(cleanRichText("<p>One</p><p>Two</p>"), "One\nTwo");
  });

  it("keeps <br> breaks as newlines", () => {
    assert.equal(cleanRichText("a<br>b"), "a\nb");
  });

  it("keeps list items as bulleted lines", () => {
    const out = cleanRichText("<ul><li>a</li><li>b</li></ul>");
    assert.ok(out.includes("• a"), `missing bullet a: ${JSON.stringify(out)}`);
    assert.ok(out.includes("• b"), `missing bullet b: ${JSON.stringify(out)}`);
    assert.ok(out.includes("\n"), "expected newline between items");
  });

  it("breaks on opening block tags without a preceding close", () => {
    assert.equal(cleanRichText("textA<p>textB"), "textA\ntextB");
    assert.equal(cleanRichText("textA<div>textB"), "textA\ntextB");
  });

  it("keeps encoded tags literal instead of treating them as markup", () => {
    assert.equal(cleanRichText("a &lt;br&gt; b"), "a <br> b");
  });
});

describe("directAudio", () => {
  it("unwraps Anchor tracking URLs to the direct mp3", () => {
    const direct = "https://example.com/ep1.mp3";
    const tracking = "https://anchor.fm/s/abc/podcast/play/999/" + encodeURIComponent(direct);
    assert.equal(directAudio(tracking), direct);
  });

  it("passes non-Anchor mp3 URLs through unchanged", () => {
    assert.equal(directAudio("https://example.com/x.mp3"), "https://example.com/x.mp3");
  });

  it("passes non-mp3 URLs through unchanged", () => {
    const page = "https://anchor.fm/s/abc/podcast/play/123/" + encodeURIComponent("https://example.com/page");
    assert.equal(directAudio(page), page);
  });
});

describe("linkifyHtml", () => {
  it("links a bare URL and escapes the rest", () => {
    assert.equal(
      linkifyHtml("Notes: https://example.com/x?a=1&b=2"),
      'Notes: <a href="https://example.com/x?a=1&amp;b=2" target="_blank" rel="noopener">https://example.com/x?a=1&amp;b=2</a>'
    );
  });

  it("converts markdown links, keeping the label as link text", () => {
    assert.equal(
      linkifyHtml("Visit [www.centergilbert.com](http://www.centergilbert.com) today."),
      'Visit <a href="http://www.centergilbert.com" target="_blank" rel="noopener">www.centergilbert.com</a> today.'
    );
  });

  it("does not double-link the URL inside a markdown link", () => {
    const out = linkifyHtml("[a](https://example.com/x)");
    assert.equal((out.match(/<a /g) || []).length, 1);
  });

  it("keeps paragraph newlines and escapes markup", () => {
    assert.equal(linkifyHtml("one\n<p>two</p>"), "one\n&lt;p&gt;two&lt;/p&gt;");
  });

  it("leaves trailing punctuation outside the link", () => {
    assert.equal(
      linkifyHtml("see https://example.com/x."),
      'see <a href="https://example.com/x" target="_blank" rel="noopener">https://example.com/x</a>.'
    );
  });
});

describe("feed anchors survive cleanRichText + linkifyHtml", () => {
  it("preserves publisher links (label + href) through the round trip", () => {
    const html = '<p>Notes: <a href="https://example.com/n">read them</a> now.</p>';
    const out = linkifyHtml(cleanRichText(html));
    assert.equal(
      out,
      'Notes: <a href="https://example.com/n" target="_blank" rel="noopener">read them</a> now.'
    );
  });
});
