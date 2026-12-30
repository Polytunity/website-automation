/**
 * blog-sync.js
 * Copies every post in a Squarespace blog to a Notion database.
 * Shared by the glossary sync and the media & uptake sync, which each pass in
 * their own settings (see scripts/glossary-sync/sync.js).
 *
 * For each post on Squarespace:
 *   - NEW:       creates a Notion row with the full text
 *   - CHANGED:   replaces the page text and updates the row. If the excerpt
 *                changed, the old one is added to Version Notes with the date
 *   - UNCHANGED: skips it
 * For each Notion row whose post is gone from the website:
 *   - REMOVED:   fills in "Removed From Website" with today's date. Nothing is
 *                deleted. If the post comes back, the date is cleared
 *
 * How changes are noticed: everything we copy (title, excerpt, categories, web
 * address, full text) is boiled down to a short code, the "fingerprint", kept
 * in the Sync Fingerprint column. Any edit gives a different code. To force a
 * row to refresh, clear its Sync Fingerprint and run the sync.
 */

const crypto = require("crypto");
const {
  stripHtml, toRichText, htmlToNotionBlocks, otherLinkBlocks, makeReplacePageBody
} = require("./notion-helpers");
const { fetchText } = require("./fetch-text");

const DELAY_MS = 250; // pause between Notion updates, to stay within its limits

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function plainText(richText) {
  return (richText || []).map((r) => r.plain_text).join("");
}

// ─── Squarespace ────────────────────────────────────────────────────────────

/**
 * Fetch every post in the blog, including its full text. Squarespace sends
 * about 20 at a time, so keep going until there are no more pages.
 */
async function fetchPosts(siteUrl, blogSlug) {
  console.log(`Fetching posts from ${blogSlug} on Squarespace...`);
  const posts = [];
  let offset = null;

  do {
    const url = `${siteUrl}/${blogSlug}?format=json${offset ? `&offset=${offset}` : ""}`;
    const data = JSON.parse(await fetchText(url));
    const publicUrl = data.website?.baseUrl || siteUrl;
    for (const item of data.items || []) posts.push(readPost(item, publicUrl));
    offset = data.pagination?.nextPageOffset || null;
  } while (offset);

  // An empty list means something is wrong, not that every post was deleted
  if (posts.length === 0) {
    throw new Error(`No posts found in ${blogSlug}. Has the blog been renamed or hidden?`);
  }
  console.log(`Found ${posts.length} posts on Squarespace.`);
  return posts;
}

/** Keep the parts of a Squarespace post that we copy, and fingerprint them */
function readPost(item, publicUrl) {
  const postUrl = `${publicUrl}${item.fullUrl}`;
  const bodyHtml = item.body || item.excerpt || "";
  const blocks = htmlToNotionBlocks(bodyHtml, postUrl);
  blocks.push(...otherLinkBlocks(bodyHtml, blocks, postUrl));

  const post = {
    title: item.title.trim(),
    excerpt: stripHtml(item.excerpt || ""),
    url: item.fullUrl,
    categories: (item.categories || []).map((c) => c.trim()),
    blocks,
  };

  // Made from the converted text rather than the raw page code, so behind-the-
  // scenes design changes by Squarespace don't count as edits.
  const content = JSON.stringify([
    post.title, post.excerpt, post.url, [...post.categories].sort(), post.blocks,
  ]);
  const hash = crypto.createHash("sha256").update(content).digest("hex").slice(0, 16);

  // Squarespace's permanent ID for the post goes first, so a post can still be
  // matched to its row after its title and web address change.
  return { ...post, id: item.id, fingerprint: `${item.id}:${hash}` };
}

/** Is this post really gone? True only if the website itself says "not found" */
async function isGone(siteUrl, path) {
  try {
    await fetchText(`${siteUrl}${path}`);
    return false;
  } catch (err) {
    if (err.status === 404 || err.status === 410) return true;
    throw err;
  }
}

// ─── Notion ─────────────────────────────────────────────────────────────────

