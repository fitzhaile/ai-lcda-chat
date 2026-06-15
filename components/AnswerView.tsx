import type { ReactNode } from "react";
// @ts-ignore — JS module
import { formatValue } from "@/lib/render/format.mjs";
import MapBlock from "./MapBlock";
import ChoroplethBlock from "./ChoroplethBlock";
import ChartExhibit from "./ChartExhibit";

type Claim = { id: string; label: string; value: number | null; unit?: string };
type Block = Record<string, any>;
type Result = {
  verified: boolean;
  // null = the engine REFUSED: nothing passed verification, so nothing is shown.
  answer: { summary: string; blocks: Block[]; claims: Claim[]; data_gaps?: string[] } | null;
  verification?: { status?: string; unsupported?: string[] };
  sources_used?: string[];
  grounding?: any[];
  data_availability?: string;
};

const SOURCE_NAMES: Record<string, string> = {
  census: "US Census Bureau",
  bea: "U.S. BEA",
  bls: "U.S. BLS",
  fred: "FRED",
  "lcda-internal": "LCDA",
};

// A source_name usually embeds its own year (e.g. "ACS 1-year 2022 (B19013_001E)"),
// so the same series across years would render as one pill per year. We group by the
// name with its as_of token removed, then show a year RANGE for multi-year sources.
// Removing the leftover gap/trailing comma keeps the base name clean.
function pillBaseName(rawName: string, asOf: string): string {
  return (asOf ? rawName.split(asOf).join(" ") : rawName)
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([),])/g, "$1")
    .replace(/[\s,]+$/g, "")
    .trim();
}

// First 4-digit year found in an as_of token ("2023", "2023-05-01", "FY2023", "May 2023").
function yearOf(asOf: string): string {
  const m = asOf.match(/(?:19|20)\d{2}/);
  return m ? m[0] : "";
}

// A full date (day + month + year, e.g. ISO 2023-05-01) renders as mm-dd-yyyy; any
// other as_of (a bare year, "FY2023", "May 2023") is shown unchanged.
function formatAsOf(asOf: string): string {
  const iso = asOf.match(/^(\d{4})-(\d{2})-(\d{2})\b/);
  return iso ? `${iso[2]}-${iso[3]}-${iso[1]}` : asOf;
}

// The year/date a source pill should show, given all of a grouped source's as_of
// values: a first–last range across multiple years, a single full date as mm-dd-yyyy,
// or a single year.
function asOfDisplay(asOfs: string[]): string {
  const years = [...new Set(asOfs.map(yearOf).filter(Boolean))].sort();
  if (years.length >= 2) return `${years[0]}-${years[years.length - 1]}`;
  if (asOfs.length === 1) return formatAsOf(asOfs[0]);
  if (years.length === 1) return years[0];
  return asOfs[0] || "";
}

