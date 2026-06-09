// Plain-English operator logging for the scraper.
//
// Everything the scraper decides, skips, changes, or fails on is explained in
// readable language. The full run can also be saved to a file so an operator can
// reconstruct exactly what happened, in order, without reading code.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const pad = (n) => String(n).padStart(2, "0");

function stamp() {
  const d = new Date();
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const LEVELS = {
  info: "INFO ",
  step: "STEP ",
  ok: "OK   ",
  warn: "WARN ",
  error: "ERROR",
  change: "CHG  ",
  skip: "SKIP ",
};

// Defense in depth: scrub any known API key/token value from every log line, so
// a secret echoed back in an upstream error response (as BLS does) never lands in
// the console or the saved run-log files.
const SECRET_ENV_KEYS = [
  "ANTHROPIC_API_KEY",
  "CENSUS_API_KEY",
  "BEA_API_KEY",
  "BLS_API_KEY",
  "FRED_API_KEY",
  "EIA_API_KEY",
  "HUD_API_TOKEN",
  "NOAA_CDO_TOKEN",
  "USDA_NASS_API_KEY",
  "SOCRATA_APP_TOKEN",
];

function redactSecrets(msg) {
  let s = String(msg);
  for (const k of SECRET_ENV_KEYS) {
    const v = process.env[k];
    if (v && v.length >= 8) s = s.split(v).join("***");
  }
  return s;
}

export function createLogger() {
  const lines = [];

  function emit(level, msg) {
    const line = `[${stamp()}] ${LEVELS[level] ?? level} ${redactSecrets(msg)}`;
    lines.push(line);
    if (level === "error" || level === "warn") console.error(line);
    else console.log(line);
  }

  return {
    info: (m) => emit("info", m),
    step: (m) => emit("step", m),
    ok: (m) => emit("ok", m),
    warn: (m) => emit("warn", m),
    error: (m) => emit("error", m),
    change: (m) => emit("change", m),
    skip: (m) => emit("skip", m),
    blank: () => {
      lines.push("");
      console.log("");
    },
    /** Save the full run log so the operator can read it later. */
    saveTo(path) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, lines.join("\n") + "\n", "utf8");
      return path;
    },
    get lines() {
      return lines.slice();
    },
  };
}
