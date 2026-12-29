/**
 * Tests for link handling. Run from the repo root:
 *   node --test scripts/shared/notion-helpers.test.js
 * Nothing here contacts Squarespace or Notion.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { htmlToNotionBlocks, otherLinkBlocks } = require("./notion-helpers");

const SITE = "https://www.yuenyuenang.org";
const PAGE = `${SITE}/glossary-index/polytunity`;

/** Every piece of text in the blocks, as [text, link or null] */
const pieces = (blocks) =>
  blocks.flatMap((b) => (b[b.type].rich_text || []).map((r) => [r.text.content, r.text.link?.url ?? null]));
const convert = (html, base = PAGE) => pieces(htmlToNotionBlocks(html, base));

test("a link covers only its own words", () => {
  assert.deepEqual(convert('<p>See <a href="https://a.com/">paper</a> and <strong>more</strong>.</p>'), [
    ["See ", null], ["paper", "https://a.com/"], [" and ", null], ["more", null], [".", null],
  ]);
});

test("extra settings before or after the address don't matter", () => {
  assert.deepEqual(convert('<p><a target="_blank" href="https://a.com/x"><u>one</u></a> <a class="u" href=\'https://b.com/y\' rel="z">two</a></p>'), [
    ["one", "https://a.com/x"], [" ", null], ["two", "https://b.com/y"],
  ]);
});

test("internal links become full addresses", () => {
  assert.deepEqual(convert('<p><a href="/glossary-index/aim"><strong>AIM</strong></a></p>'), [
    ["AIM", `${SITE}/glossary-index/aim`],
  ]);
});

test("mistyped /https:// links are repaired", () => {
  assert.deepEqual(convert('<p><a href="/https://www.yuenyuenang.org/aim">x</a></p>'), [["x", `${SITE}/aim`]]);
});

test("& in an address is decoded", () => {
  assert.deepEqual(convert('<p><a href="https://a.com/?u=1&amp;hl=en">x</a></p>'), [["x", "https://a.com/?u=1&hl=en"]]);
});

test("links that aren't web pages keep their text only", () => {
  assert.deepEqual(convert('<p><a href="mailto:a@b.com">a@b.com</a> <a href="#">top</a></p>'), [
    ["a@b.com", null], [" ", null], ["top", null],
  ]);
});

test("links survive in lists, headings and quotes", () => {
  const link = '<a href="/aim">AIM</a>';
  for (const html of [`<ul><li><p>${link}</p></li></ul>`, `<ol><li>${link}</li></ol>`, `<h2>${link}</h2>`, `<blockquote><p>${link}</p></blockquote>`]) {
    assert.deepEqual(convert(html), [["AIM", `${SITE}/aim`]], html);
  }
});

test("paragraphs in a quote don't run together", () => {
  assert.equal(convert("<blockquote><p>one</p><p>two</p></blockquote>").map((p) => p[0]).join(""), "one two");
});

test("bold and italic still work", () => {
  const [block] = htmlToNotionBlocks("<p>a <strong>b <em>c</em></strong></p>");
  assert.deepEqual(block.paragraph.rich_text.map((r) => r.annotations), [
    { bold: false, italic: false }, { bold: true, italic: false }, { bold: true, italic: true },
  ]);
});

test("Notion's size limits are respected", () => {
  const many = Array.from({ length: 80 }, (_, i) => `<a href="/p${i}">${i}</a>, `).join("");
  const blocks = htmlToNotionBlocks(`<p>${many}</p><p>${"x".repeat(4500)}</p>`, PAGE);
  assert.ok(blocks.every((b) => b.paragraph.rich_text.length <= 100));
  assert.ok(pieces(blocks).every(([text]) => text.length <= 2000));
  assert.equal(pieces(blocks).filter(([, link]) => link).length, 80);
});

test("buttons and linked images are listed once, without repeating text links", () => {
  const html =
    '<p><a href="/aim">AIM</a></p><div><a class="btn" href="/aim">again</a>' +
    '<a class="btn" href="/polytunity"> Explore </a><a href="/polytunity">Explore</a>' +
    '<a href="https://a.com/"><img src="x.png" alt="Book cover"></a></div>';
  const blocks = htmlToNotionBlocks(html, PAGE);
  assert.deepEqual(pieces(otherLinkBlocks(html, blocks, PAGE)), [
    ["Other links on this page", null],
    ["Explore: ", null], [`${SITE}/polytunity`, `${SITE}/polytunity`],
    ["Book cover: ", null], ["https://a.com/", "https://a.com/"],
  ]);
  assert.deepEqual(otherLinkBlocks("<p>none</p>", [], PAGE), []);
});
