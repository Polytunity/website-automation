/**
 * Tests for the glossary and media & uptake syncs. Run from the repo root:
 *   node --test scripts/shared/blog-sync.test.js
 * Nothing here contacts Squarespace or Notion: both are stand-ins kept in memory.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { syncBlog } = require("./blog-sync");

const SITE = "https://www.yuenyuenang.org";
const TODAY = new Date().toISOString().split("T")[0];

// Skip the pauses between requests, and keep the sync's log out of the results
const realSetTimeout = global.setTimeout;
global.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, 0, ...args);
for (const method of ["log", "warn", "error"]) console[method] = () => {};

const COLUMNS = {
  "Term": "title", "Excerpt": "rich_text", "Categories": "multi_select", "Squarespace URL": "url",
  "Last Synced": "date", "Version Notes": "rich_text", "Sync Fingerprint": "rich_text",
  "Removed From Website": "date", "Idea Level": "select",
};

function setUp() {
  const posts = ["aim", "ape", "polytunity"].map((slug) => ({
    id: `id-${slug}`, title: slug.toUpperCase(), excerpt: `<p>About ${slug}</p>`, categories: ["Core"],
    fullUrl: `/glossary-index/${slug}`, body: `<p>Text of ${slug}</p>`,
  }));
  const world = { posts, pages: [], columns: { ...COLUMNS }, siteError: null, notionError: null, unlisted: [] };

  global.fetch = async (url) => {
    const reply = (status, text = "") => ({ ok: status === 200, status, text: async () => text });
    if (world.siteError) return reply(world.siteError);
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/glossary-index") {
      // Two posts per page, like Squarespace's paging
      const start = Number(searchParams.get("offset") || 0);
      const next = start + 2 < world.posts.length ? start + 2 : undefined;
      return reply(200, JSON.stringify({
        website: { baseUrl: SITE }, items: world.posts.slice(start, start + 2), pagination: { nextPageOffset: next },
      }));
    }
    const exists = world.posts.some((p) => p.fullUrl === pathname) || world.unlisted.includes(pathname);
    return reply(exists ? 200 : 404);
  };

  // Notion returns text with a plain_text field, so add one when saving
  const save = (props) => Object.fromEntries(Object.entries(props).map(([name, value]) => {
    const kind = value.title ? "title" : value.rich_text ? "rich_text" : null;
    return [name, kind ? { [kind]: value[kind].map((r) => ({ ...r, plain_text: r.text.content })) } : value];
  }));
  let nextId = 0;
  const withIds = (blocks) => blocks.map((block) => ({ ...block, id: `block-${nextId++}` }));
  const failIfDown = (what) => { if (world.notionError === what) throw new Error("Notion is down"); };
  const pageById = (id) => world.pages.find((p) => p.id === id);
  world.writes = 0;

  const notion = {
    databases: {
      retrieve: async () => ({ properties: Object.fromEntries(Object.entries(world.columns).map(([k, type]) => [k, { type }])) }),
      query: async () => ({ results: world.pages.map((p) => ({ id: p.id, properties: { ...p.properties } })), has_more: false }),
    },
    pages: {
      create: async ({ properties, children }) => {
        world.writes++;
        assert.ok(children.length <= 100);
        const page = { id: `page-${nextId++}`, properties: save(properties), blocks: withIds(children) };
        world.pages.push(page);
        return page;
      },
      update: async ({ page_id, properties }) => {
        failIfDown("update");
        world.writes++;
        Object.assign(pageById(page_id).properties, save(properties));
      },
    },
    blocks: {
      delete: async ({ block_id }) => {
        for (const p of world.pages) p.blocks = p.blocks.filter((b) => b.id !== block_id);
      },
      children: {
        list: async ({ block_id }) => ({ results: [...pageById(block_id).blocks], has_more: false }),
        append: async ({ block_id, children }) => {
          failIfDown("append");
          const results = withIds(children);
          pageById(block_id).blocks.push(...results);
          return { results };
        },
      },
    },
  };

  world.sync = async () => {
    world.writes = 0;
    await syncBlog({ name: "Test", notion, databaseId: "db", siteUrl: SITE, blogSlug: "glossary-index", titleColumn: "Term" });
    return world.writes;
  };
  world.post = (slug) => world.posts.find((p) => p.id === `id-${slug}`);
  world.row = (slug) => {
    const page = world.pages.find((p) => p.properties["Squarespace URL"].url.endsWith(`/${slug}`));
    const text = (name, kind = "rich_text") => (page.properties[name]?.[kind] || []).map((r) => r.plain_text).join("");
    return {
      page, title: text("Term", "title"), excerpt: text("Excerpt"), notes: text("Version Notes"),
      fingerprint: text("Sync Fingerprint"),
      categories: page.properties["Categories"].multi_select.map((c) => c.name),
      removed: page.properties["Removed From Website"]?.date?.start ?? null,
      body: page.blocks.map((b) => b[b.type].rich_text.map((r) => r.text.content).join("")).join("\n"),
    };
  };
  return world;
}

test("first run creates every post; second run changes nothing", async () => {
  const w = setUp();
  await w.sync();
  assert.equal(w.pages.length, 3);
  assert.equal(w.row("aim").body, "Text of aim");
  assert.equal(await w.sync(), 0);
});

test("editing any one part of a post updates its row, and only its row", async () => {
  const edits = {
    "full text": [(p) => { p.body = "<p>New text</p>"; }, (r) => r.body === "New text"],
    "title": [(p) => { p.title = "New title"; }, (r) => r.title === "New title"],
    "excerpt": [(p) => { p.excerpt = "<p>New excerpt</p>"; }, (r) => r.excerpt === "New excerpt"],
    "categories": [(p) => { p.categories = ["Core", "New"]; }, (r) => r.categories.join() === "Core,New"],
    "a link": [(p) => { p.body = '<p><a href="/x">Text of aim</a></p>'; }, (r) => r.page.blocks[0].paragraph.rich_text[0].text.link.url === `${SITE}/x`],
  };
  for (const [name, [edit, isUpdated]] of Object.entries(edits)) {
    const w = setUp();
    await w.sync();
    edit(w.post("aim"));
    assert.equal(await w.sync(), 1, name);
    assert.ok(isUpdated(w.row("aim")), name);
    assert.equal(await w.sync(), 0, `${name}: settles afterwards`);
  }
});

test("design-only changes and category order are not edits", async () => {
  const w = setUp();
  w.post("aim").categories = ["A", "B"];
  await w.sync();
  w.post("aim").body = '<div class="v2"><style>.x{}</style><p class="big">Text of aim</p></div>';
  w.post("aim").categories = ["B", "A"];
  assert.equal(await w.sync(), 0);
});

test("Version Notes gets the old excerpt, and only when the excerpt changed", async () => {
  const w = setUp();
  await w.sync();
  w.post("aim").body = "<p>New text</p>";
  await w.sync();
  assert.equal(w.row("aim").notes, "");
  w.post("aim").excerpt = "<p>Second</p>";
  await w.sync();
  w.post("aim").excerpt = "<p>Third</p>";
  await w.sync();
  assert.equal(w.row("aim").notes, `[${TODAY}] Second\n\n---\n\n[${TODAY}] About aim`);
});

test("rows made before fingerprints existed are refreshed once, keeping team columns", async () => {
  const w = setUp();
  await w.sync();
  const { page } = w.row("aim");
  delete page.properties["Sync Fingerprint"];
  page.properties["Idea Level"] = { select: { name: "Paradigm" } };
  assert.equal(await w.sync(), 1);
  assert.equal(w.pages.length, 3);
  assert.equal(w.row("aim").notes, "");
  assert.deepEqual(w.row("aim").page.properties["Idea Level"], { select: { name: "Paradigm" } });
  assert.equal(await w.sync(), 0);
});

test("a new web address updates the same row instead of making a second one", async () => {
  const w = setUp();
  await w.sync();
  const { id } = w.row("aim").page;
  w.post("aim").fullUrl = "/glossary-index/aim-political-economy";
  await w.sync();
  assert.equal(w.pages.length, 3);
  assert.equal(w.row("aim-political-economy").page.id, id);
});

test("a deleted post is marked with the date, kept, and cleared if it returns", async () => {
  const w = setUp();
  await w.sync();
  const [aim] = w.posts.splice(0, 1);
  assert.equal(await w.sync(), 1);
  assert.equal(w.row("aim").removed, TODAY);
  assert.equal(w.row("aim").body, "Text of aim");
  assert.equal(await w.sync(), 0); // the date isn't rewritten every day
  w.posts.push(aim);
  await w.sync();
  assert.equal(w.row("aim").removed, null);
  assert.equal(w.pages.length, 3);
});

test("a post is not marked removed if its page still opens, or the row was added by hand", async () => {
  const w = setUp();
  await w.sync();
  w.unlisted = ["/glossary-index/aim"];
  const { properties } = w.row("ape").page;
  properties["Squarespace URL"] = { url: "https://example.com/ape" };
  properties["Sync Fingerprint"] = { rich_text: [] };
  w.posts = [w.post("polytunity")];
  assert.equal(await w.sync(), 0);
});

test("if the website is down or its list is empty, nothing is touched", async () => {
  const w = setUp();
  await w.sync();
  w.siteError = 503;
  await assert.rejects(w.sync(), /error 503/);
  assert.equal(w.writes, 0);
  w.siteError = null;
  w.posts = [];
  await assert.rejects(w.sync(), /No posts found/);
  assert.equal(w.writes, 0);
});

test("an update that fails is reported, loses nothing, and is retried next run", async () => {
  for (const step of ["append", "update"]) {
    const w = setUp();
    await w.sync();
    w.post("aim").body = "<p>New text</p>";
    w.notionError = step;
    await assert.rejects(w.sync(), /AIM/);
    assert.notEqual(w.row("aim").body, "");
    w.notionError = null;
    assert.equal(await w.sync(), 1);
    assert.equal(w.row("aim").body, "New text");
  }
});

test("clearing the fingerprint forces a refresh", async () => {
  const w = setUp();
  await w.sync();
  w.row("aim").page.properties["Sync Fingerprint"] = { rich_text: [] };
  assert.equal(await w.sync(), 1);
});

test("a missing column stops the sync with clear instructions", async () => {
  const w = setUp();
  delete w.columns["Sync Fingerprint"];
  await assert.rejects(w.sync(), /"Sync Fingerprint" \(type: Text\)/);
  assert.equal(w.writes, 0);
});

test("long posts are copied in full", async () => {
  const w = setUp();
  w.post("aim").body = Array.from({ length: 250 }, (_, i) => `<p>${i}</p>`).join("");
  await w.sync();
  assert.equal(w.row("aim").page.blocks.length, 250);
  assert.equal(await w.sync(), 0);
});