// Replace {{cN}} tokens with the verified, formatted claim value.
function resolveTokens(text: string, byId: Map<string, Claim>): ReactNode[] {
  const nodes: ReactNode[] = [];
  const re = /\{\{([^}]+)\}\}/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    const c = byId.get(m[1].trim());
    nodes.push(
      <span className="claim-value" key={`k${k++}`}>
        {c ? formatValue(c.value, c.unit) : "—"}
      </span>,
    );
    last = m.index + m[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export default function AnswerView({
  result,
  messageId,
  chartStyles,
  editable = true,
}: {
  result: Result;
  // messageId + chartStyles enable persisted chart styling (charts are keyed by
  // messageId + block index). editable=false (share view) hides the Format control.
  messageId?: string;
  chartStyles?: Record<number, any>;
  editable?: boolean;
}) {
  const ans = result.answer; // null = refusal: regenerated 3x, nothing verified
  const byId = new Map<string, Claim>((ans?.claims || []).map((c) => [c.id, c]));
  let exhibitNo = 0;

  // Group grounding by source identity (its name with the embedded year removed) so
  // multiple years of the same source collapse into ONE pill with a year range.
  const sourceGroups = new Map<string, { name: string; asOfs: string[]; sourced?: boolean; order: number }>();
  let srcOrder = 0;
  for (const g of result.grounding || []) {
    if (g.value == null) continue;
    const rawName = g.source_name || SOURCE_NAMES[g.source] || g.source;
    const asOf = g.as_of ? String(g.as_of) : "";
    const name = pillBaseName(rawName, asOf);
    let grp = sourceGroups.get(name);
    if (!grp) {
      grp = { name, asOfs: [], sourced: g.sourced, order: srcOrder++ };
      sourceGroups.set(name, grp);
    }
    if (asOf) grp.asOfs.push(asOf);
    if (g.sourced === false) grp.sourced = false;
  }
  const sources = [...sourceGroups.values()]
    .sort((a, b) => a.order - b.order)
    .map((g) => ({ name: g.name, asOf: asOfDisplay(g.asOfs), sourced: g.sourced }));

  return (
    <div className="answer">
      <div className="answer__head">
        <div className="answer__mark">L</div>
        <span className="answer__who">LCDA AI</span>
        <span className="answer__spacer" />
        {/* Verified answers say so in the footer ("Verified against …"); only
            flag prominently when an answer could NOT be verified. */}
        {!result.verified ? (
          <span
            className="badge badge--unverified badge--dot"
            title="Some figures could not be matched to a source — shown with caution."
          >
            Unverified
          </span>
        ) : null}
      </div>

      <div className="answer__body">
        {!ans ? (
          // Refusal state: the engine tried (up to 3 submissions) and nothing
          // passed verification, so it showed nothing rather than risk an
          // unverified figure. Explain that in plain English, with the reasons.
          <div className="callout callout--warning">
            <div className="callout__bar" />
            <div>
              <p style={{ margin: 0 }}>
                I couldn’t produce an answer that passed verification for this question, so I’m showing nothing
                rather than risk an unverified figure. Rephrasing or narrowing the question may help.
              </p>
              {result.verification?.unsupported?.length ? (
                <ul style={{ margin: "8px 0 0", paddingLeft: 18, fontSize: 12.5, color: "var(--ink-3)" }}>
                  {result.verification.unsupported.slice(0, 4).map((m, i) => (
                    <li key={i}>{m}</li>
                  ))}
                  {result.verification.unsupported.length > 4 ? (
                    <li>…and {result.verification.unsupported.length - 4} more check(s) failed.</li>
                  ) : null}
                </ul>
              ) : null}
            </div>
          </div>
        ) : null}

        {ans?.summary ? <p>{resolveTokens(ans.summary, byId)}</p> : null}

        {(ans?.blocks || []).map((b, i) => {
          if (b.type === "text") return <p key={i}>{resolveTokens(b.text, byId)}</p>;

          if (b.type === "callout")
            return (
              <div key={i} className={`callout callout--${b.variant || "info"}`}>
                <div className="callout__bar" />
                <div>{resolveTokens(b.text, byId)}</div>
              </div>
            );

          if (b.type === "chart") {
            // Resolve each point to its VERIFIED claim value here, server-side.
            // ChartExhibit only ever receives these resolved values — it can
            // restyle the chart (colors, axis text size) but never see or alter
            // the underlying data.
            const points = (b.points || [])
              .map((p: any) => {
                const c = byId.get(p.claim_id);
                const cx = p.x_claim_id ? byId.get(p.x_claim_id) : undefined;
                return { label: p.label, value: c?.value, unit: c?.unit, series: p.series, x_value: cx?.value, x_unit: cx?.unit };
              })
              .filter((p: any) => typeof p.value === "number");
            exhibitNo++;
            return (
              <ChartExhibit
                key={i}
                chartType={b.chart_type}
                title={b.title}
                points={points}
                messageId={messageId}
                blockIndex={i}
                savedStyle={chartStyles?.[i]}
                editable={editable}
                xLabel={b.x_label}
                seriesLabel={b.series_label}
                valueLabel={b.value_label}
              />
            );
          }

          if (b.type === "map") {
            // resolved_markers is written server-side (finalize) from verified
            // location ids — never from model-supplied coordinates.
            exhibitNo++;
            return <MapBlock key={i} title={b.title} markers={b.resolved_markers || []} sourceNote={b.source_note} />;
          }

          if (b.type === "choropleth") {
            // resolved_areas/legend are written server-side (finalize) from verified
            // area ids + claims and Census boundary geometry — never model-supplied.
            exhibitNo++;
            return <ChoroplethBlock key={i} title={b.title} areas={b.resolved_areas || []} legend={b.legend} sourceNote={b.source_note} />;
          }

          if (b.type === "table") {
            exhibitNo++;
            return (
              <figure className="exhibit" key={i}>
                <div className="exhibit__head">
                  <div className="exhibit__title">{b.title}</div>
                </div>
                <div className="table-scroll"><table className="data-table">
                  <thead>
                    <tr>
                      {(b.columns || []).map((c: string, ci: number) => (
                        <th key={ci} style={ci > 0 ? { textAlign: "right" } : undefined}>
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {(b.rows || []).map((row: any[], ri: number) => (
                      <tr key={ri}>
                        {row.map((cell: any, ci: number) => {
                          if (cell && cell.claim_id) {
                            const c = byId.get(cell.claim_id);
                            return (
                              <td key={ci} className="num">
                                {c ? formatValue(c.value, c.unit) : "—"}
                              </td>
                            );
                          }
                          return <td key={ci}>{cell?.text ?? ""}</td>;
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table></div>
                {null}
              </figure>
            );
          }
          return null;
        })}

        {ans?.data_gaps && ans.data_gaps.length ? (
          <p className="mono" style={{ fontSize: 12.5, color: "var(--ink-3)", marginTop: 14 }}>
            Not available in the data: {ans.data_gaps.join("; ")}
          </p>
        ) : null}
      </div>

      <div className="answer__foot">
        {result.verified ? (
          <span className="answer__foot-label answer__foot-label--ok">
            <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M2 7.5l3.2 3.2L12 3.5" />
            </svg>
            Verified against
          </span>
        ) : (
          <span className="answer__foot-label">Sources</span>
        )}
        {sources.length ? (
          sources.map((s, i) => (
            <span key={i} className="badge badge--source">
              {s.name}
              {s.asOf ? ` · ${s.asOf}` : ""}
              {s.sourced === false ? " · uncited" : ""}
            </span>
          ))
        ) : (
          <span className="badge badge--source">Internal LCDA dataset</span>
        )}
      </div>
    </div>
  );
}
