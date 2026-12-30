/**
 * backup.js
 * Squarespace Website → Notion Backup Script
 *
 * What this does:
 *  1. Fetches the sitemap from Squarespace
 *  2. Filters to only top-level pages (excludes blog index entries like
 *     glossary-index/*, awards-index/*, etc. which are already in Notion)
 *  3. For each page, fetches full text content via ?format=json
 *  4. Collects image URLs from the sitemap (no extra fetches needed)
 *  5. Creates or updates a Notion page for each website page, with:
 *     - Text content written as paragraph blocks in the page body
 *     - Image URLs stored as bookmark blocks
 *     - Last backed up timestamp and source URL as properties
 *  6. If a page fails to load or has no text, leaves its existing backup alone,
 *     carries on with the other pages, and marks the run as failed at the end
 *
 * Schedule: runs every two months via GitHub Actions (see backup-website.yml)
 *
 * Environment variables (GitHub Actions secrets):
 *   NOTION_BACKUP_KEY      - Notion integration secret for backup database
 *   NOTION_BACKUP_DB_ID    - Notion database ID for the website backup
 *   SQUARESPACE_URL        - e.g. https://www.yuenyuenang.org (no trailing slash)
 */

const { Client } = require("@notionhq/client");

// ─── Config ────────────────────────────────────────────────────────────────

const NOTION_BACKUP_KEY = process.env.NOTION_BACKUP_KEY;
const NOTION_BACKUP_DB_ID = process.env.NOTION_BACKUP_DB_ID;
const SQUARESPACE_URL = process.env.SQUARESPACE_URL;

const DELAY_MS = 300;
const MAX_ATTEMPTS = 3; // tries per page before giving up
const RETRY_DELAY_MS = 5000; // wait before the 2nd try; doubled before the 3rd
const TIMEOUT_MS = 30000; // give up on a request after 30 seconds

const notion = new Client({ auth: NOTION_BACKUP_KEY });

const { htmlToNotionBlocks, otherLinkBlocks, toRichText, makeReplacePageBody } = require("../shared/notion-helpers");

// ─── Pages to back up ──────────────────────────────────────────────────────

/**
 * These are the top-level pages we want to back up.
 * Blog index entries (glossary-index/*, awards-index/*, etc.) are excluded
 * because they are already tracked in dedicated Notion databases.
 *
 * Add or remove slugs here if the site structure changes.
 */
const PAGES_TO_BACKUP = new Set([
  "/home",
  "/awards",
  "/awards-index",
  "/book-review-index",
  "/contact",
  "/teach",
  "/inet-lecture",
  "/polytunity",
  "/aim",
  "/adaptive-pe",
  "/chinainsights",
  "/paradigm",
  "/how-china-escaped-the-poverty-trap",
  "/china-gilded-age",
  "/glossary",
  "/directed-improvisation-with-ai",
  "/media-uptake",
]);

// ─── Utilities ─────────────────────────────────────────────────────────────

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const replacePageBody = makeReplacePageBody(notion, sleep);

/**
 * Fetch a web address and return its text, retrying if the site is slow or
 * briefly down. Throws an error if it still can't be loaded.
 */
async function fetchText(url, headers = {}) {
  for (let attempt = 1; ; attempt++) {
    let problem;
    let canRetry = true;
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.ok) return await res.text();
      problem = `the website returned error ${res.status}`;
      canRetry = res.status === 429 || res.status >= 500; // e.g. "not found" won't fix itself
    } catch (err) {
      problem = err.name === "TimeoutError" ? "the website took too long to respond" : err.message;
    }

    if (!canRetry || attempt === MAX_ATTEMPTS) {
      throw new Error(`Could not load ${url}: ${problem}`);
    }
    console.warn(`  ⚠ Attempt ${attempt} failed (${problem}). Trying again...`);
    await sleep(RETRY_DELAY_MS * attempt);
  }
}

/** Decode HTML entities to plain text */
function decodeEntities(str) {
  if (!str) return "";
  return str
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&ldquo;/g, "\u201C")
    .replace(/&rdquo;/g, "\u201D")
    .replace(/&mdash;/g, "\u2014")
    .replace(/&ndash;/g, "\u2013")
    .replace(/&hellip;/g, "…");
}

