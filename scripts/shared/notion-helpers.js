/**
 * Strip HTML tags and decode common HTML entities to plain text.
 * Squarespace body content comes back as raw HTML — this cleans it up
 * so the definition reads naturally inside Notion.
 */
function decodeEntities(str) {
  return str
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&ldquo;/g, "\u201C")
    .replace(/&rdquo;/g, "\u201D")
    .replace(/&lsquo;/g, "\u2018")
    .replace(/&rsquo;/g, "\u2019")
    .replace(/&mdash;/g, "\u2014")
    .replace(/&ndash;/g, "\u2013")
    .replace(/&hellip;/g, "…");
}

function stripHtml(html) {
  if (!html) return "";
  return decodeEntities(html)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Notion text blocks have a 2000-character limit per element.
 * This splits a long string into an array of rich_text objects that
 * Notion's API will accept.
 */
function toRichText(text) {
  const CHUNK_SIZE = 2000;
  const chunks = [];
  for (let i = 0; i < text.length; i += CHUNK_SIZE) {
    chunks.push({
      type: "text",
      text: { content: text.slice(i, i + CHUNK_SIZE) },
    });
  }
  return chunks.length > 0 ? chunks : [{ type: "text", text: { content: "" } }];
}

// Notion API limits
const MAX_TEXT_LENGTH = 2000; // characters per rich_text item, and per link URL
const MAX_RICH_TEXT_ITEMS = 100; // rich_text items per block

/** Matches any HTML tag: [1] = "/" if closing, [2] = tag name, [3] = attributes */
const TAG_PATTERN = /<(\/?)([a-z][a-z0-9]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;

/** Read one attribute from a tag's attribute string, wherever it appears */
function getAttribute(attributes, name) {
  const match = attributes.match(
    new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i")
  );
  return match ? decodeEntities(match[1] ?? match[2] ?? match[3]).trim() : null;
}

/**
 * Turn a link from the website into a full address Notion will accept.
 *  - "/glossary-index/aim" becomes "https://www.yuenyuenang.org/glossary-index/aim"
 *  - "/https://example.com" (a typo found on some site buttons) loses its first slash
 * Returns null for anything that isn't a web page (mailto:, "#", javascript:...).
 */
function resolveLink(href, baseUrl) {
  if (!href || href === "#") return null;
  const cleaned = href.replace(/^\/+(?=https?:\/\/)/i, "");
  try {
    const url = new URL(cleaned, baseUrl || undefined);
    const isWebLink = url.protocol === "http:" || url.protocol === "https:";
    return isWebLink && url.href.length <= MAX_TEXT_LENGTH ? url.href : null;
  } catch {
    return null; // not a valid address, or a relative link with no baseUrl
  }
}

/**
 * Tidy the line breaks in a list of rich_text items: no spaces around them, and
 * none at the very start or end. Items left empty are removed.
 */
function tidyLineBreaks(segments) {
  let previousEnd = "";
  for (const { text } of segments) {
    text.content = text.content.replace(/ *\n */g, "\n");
    if (previousEnd === "\n") text.content = text.content.replace(/^ +/, "");
    if (text.content) previousEnd = text.content.at(-1);
  }
  const trimBreaks = (list, pattern) => {
    for (const { text } of list) {
      text.content = text.content.replace(pattern, "");
      if (text.content) break; // reached real text
    }
  };
  trimBreaks(segments, /^\n+/);
  trimBreaks([...segments].reverse(), /\n+$/);
  return segments.filter(({ text }) => text.content);
}

/**
 * Convert inline HTML to Notion rich_text, keeping bold, italic, links and line
 * breaks. If there are several paragraphs, each starts on a new line.
 * baseUrl is the address of the page the HTML came from; it is needed to
 * save links to other pages on the same site.
 */
function parseInlineHtml(html, baseUrl) {
  const segments = [];
  let boldDepth = 0;
  let italicDepth = 0;
  let linkUrl = null;

  const addText = (rawText) => {
    // Drop anything tag-like that TAG_PATTERN skipped, such as HTML comments
    const content = decodeEntities(rawText.replace(/<!--[\s\S]*?-->|<[^>]+>/g, ""));
    for (let i = 0; i < content.length; i += MAX_TEXT_LENGTH) {
      segments.push({
        type: "text",
        text: {
          content: content.slice(i, i + MAX_TEXT_LENGTH),
          ...(linkUrl ? { link: { url: linkUrl } } : {}),
        },
        annotations: { bold: boldDepth > 0, italic: italicDepth > 0 },
      });
    }
  };

  // Text is only split where the formatting changes, so collect it until then
  let pendingText = "";
  let lastIndex = 0;
  const source = html || "";

  for (const match of source.matchAll(TAG_PATTERN)) {
    pendingText += source.slice(lastIndex, match.index);
    lastIndex = match.index + match[0].length;

    const isClosing = match[1] === "/";
    const tag = match[2].toLowerCase();
    if (tag === "br" || (tag === "p" && isClosing)) pendingText += "\n";
    const isBold = tag === "strong" || tag === "b";
    const isItalic = tag === "em" || tag === "i";
    if (!isBold && !isItalic && tag !== "a") continue; // other tags are dropped

    addText(pendingText);
    pendingText = "";

    if (isBold) boldDepth = Math.max(0, boldDepth + (isClosing ? -1 : 1));
    if (isItalic) italicDepth = Math.max(0, italicDepth + (isClosing ? -1 : 1));
    if (tag === "a") {
      linkUrl = isClosing ? null : resolveLink(getAttribute(match[3], "href"), baseUrl);
    }
  }

  addText(pendingText + source.slice(lastIndex));
  const tidied = tidyLineBreaks(segments);
  return tidied.length > 0 ? tidied : [{ type: "text", text: { content: "" } }];
}

/** Build one block, or several if the text has more items than Notion allows */
function textBlocks(type, richText) {
  const blocks = [];
  for (let i = 0; i < richText.length; i += MAX_RICH_TEXT_ITEMS) {
    blocks.push({
      object: "block",
      type,
      [type]: { rich_text: richText.slice(i, i + MAX_RICH_TEXT_ITEMS) },
    });
  }
  return blocks;
}

function htmlToNotionBlocks(html, baseUrl) {
  if (!html) return [];
  const blocks = [];
  const flat = html.replace(/[\r\n\t]+/g, " ");
  const blockRegex = /<(h[1-3]|p|ul|ol|blockquote|hr)(\s[^>]*)?>[\s\S]*?<\/\1>|<hr\s*\/?>/gi;
  let match;

  while ((match = blockRegex.exec(flat)) !== null) {
    const raw = match[0];
    const tag = match[1]?.toLowerCase();

    if (tag === "h1" || tag === "h2" || tag === "h3") {
      const innerHtml = raw.replace(/^<h[1-3][^>]*>/i, "").replace(/<\/h[1-3]>$/i, "").trim();
      if (!stripHtml(innerHtml)) continue;
      const level = tag === "h1" ? "heading_1" : tag === "h2" ? "heading_2" : "heading_3";
      // Headings are already bold in Notion, so keep only their links
      const richText = parseInlineHtml(innerHtml, baseUrl).map(({ type, text }) => ({ type, text }));
      blocks.push(...textBlocks(level, richText));
    } else if (tag === "p") {
      const innerHtml = raw.replace(/^<p[^>]*>/i, "").replace(/<\/p>$/i, "").trim();
      if (!innerHtml || /^\s*$/.test(stripHtml(innerHtml))) continue;
      blocks.push(...textBlocks("paragraph", parseInlineHtml(innerHtml, baseUrl)));
    } else if (tag === "ul" || tag === "ol") {
      const type = tag === "ul" ? "bulleted_list_item" : "numbered_list_item";
      const liRegex = /<li[^>]*>([\s\S]*?)<\/li>/gi;
      let li;
      while ((li = liRegex.exec(raw)) !== null) {
        blocks.push(...textBlocks(type, parseInlineHtml(li[1].trim(), baseUrl)));
      }
    } else if (tag === "blockquote") {
      const innerHtml = raw
        .replace(/^<blockquote[^>]*>/i, "")
        .replace(/<\/blockquote>$/i, "")
        .replace(/\s+/g, " ")
        .trim();
      if (!stripHtml(innerHtml)) continue;
      blocks.push(...textBlocks("quote", parseInlineHtml(innerHtml, baseUrl)));
    } else if (!tag || raw.toLowerCase().startsWith("<hr")) {
      blocks.push({ object: "block", type: "divider", divider: {} });
    }
  }
  return blocks;
}

/**
 * Some links sit outside the text htmlToNotionBlocks copies: buttons, linked
 * images, small headings. This returns a list of any links missing from
 * `blocks`, ready to add to the end of the Notion page. Empty if none are missing.
 */
function otherLinkBlocks(html, blocks, baseUrl) {
  const seen = new Set();
  for (const block of blocks) {
    for (const item of block[block.type].rich_text || []) {
      if (item.text.link) seen.add(item.text.link.url);
    }
  }

  const items = [];
  for (const match of (html || "").matchAll(/<a\s((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/a>/gi)) {
    const url = resolveLink(getAttribute(match[1], "href"), baseUrl);
    if (!url || seen.has(url)) continue;
    seen.add(url);

    const imageTag = match[2].match(/<img\b((?:"[^"]*"|'[^']*'|[^'">])*)>/i);
    const label =
      stripHtml(match[2]) ||
      getAttribute(match[1], "aria-label") ||
      (imageTag && getAttribute(imageTag[1], "alt")) ||
      "Link";
    items.push(
      ...textBlocks("bulleted_list_item", [
        { type: "text", text: { content: `${label.slice(0, 200)}: ` } },
        { type: "text", text: { content: url, link: { url } } },
      ])
    );
  }
  if (items.length === 0) return [];

  return [
    ...textBlocks("heading_3", [{ type: "text", text: { content: "Other links on this page" } }]),
    ...items,
  ];
}

/**
 * Returns a function that swaps a Notion page's content for new blocks.
 * The new content is added before the old content is removed, so if Notion
 * fails partway the page still has a complete copy.
 */
function makeReplacePageBody(notion, sleep) {
  const deleteBlocks = async (ids) => {
    for (const id of ids) {
      await notion.blocks.delete({ block_id: id });
      await sleep(50);
    }
  };

  return async function replacePageBody(pageId, blocks) {
    const oldIds = [];
    let cursor = undefined;
    do {
      const res = await notion.blocks.children.list({ block_id: pageId, start_cursor: cursor });
      oldIds.push(...res.results.map((block) => block.id));
      cursor = res.has_more ? res.next_cursor : undefined;
    } while (cursor);

    // 1. Add the new content below the old
    const newIds = [];
    const BATCH_SIZE = 100;
    try {
      for (let i = 0; i < blocks.length; i += BATCH_SIZE) {
        const res = await notion.blocks.children.append({ block_id: pageId, children: blocks.slice(i, i + BATCH_SIZE) });
        newIds.push(...res.results.map((block) => block.id));
        await sleep(100);
      }
    } catch (err) {
      // Take out whatever was added, leaving the old content as it was
      await deleteBlocks(newIds).catch(() => {
        console.warn("  ⚠ Could not tidy up; this page may have some repeated content until the next successful run.");
      });
      throw err;
    }

    // 2. Only now remove the old content
    await deleteBlocks(oldIds);
  };
}

module.exports = {
  decodeEntities,
  stripHtml,
  toRichText,
  parseInlineHtml,
  htmlToNotionBlocks,
  otherLinkBlocks,
  makeReplacePageBody,
};