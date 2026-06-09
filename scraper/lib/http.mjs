// Polite HTTP fetching with retries. Every fetch returns a result object that
// explains what happened, so callers can log a clear, human-readable skip reason
// instead of leaking a stack trace.

import { setTimeout as sleep } from "node:timers/promises";

const USER_AGENT =
  "LCDA-QA-Scraper/0.1 (Liberty County Development Authority data tool; +https://comegrow.global)";

// Redact secrets from URLs before they are logged or written to run-log files.
export function redactUrl(u) {
  return String(u).replace(
    /([?&](?:key|api_key|apikey|token|registrationkey|userid)=)[^&#]*/gi,
    "$1***",
  );
}

/**
 * Fetch a URL as text. Retries on network errors and 5xx with linear backoff.
 * @returns {Promise<{url:string, ok:boolean, status:number, text:string, bytes:number, ms:number, error?:string}>}
 */
export async function fetchText(url, { log, retries = 3, timeoutMs = 30000 } = {}) {
  let lastErr = "";
  for (let attempt = 1; attempt <= retries; attempt++) {
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
        signal: controller.signal,
        redirect: "follow",
      });
      const text = await res.text();
      clearTimeout(timer);
      const ms = Date.now() - started;
      const bytes = Buffer.byteLength(text, "utf8");

      if (!res.ok) {
        lastErr = `HTTP ${res.status}`;
        log?.warn(`Fetch ${redactUrl(url)} -> HTTP ${res.status} (attempt ${attempt}/${retries})`);
        if (attempt < retries && res.status >= 500) {
          await sleep(1000 * attempt);
          continue;
        }
        return { url, ok: false, status: res.status, text, bytes, ms, error: lastErr };
      }

      log?.info(`Fetched ${redactUrl(url)} -> ${res.status} (${fmtBytes(bytes)} in ${ms} ms)`);
      return { url, ok: true, status: res.status, text, bytes, ms };
    } catch (err) {
      clearTimeout(timer);
      lastErr =
        err?.name === "AbortError"
          ? `timed out after ${timeoutMs} ms`
          : err?.message ?? String(err);
      log?.warn(`Fetch ${redactUrl(url)} failed: ${lastErr} (attempt ${attempt}/${retries})`);
      if (attempt < retries) {
        await sleep(1000 * attempt);
        continue;
      }
      return { url, ok: false, status: 0, text: "", bytes: 0, ms: Date.now() - started, error: lastErr };
    }
  }
  return { url, ok: false, status: 0, text: "", bytes: 0, ms: 0, error: lastErr || "unknown error" };
}

export function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Politeness pause between requests. */
export const politeDelay = (ms) => sleep(ms);