/** Strip HTML tags and collapse whitespace to plain text */
function stripHtml(html) {
  if (!html) return "";
  return decodeEntities(html)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// ─── Sitemap parsing ────────────────────────────────────────────────────────

/**
 * Fetch and parse the Squarespace sitemap.
 * Returns a Map: path → [imageUrl, imageUrl, ...]
 *
 * We extract image URLs directly from the sitemap's <image:loc> tags —
 * this avoids an extra fetch per page just to find images.
 */
async function fetchSitemap() {
  const url = `${SQUARESPACE_URL}/sitemap.xml`;
  console.log(`Fetching sitemap from ${url}...`);

  const xml = await fetchText(url);

  // Map of path → array of image URLs
  const sitemapData = new Map();

  // Extract each <url> block
  const urlBlocks = xml.match(/<url>[\s\S]*?<\/url>/g) || [];

  for (const block of urlBlocks) {
    // Get the page location
    const locMatch = block.match(/<loc>(.*?)<\/loc>/);
    if (!locMatch) continue;

    const fullUrl = locMatch[1].trim();
    const path = fullUrl.replace(SQUARESPACE_URL, "").replace("https://www.yuenyuenang.org", "");

    // Only keep pages we want to back up
    if (!PAGES_TO_BACKUP.has(path)) continue;

    // Extract all image URLs from this block
    const imageMatches = block.match(/<image:loc>(.*?)<\/image:loc>/g) || [];
    const images = imageMatches.map((m) =>
      m.replace(/<image:loc>/, "").replace(/<\/image:loc>/, "").trim()
    );

    sitemapData.set(path, { fullUrl, images });
  }

  console.log(`Found ${sitemapData.size} pages to back up in sitemap.`);
  if (sitemapData.size === 0) {
    throw new Error("None of the pages to back up are in the sitemap. Check SQUARESPACE_URL and the sitemap.");
  }

  // Usually means a page was deleted, renamed or hidden. Its old backup is kept.
  const missing = [...PAGES_TO_BACKUP].filter((path) => !sitemapData.has(path));
  if (missing.length > 0) {
    console.warn(`⚠ Not in the sitemap, so not backed up: ${missing.join(", ")}`);
    console.warn("  If these pages are gone for good, remove them from PAGES_TO_BACKUP.");
  }

  return sitemapData;
}

// ─── Squarespace page fetching ──────────────────────────────────────────────

/**
 * Fetch the full text content of a single Squarespace page via ?format=json.
 * Squarespace returns structured content blocks — we extract all text from them.
 *
 * Returns the HTML of the main content area. Throws an error if the page
 * can't be loaded, so that a failure is never mistaken for an empty page.
 */
async function fetchPageContent(fullUrl) {
  const html = await fetchText(fullUrl, {
    // Fetch as a browser so Squarespace returns full HTML
    "User-Agent": "Mozilla/5.0 (compatible; backup-bot/1.0)",
    "Accept": "text/html",
  });

  // Extract text from the main content area only — skip nav, footer, scripts
  // Squarespace wraps page content in <main> or <article> or .sqs-layout
  let content = html;

  // Try to isolate main content block
  const mainMatch = html.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
  const articleMatch = html.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
  if (mainMatch) content = mainMatch[1];
  else if (articleMatch) content = articleMatch[1];

  // Remove script/style/nav/footer but KEEP structural HTML tags
  // so htmlToNotionBlocks can parse headings, paragraphs, lists etc.
  content = content
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<nav[\s\S]*?<\/nav>/gi, "")
    .replace(/<footer[\s\S]*?<\/footer>/gi, "")
    .replace(/<header[\s\S]*?<\/header>/gi, "");

  return content; // return HTML, not stripped text
}

// ─── Notion fetching ────────────────────────────────────────────────────────

/**
 * Fetch all existing backup rows from Notion, keyed by page path.
 * Returns a Map: path → { notionPageId }
 */
async function fetchExistingBackups() {
  console.log("Fetching existing backups from Notion...");

  const rows = new Map();
  let cursor = undefined;

  do {
    const response = await notion.databases.query({
      database_id: NOTION_BACKUP_DB_ID,
      start_cursor: cursor,
      page_size: 100,
    });

    for (const page of response.results) {
      const urlProp = page.properties["Page URL"]?.url;
      if (!urlProp) continue;

      // Extract path from stored URL for keying
      const path = urlProp.replace(SQUARESPACE_URL, "").replace("https://www.yuenyuenang.org", "");
      rows.set(path, { notionPageId: page.id });
    }

    cursor = response.has_more ? response.next_cursor : undefined;
  } while (cursor);

  console.log(`Found ${rows.size} existing backups in Notion.`);
  return rows;
}

// ─── Notion writing ─────────────────────────────────────────────────────────

/** Row-level properties for the backup database */
function buildProperties(title, fullUrl) {
  return {
    "Page Title": {
      title: [{ type: "text", text: { content: title } }],
    },
    "Page URL": {
      url: fullUrl,
    },
    "Last Backed Up": {
      date: { start: new Date().toISOString() },
    },
  };
}

