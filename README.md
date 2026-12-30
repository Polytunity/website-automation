# Website Automation

Scripts that copy content from Yuen Yuen Ang's website ([yuenyuenang.org](https://www.yuenyuenang.org), built on Squarespace) into the research team's Notion.

If you don't code, start with the team's **Website Automation Guide** in Notion. This README is the technical reference.

---

## Overview

| Automation | What it does | Schedule (UTC) | Script | Workflow |
|---|---|---|---|---|
| Glossary Sync | Copies glossary posts to the Glossary database | Daily, 8:00 | `scripts/glossary-sync/sync.js` | `glossary-sync.yml` |
| Media & Uptake Sync | Copies Media & Uptake posts to their own database | Daily, 8:00 | `scripts/media-sync/media-sync.js` | `media-sync.yml` |
| Website Backup | Copies the text and links of listed pages to the Website Backup database | 1st of Jan, Mar, May, Jul, Sep and Nov, 9:00 | `scripts/website-backup/backup.js` | `website-backup.yml` |

GitHub Actions runs all three. Scheduled runs often start late, sometimes by several hours.

**Content only flows one way, from Squarespace to Notion.** Edits made in Notion never reach the website, and synced fields and page text can be overwritten.

```
Squarespace blogs                     Notion
  /glossary-index      ── daily ──▶     Glossary database
  /media-uptake-index  ── daily ──▶     Media & Uptake database

Squarespace pages
  sitemap + page list  ── every 2 months ──▶  Website Backup database
```

---

## How the syncs work

Both syncs use the same code, `scripts/shared/blog-sync.js`. Their own files only hold settings, such as the blog address and database.

| On the website | In Notion |
|---|---|
| New post | A row is created with the full text |
| Any edit to the title, excerpt, categories, web address, full text or links | The page text is replaced and the row is updated |
| Excerpt edited | As above, and the old excerpt is added to **Version Notes** with the date |
| Post deleted | The row is kept, and **Removed From Website** is set to the date it was noticed |
| Deleted post comes back | **Removed From Website** is cleared |
| No change | Nothing |

**How changes are detected.** Everything that gets copied is turned into a short code, stored in **Sync Fingerprint**. If the code no longer matches, the row is updated. Design changes on Squarespace don't count as edits. The fingerprint also holds Squarespace's permanent ID for the post, so a row is still matched after its web address changes.

**To force a row to refresh,** clear its Sync Fingerprint and run the sync.

**Changing how text is converted** (in `notion-helpers.js`) also changes the fingerprints, so the next run refreshes every affected row. That is expected.

**If something fails,** the other posts still sync, the failed ones are tried again next run, and the run is marked as failed. A post is only marked as removed if the website says its page is not found.

## How the backup works

1. Reads the website's sitemap and picks out the pages in `PAGES_TO_BACKUP`, a list near the top of `backup.js`.
2. Loads each page, trying up to three times.
3. Replaces that page's content in Notion. The new copy is added before the old one is removed.

If a page won't load or has no text, its existing backup is kept, the other pages continue, and the run is marked as failed with the page named in the log. Listed pages that aren't in the sitemap are skipped with a warning.

