/**
 * sync.js
 * Copies the glossary from Squarespace to Notion.
 *
 * This file only holds the settings. The steps are in
 * scripts/shared/blog-sync.js, which the media & uptake sync also uses.
 *
 * Environment variables (set as GitHub Actions secrets):
 *   NOTION_GLOSSARY_KEY – Notion integration secret for the glossary database
 *   NOTION_DATABASE_ID – Notion database ID
 *   SQUARESPACE_URL – e.g. https://www.yuenyuenang.org (no trailing slash)
 */

const { Client } = require("@notionhq/client");
const { syncBlog } = require("../shared/blog-sync");

const { NOTION_GLOSSARY_KEY, NOTION_DATABASE_ID, SQUARESPACE_URL } = process.env;

async function main() {
  if (!NOTION_GLOSSARY_KEY || !NOTION_DATABASE_ID || !SQUARESPACE_URL) {
    throw new Error(
      "Missing required environment variables: NOTION_GLOSSARY_KEY, NOTION_DATABASE_ID, SQUARESPACE_URL"
    );
  }

  await syncBlog({
    name: "Glossary Sync",
    notion: new Client({ auth: NOTION_GLOSSARY_KEY }),
    databaseId: NOTION_DATABASE_ID,
    siteUrl: SQUARESPACE_URL,
    blogSlug: "glossary-index", // the blog's address on Squarespace
    titleColumn: "Term", // name of the title column in Notion
  });
}

main().catch((err) => {
  console.error("Sync failed:", err);
  process.exit(1);
});