/** Stop with clear instructions if the database is missing a column we need */
async function checkColumns(notion, databaseId, titleColumn) {
  const needed = {
    [titleColumn]: "title",
    "Excerpt": "rich_text",
    "Categories": "multi_select",
    "Squarespace URL": "url",
    "Last Synced": "date",
    "Version Notes": "rich_text",
    "Sync Fingerprint": "rich_text",
    "Removed From Website": "date",
  };
  const names = { rich_text: "Text", multi_select: "Multi-select", url: "URL", date: "Date", title: "Title" };

  const { properties } = await notion.databases.retrieve({ database_id: databaseId });
  const problems = Object.entries(needed)
    .filter(([name, type]) => properties[name]?.type !== type)
    .map(([name, type]) => `"${name}" (type: ${names[type]})`);
  if (problems.length > 0) {
    throw new Error(
      `The Notion database is missing these columns, or they have the wrong type: ${problems.join(", ")}. ` +
      "Add or fix them in Notion, then run the sync again. Nothing was changed."
    );
  }
}

async function fetchRows(notion, databaseId) {
  console.log("Fetching existing rows from Notion...");
  const rows = [];
  let cursor = undefined;

  do {
    const response = await notion.databases.query({
      database_id: databaseId,
      start_cursor: cursor,
      page_size: 100,
    });
    for (const page of response.results) {
      const props = page.properties;
      if (!props["Squarespace URL"]?.url) continue; // not a synced row
      const fingerprint = plainText(props["Sync Fingerprint"]?.rich_text);
      rows.push({
        pageId: page.id,
        url: props["Squarespace URL"].url,
        excerpt: plainText(props["Excerpt"]?.rich_text),
        versionNotes: plainText(props["Version Notes"]?.rich_text),
        fingerprint,
        postId: fingerprint.includes(":") ? fingerprint.split(":")[0] : null,
        removedOn: props["Removed From Website"]?.date?.start || null,
      });
    }
    cursor = response.has_more ? response.next_cursor : undefined;
  } while (cursor);

  console.log(`Found ${rows.length} existing rows in Notion.`);
  return rows;
}

function buildProperties(post, titleColumn) {
  return {
    [titleColumn]: { title: [{ type: "text", text: { content: post.title } }] },
    "Excerpt": { rich_text: toRichText(post.excerpt) },
    "Categories": { multi_select: post.categories.map((name) => ({ name })) },
    "Squarespace URL": { url: post.url },
    "Last Synced": { date: { start: new Date().toISOString() } },
    "Removed From Website": { date: null },
  };
}

const today = () => new Date().toISOString().split("T")[0];
const fingerprintProperty = (post) => ({ "Sync Fingerprint": { rich_text: toRichText(post.fingerprint) } });

/** Put the old excerpt at the top of the row's Version Notes */
function addVersionNote(row) {
  const entry = `[${today()}] ${row.excerpt}`;
  return row.versionNotes ? `${entry}\n\n---\n\n${row.versionNotes}` : entry;
}

// ─── Matching ───────────────────────────────────────────────────────────────

/**
 * Pair each post with its Notion row: by permanent ID if the row has one,
 * otherwise by web address. Returns a Map of post → row (or undefined if new).
 */
function matchPosts(posts, rows) {
  const postIds = new Set(posts.map((post) => post.id));
  const rowsById = new Map(rows.filter((row) => row.postId).map((row) => [row.postId, row]));
  const matches = new Map();
  for (const post of posts) {
    // Skip a row at this address if it belongs to a different post that still exists
    const byUrl = rows.find(
      (row) => row.url === post.url && (!row.postId || row.postId === post.id || !postIds.has(row.postId))
    );
    matches.set(post, rowsById.get(post.id) || byUrl);
  }
  return matches;
}

// ─── Main ───────────────────────────────────────────────────────────────────

/**
 * settings:
 *   name         – shown in the log, e.g. "Glossary Sync"
 *   notion       – Notion client
 *   databaseId   – Notion database ID
 *   siteUrl      – e.g. https://www.yuenyuenang.org (no trailing slash)
 *   blogSlug     – the blog's address on Squarespace, e.g. "glossary-index"
 *   titleColumn  – name of the database's title column
 */
