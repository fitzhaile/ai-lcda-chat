// Registry mapping known page paths to their entity parsers.
// Adding coverage for a new page = add a path here and a parser module.

import { parseParks } from "./parks.mjs";
import { parseEmployers } from "./employers.mjs";
import { parseCostOfLiving, parseMilitary } from "./indicators.mjs";
import { parseStaff } from "./contact.mjs";

// Each known path maps to the dataset section it primarily contributes to
// (used by the --only flag).
export const PATH_SECTION = {
  "/industrial-parks/": "parks",
  "/major-industries/": "employers",
  "/cost-of-living-gpd-income/": "indicators",
  "/military-labor-force/": "indicators",
  "/staff/": "contact",
};

export const KNOWN_PARSER_PATHS = Object.keys(PATH_SECTION);

/**
 * Run the parser(s) registered for a path. Returns an object whose keys are
 * dataset sections (parks/employers/indicators/staff), each an array.
 */
export function runParsers(path, ctx) {
  switch (path) {
    case "/industrial-parks/":
      return { parks: parseParks(ctx.$, ctx) };
    case "/major-industries/":
      return { employers: parseEmployers(ctx.$, ctx) };
    case "/cost-of-living-gpd-income/":
      return { indicators: parseCostOfLiving(ctx.$, ctx) };
    case "/military-labor-force/":
      return { indicators: parseMilitary(ctx.$, ctx) };
    case "/staff/":
      return { staff: parseStaff(ctx.$, ctx) };
    default:
      return {};
  }
}
