/**
 * populate-idea-levels.js
 * One-off utility: sets the "Idea Level" select property on each
 * Glossary database row from idea_levels_corrected.csv.
 *
 * Run from repo root:
 *   node scripts/utilities/populate-idea-levels.js
 */

require("dotenv").config();
const { Client } = require("@notionhq/client");
const fs = require("fs");
const path = require("path");

const NOTION_API_KEY = process.env.NOTION_GLOSSARY_KEY;
const NOTION_DATABASE_ID = process.env.NOTION_DATABASE_ID;
const CSV_PATH = path.join(__dirname, "../../idea_levels_corrected.csv");
const DELAY_MS = 300;

const notion = new Client({ auth: NOTION_API_KEY });

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalize(str) {
  return str
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseCSV(content) {
  const lines = content.trim().split("\n");
  return lines.slice(1).map((line) => {
    const comma = line.indexOf(",");
    return {
      term: line.slice(0, comma).trim(),
      ideaLevel: line.slice(comma + 1).trim(),
    };
  });
}

async function populate() {
  console.log("=== Populate Idea Levels ===\n");

  if (!NOTION_API_KEY || !NOTION_DATABASE_ID) {
    throw new Error("Missing NOTION_GLOSSARY_KEY or NOTION_DATABASE_ID.");
  }

  // 1. Parse CSV
  const csvContent = fs.readFileSync(CSV_PATH, "utf-8");
  const rows = parseCSV(csvContent);
  console.log(`Parsed ${rows.length} rows from CSV.\n`);

  // Build lookup map: normalized term → idea level
  const levelMap = new Map();
  for (const row of rows) {
    levelMap.set(normalize(row.term), row.ideaLevel);
  }

  // 2. Fetch all Notion pages
  console.log("Fetching Notion rows...");
  const pages = [];
  let cursor = undefined;
  do {
    const res = await notion.databases.query({
      database_id: NOTION_DATABASE_ID,
      start_cursor: cursor,
      page_size: 100,
    });
    pages.push(...res.results);
    cursor = res.has_more ? res.next_cursor : undefined;
  } while (cursor);
  console.log(`Found ${pages.length} rows.\n`);

  // 3. Update each row
  let updated = 0;
  let skipped = 0;

  for (const page of pages) {
    const title = page.properties["Term"]?.title
      ?.map((t) => t.plain_text)
      .join("") ?? "";

    if (!title) continue;

    const key = normalize(title);
    let ideaLevel = levelMap.get(key);

    // Fuzzy fallback
    if (!ideaLevel) {
      for (const [csvKey, level] of levelMap.entries()) {
        if (key.includes(csvKey) || csvKey.includes(key)) {
          ideaLevel = level;
          break;
        }
      }
    }

    if (!ideaLevel) {
      console.warn(`⚠ No match found for: "${title}" — skipping`);
      skipped++;
      continue;
    }

    try {
      await notion.pages.update({
        page_id: page.id,
        properties: {
          "Idea Level": {
            select: { name: ideaLevel },
          },
        },
      });
      console.log(`  ✓ "${title}" → ${ideaLevel}`);
      updated++;
    } catch (err) {
      console.error(`  ✗ Failed for "${title}": ${err.message}`);
      skipped++;
    }

    await sleep(DELAY_MS);
  }

  console.log("\n=== Done ===");
  console.log(`  ✓ Updated: ${updated}`);
  console.log(`  ✗ Skipped: ${skipped}`);
}

populate().catch((err) => {
  console.error("Script failed:", err);
  process.exit(1);
});