/**
 * Build Notion blocks from page content text and image URLs.
 *
 * Structure:
 *   - A heading block labelling the content section
 *   - Paragraph blocks for the text content (chunked to 2000 chars)
 *   - A list of links that sit outside the text, such as buttons
 *   - A divider
 *   - A heading block labelling the images section
 *   - Bookmark blocks for each image URL
 */
function buildPageBlocks(contentHtml, imageUrls, pageUrl) {
  const blocks = [];

  // ── Text content as formatted blocks ─────────────────────────────────────
  blocks.push({
    object: "block",
    type: "heading_2",
    heading_2: { rich_text: [{ type: "text", text: { content: "Page Content" } }] },
  });

  const contentBlocks = htmlToNotionBlocks(contentHtml, pageUrl);
  if (!contentBlocks.some((block) => block.type !== "divider")) {
    throw new Error("The page loaded but no text was found on it");
  }
  blocks.push(...contentBlocks);

  // ── Links outside the text (buttons, linked images) ──────────────────────
  blocks.push(...otherLinkBlocks(contentHtml, contentBlocks, pageUrl));

  // ── Images ────────────────────────────────────────────────────────────────
  /*
  if (imageUrls.length > 0) {
    blocks.push({ object: "block", type: "divider", divider: {} });
    blocks.push({
      object: "block",
      type: "heading_2",
      heading_2: { rich_text: [{ type: "text", text: { content: `Images (${imageUrls.length})` } }] },
    });
    for (const url of imageUrls) {
      blocks.push({
        object: "block",
        type: "image",
        image: { type: "external", external: { url } },
      });
    }
  }
  */

  return blocks;
}

async function createBackupPage(title, fullUrl, blocks) {
  console.log(`  ✚ Creating backup: "${title}"`);

  const page = await notion.pages.create({
    parent: { database_id: NOTION_BACKUP_DB_ID },
    properties: buildProperties(title, fullUrl),
    children: blocks.slice(0, 100),
  });

  if (blocks.length > 100) {
    await replacePageBody(page.id, blocks);
  }
}

async function updateBackupPage(notionPageId, title, fullUrl, blocks) {
  console.log(`  ✎ Updating backup: "${title}"`);

  await replacePageBody(notionPageId, blocks);

  // Last, so that "Last Backed Up" only changes once the content is saved
  await notion.pages.update({
    page_id: notionPageId,
    properties: buildProperties(title, fullUrl),
  });
}

// ─── Main backup logic ──────────────────────────────────────────────────────

async function backup() {
  console.log("=== Website Backup Start ===\n");

  if (!NOTION_BACKUP_KEY || !NOTION_BACKUP_DB_ID || !SQUARESPACE_URL) {
    throw new Error(
      "Missing required environment variables: NOTION_BACKUP_KEY, NOTION_BACKUP_DB_ID, SQUARESPACE_URL"
    );
  }

  // 1. Parse sitemap to get pages + image URLs
  const sitemapData = await fetchSitemap();

  // 2. Get existing Notion backup rows
  const existingBackups = await fetchExistingBackups();

  let created = 0;
  let updated = 0;
  const failed = [];

  // 3. Process each page. A problem with one page doesn't stop the others.
  for (const [path, { fullUrl, images }] of sitemapData) {
    console.log(`\nProcessing: ${path}`);
    const existing = existingBackups.get(path);

    try {
      // Fetch page text content
      await sleep(DELAY_MS);
      const contentHtml = await fetchPageContent(fullUrl);

      // Derive a readable title from the path
      const title = path
        .replace("/", "")
        .replace(/-/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase()) || "Home";

      // Build Notion blocks
      const blocks = buildPageBlocks(contentHtml, images, fullUrl);

      // Create or update
      if (!existing) {
        await createBackupPage(title, fullUrl, blocks);
        created++;
      } else {
        await updateBackupPage(existing.notionPageId, title, fullUrl, blocks);
        updated++;
      }
    } catch (err) {
      console.error(`  ✗ Not backed up: ${err.message}`);
      if (existing) console.error("    The copy already in Notion has not been lost.");
      failed.push(path);
    }

    await sleep(DELAY_MS);
  }

  console.log("\n=== Backup Complete ===");
  console.log(`  ✚ Created: ${created}`);
  console.log(`  ✎ Updated: ${updated}`);
  console.log(`  ✗ Failed:  ${failed.length}`);
  console.log(`  Total:     ${sitemapData.size}`);

  if (failed.length > 0) {
    // Turns the GitHub run red so someone notices
    throw new Error(`${failed.length} page(s) could not be backed up: ${failed.join(", ")}`);
  }
}

// Run
backup().catch((err) => {
  console.error("Backup failed:", err);
  process.exit(1);
});