async function syncBlog({ name, notion, databaseId, siteUrl, blogSlug, titleColumn }) {
  console.log(`=== ${name} Start ===\n`);
  const replacePageBody = makeReplacePageBody(notion, sleep);

  await checkColumns(notion, databaseId, titleColumn);
  const posts = await fetchPosts(siteUrl, blogSlug);
  const rows = await fetchRows(notion, databaseId);
  const matches = matchPosts(posts, rows);

  const counts = { created: 0, updated: 0, unchanged: 0, removed: 0 };
  const failed = [];

  // 1. Posts on the website. A problem with one doesn't stop the others.
  for (const [post, row] of matches) {
    const isUnchanged =
      row && row.fingerprint === post.fingerprint && row.excerpt === post.excerpt && !row.removedOn;
    if (isUnchanged) {
      counts.unchanged++;
      continue;
    }

    try {
      if (row) {
        console.log(`  ✎ Updating: "${post.title}"`);
        if (post.blocks.length > 0) {
          await replacePageBody(row.pageId, post.blocks);
        } else {
          console.warn("    ⚠ This post has no text on the website, so the text in Notion was left alone.");
        }
        // The fingerprint is saved last, so a failed update is tried again next run
        await notion.pages.update({
          page_id: row.pageId,
          properties: {
            ...buildProperties(post, titleColumn),
            ...(row.excerpt !== post.excerpt && row.excerpt
              ? { "Version Notes": { rich_text: toRichText(addVersionNote(row)) } }
              : {}),
            ...fingerprintProperty(post),
          },
        });
        counts.updated++;
      } else {
        console.log(`  ✚ Creating: "${post.title}"`);
        const page = await notion.pages.create({
          parent: { database_id: databaseId },
          properties: buildProperties(post, titleColumn),
          children: post.blocks.slice(0, 100), // Notion's limit per request
        });
        if (post.blocks.length > 100) await replacePageBody(page.id, post.blocks);
        await notion.pages.update({ page_id: page.id, properties: fingerprintProperty(post) });
        counts.created++;
      }
    } catch (err) {
      console.error(`  ✗ Failed: "${post.title}": ${err.message}`);
      failed.push(post.title);
    }
    await sleep(DELAY_MS);
  }

  // 2. Rows whose post is no longer in the blog
  const matchedRows = new Set(matches.values());
  const liveUrls = new Set(posts.map((post) => post.url));
  for (const row of rows) {
    if (matchedRows.has(row) || row.removedOn || liveUrls.has(row.url)) continue;
    if (!row.url.startsWith(`/${blogSlug}/`)) continue; // added by hand, not by this sync

    try {
      if (await isGone(siteUrl, row.url)) {
        console.log(`  ⊘ Removed from website: ${row.url}`);
        await notion.pages.update({
          page_id: row.pageId,
          properties: { "Removed From Website": { date: { start: today() } } },
        });
        counts.removed++;
      } else {
        console.warn(`  ⚠ ${row.url} is missing from the blog's list, but its page still opens. Left as it is.`);
      }
    } catch (err) {
      console.error(`  ✗ Could not check or mark ${row.url}: ${err.message}`);
      failed.push(row.url);
    }
    await sleep(DELAY_MS);
  }

  console.log("\n=== Sync Complete ===");
  console.log(`  ✚ Created:   ${counts.created}`);
  console.log(`  ✎ Updated:   ${counts.updated}`);
  console.log(`  ✓ Unchanged: ${counts.unchanged}`);
  console.log(`  ⊘ Removed:   ${counts.removed}`);
  console.log(`  ✗ Failed:    ${failed.length}`);

  if (failed.length > 0) {
    // Turns the GitHub run red so someone notices
    throw new Error(`${failed.length} item(s) failed and will be tried again next run: ${failed.join(", ")}`);
  }
}

module.exports = { syncBlog };
