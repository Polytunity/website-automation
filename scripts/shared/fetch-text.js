/**
 * fetch-text.js
 * Loads a web address, retrying if the site is slow or briefly down.
 * Used by the glossary sync, media & uptake sync and website backup.
 */

const MAX_ATTEMPTS = 3; // tries before giving up
const RETRY_DELAY_MS = 5000; // wait before the 2nd try; doubled before the 3rd
const TIMEOUT_MS = 30000; // give up on a request after 30 seconds

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Returns the text at a web address. Throws an error if it can't be loaded;
 * error.status holds the website's error code (e.g. 404), if it gave one.
 */
async function fetchText(url, headers = {}) {
  for (let attempt = 1; ; attempt++) {
    let problem;
    let status;
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.ok) return await res.text();
      status = res.status;
      problem = `the website returned error ${status}`;
    } catch (err) {
      problem = err.name === "TimeoutError" ? "the website took too long to respond" : err.message;
    }

    // Errors like "not found" won't fix themselves, so only retry the others
    const canRetry = !status || status === 429 || status >= 500;
    if (!canRetry || attempt === MAX_ATTEMPTS) {
      const error = new Error(`Could not load ${url}: ${problem}`);
      error.status = status;
      throw error;
    }
    console.warn(`  ⚠ Attempt ${attempt} failed (${problem}). Trying again...`);
    await sleep(RETRY_DELAY_MS * attempt);
  }
}

module.exports = { fetchText };
