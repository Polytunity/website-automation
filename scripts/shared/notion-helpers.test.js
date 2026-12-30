/**
 * Tests for link handling and safe page updates. Run from the repo root:
 *   node --test scripts/shared/notion-helpers.test.js
 * Nothing here contacts Squarespace or Notion.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { htmlToNotionBlocks, otherLinkBlocks, makeReplacePageBody } = require("./notion-helpers");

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

/** The text of each block, joined together */
const lines = (html) => htmlToNotionBlocks(html, PAGE).map((b) => pieces([b]).map(([text]) => text).join(""));

test("line breaks are kept, as in the Genealogy sections", () => {
  assert.deepEqual(
    lines('<p>[Concept] Polytunity&nbsp;<br>\u2192 [Paradigm] AIM <br /><em>\u2192 </em>[Application] (<em>Ideas Letter</em>)<br> <em>\u2192 </em>End </p>'),
    ["[Concept] Polytunity\n\u2192 [Paradigm] AIM\n\u2192 [Application] (Ideas Letter)\n\u2192 End"]
  );
});

test("extra line breaks at the start or end are dropped", () => {
  assert.deepEqual(lines("<p><br>one<br><strong><br></strong></p><p><br></p><p>two</p>"), ["one", "two"]);
});

test("paragraphs inside a quote or list item start on new lines", () => {
  assert.deepEqual(lines("<blockquote><p>one</p> <p><em>two</em></p></blockquote>"), ["one\ntwo"]);
  assert.deepEqual(lines("<ul><li><p>one</p><p>two</p></li><li><p>three</p></li></ul>"), ["one\ntwo", "three"]);
});

test("a line break doesn't disturb links or formatting", () => {
  assert.deepEqual(convert('<p><a href="/aim">AIM<br>more</a><br><strong>b</strong></p>'), [
    ["AIM\nmore", `${SITE}/aim`], ["\n", null], ["b", null],
  ]);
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

/** A stand-in for Notion that holds one page's blocks in memory */
function fakeNotion(oldContent, { failOnAppend } = {}) {
  let nextId = 0;
  let appends = 0;
  const page = oldContent.map((text) => ({ id: `b${nextId++}`, text }));
  const notion = {
    blocks: {
      delete: async ({ block_id }) => page.splice(page.findIndex((b) => b.id === block_id), 1),
      children: {
        list: async () => ({ results: [...page], has_more: false }),
        append: async ({ children }) => {
          if (++appends === failOnAppend) throw new Error("Notion is down");
          const results = children.map((text) => ({ id: `b${nextId++}`, text }));
          page.push(...results);
          return { results };
        },
      },
    },
  };
  return { content: () => page.map((b) => b.text), replace: makeReplacePageBody(notion, async () => {}) };
}
const newContent = Array.from({ length: 250 }, (_, i) => `new ${i}`);

test("replacing a page swaps old content for new, in order", async () => {
  const { content, replace } = fakeNotion(["old 1", "old 2"]);
  await replace("page", newContent);
  assert.deepEqual(content(), newContent);
});

test("if Notion fails partway, the old content is left as it was", async () => {
  for (const failOnAppend of [1, 2, 3]) {
    const { content, replace } = fakeNotion(["old 1", "old 2"], { failOnAppend });
    await assert.rejects(replace("page", newContent), /Notion is down/);
    assert.deepEqual(content(), ["old 1", "old 2"]);
  }
});
