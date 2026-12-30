/**
 * media-sync.js
 * Copies the Media & Uptake entries from Squarespace to Notion.
 *
 * This file only holds the settings. The steps are in
 * scripts/shared/blog-sync.js, which the glossary sync also uses.
 *
 * Environment variables (set as GitHub Actions secrets):
 *   NOTION_MEDIA_KEY – Notion integration secret for the Media & Uptake database
 *   NOTION_MEDIA_DB_ID – Notion database ID
 *   SQUARESPACE_URL – e.g. https://www.yuenyuenang.org (no trailing slash)
 */

const { Client } = require("@notionhq/client");
const { syncBlog } = require("../shared/blog-sync");

const { NOTION_MEDIA_KEY, NOTION_MEDIA_DB_ID, SQUARESPACE_URL } = process.env;

async function main() {
  if (!NOTION_MEDIA_KEY || !NOTION_MEDIA_DB_ID || !SQUARESPACE_URL) {
    throw new Error(
      "Missing required environment variables: NOTION_MEDIA_KEY, NOTION_MEDIA_DB_ID, SQUARESPACE_URL"
    );
  }

  await syncBlog({
    name: "Media & Uptake Sync",
    notion: new Client({ auth: NOTION_MEDIA_KEY }),
    databaseId: NOTION_MEDIA_DB_ID,
    siteUrl: SQUARESPACE_URL,
    blogSlug: "media-uptake-index", // the blog's address on Squarespace
    titleColumn: "Title", // name of the title column in Notion
  });
}

main().catch((err) => {
  console.error("Sync failed:", err);
  process.exit(1);
});