**To add or remove a page,** edit `PAGES_TO_BACKUP`. The page must appear in the [sitemap](https://www.yuenyuenang.org/sitemap.xml).

### What is and isn't copied

This applies to the syncs as well.

- **Copied:** large and medium headings (H1 to H3), paragraphs, lists, quotes, bold, italics, line breaks and links. Links from buttons, images and other places outside the text are listed at the end under "Other links on this page".
- **Not copied:** images, videos, layout, H4 headings, and text that isn't in one of the formats above.
- **Email links** keep their visible text only.
- **Sources page:** its publication list isn't in a format the script copies as text, so its backup is incomplete.
- **Only the latest backup is kept.** Duplicate the database before a major website change.

---

## Setup

### GitHub Actions secrets

Set these under **Settings → Secrets and variables → Actions**.

| Secret | Used by | Value |
|---|---|---|
| `SQUARESPACE_URL` | All | `https://www.yuenyuenang.org`, with no slash at the end |
| `NOTION_GLOSSARY_KEY` | Glossary Sync, utilities | Notion connection key |
| `NOTION_DATABASE_ID` | Glossary Sync, utilities | Glossary database ID |
| `NOTION_MEDIA_KEY` | Media & Uptake Sync | Notion connection key |
| `NOTION_MEDIA_DB_ID` | Media & Uptake Sync | Media & Uptake database ID |
| `NOTION_BACKUP_KEY` | Website Backup | Notion connection key |
| `NOTION_BACKUP_DB_ID` | Website Backup | Website Backup database ID |

Each Notion connection must also be given access to its database in Notion.

### Notion columns

Names and types must match exactly. You can add other columns; the scripts leave them alone.

**Glossary** and **Media & Uptake**

| Column | Type | Notes |
|---|---|---|
| Term (Glossary) or Title (Media & Uptake) | Title | |
| Excerpt | Text | |
| Categories | Multi-select | |
| Squarespace URL | URL | Matches the row to its post. Don't edit |
| Last Synced | Date | When the row was last updated, not last checked |
| Version Notes | Text | Old excerpts, newest first |
| Sync Fingerprint | Text | Clear it to force a refresh. Don't edit otherwise |
| Removed From Website | Date | |

The Glossary also has **Idea Level**, **Derived From (Genealogy)** and **Related Terms (Concept Constellation)**. The team manages these in Notion, and the sync doesn't touch them.

**Website Backup**

| Column | Type |
|---|---|
| Page Title | Title |
| Page URL | URL |
| Last Backed Up | Date |

---

## Running the scripts

### On GitHub

**Actions → choose the workflow → Run workflow.** There is no test mode: every run writes to the real databases. The end of the log shows what was created, updated or failed.

### On your computer

You need Node.js 20.6 or later. Create a file called `.env` in this folder with the values from the table above, one per line, such as `NOTION_DATABASE_ID=...`. Git ignores this file. Never commit it.

```bash
npm install
node --env-file=.env scripts/glossary-sync/sync.js
node --env-file=.env scripts/media-sync/media-sync.js
node --env-file=.env scripts/website-backup/backup.js
```

### Tests

These don't contact Squarespace or Notion, so they are safe to run at any time. Run them before merging a change.

```bash
node --test scripts/shared/*.test.js
```

---

## Troubleshooting

| Problem | What to do |
|---|---|
| A workflow says **Disabled** | GitHub [turns off schedules](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows) in public repositories after 60 days without activity. Open the workflow and click **Enable workflow** |
| "The Notion database is missing these columns" | Add or fix the columns named in the message |
| "Missing required environment variables" | Check the secret names above |
| "API token is invalid" | Replace the connection key in the GitHub secrets |
| "Could not find database" | Give the Notion connection access to the database, then check the ID |
| "No posts found" | The blog was renamed or hidden. Its address is `blogSlug` in the sync's script |
| "Not in the sitemap, so not backed up" | If the page is gone for good, remove it from `PAGES_TO_BACKUP` |
| "The page loaded but no text was found on it" | Check the page on the website, then run the backup again |

---

## Files

```
.github/workflows/          Schedules for the three automations
scripts/
  glossary-sync/sync.js       Glossary Sync settings
  media-sync/media-sync.js    Media & Uptake Sync settings
  website-backup/backup.js    Website Backup, including the page list
  shared/
    blog-sync.js              The steps both syncs follow
    fetch-text.js             Loads web pages, with retries
    notion-helpers.js         Converts web pages to Notion content
    *.test.js                 Tests
  utilities/                  One-off scripts (see below)
api/api-graph.js            Old glossary map code (see below)
nodes.json, edges.json      Old glossary map data
*.csv                       Data for the one-off scripts
```

### One-off utilities

These were used to set up the Glossary database and don't run on a schedule. **The first two overwrite what the team has entered in Notion,** so don't rerun them without checking the CSV files first.

| Script | What it does |
|---|---|
| `populate-idea-levels.js` | Sets Idea Level from `idea_levels_corrected.csv` |
| `populate-relations.js` | Sets Derived From and Related Terms from `glossary_graph_columns.csv` |
| `export-graph.js` | Saves the glossary's terms and connections to `nodes.json` and `edges.json` |

### Glossary map

The map code (`api/api-graph.js`, `export-graph.js`, `nodes.json` and `edges.json`) is being replaced by maps built in Notion and embedded on the website. It will be cleaned up later. Don't build on it.

### Sources page

The publication list on the website's Sources page comes from a separate Notion database, through a service hosted on Vercel. That code is not in this repository.
