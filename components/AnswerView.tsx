import type { ReactNode } from "react";
// @ts-ignore — JS module
import { renderChart } from "@/lib/render/svg.mjs";
// @ts-ignore — JS module
import { formatValue } from "@/lib/render/format.mjs";
import MapBlock from "./MapBlock";
import ChoroplethBlock from "./ChoroplethBlock";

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

export default function AnswerView({ result }: { result: Result }) {
  const ans = result.answer; // null = refusal: regenerated 3x, nothing verified
  const byId = new Map<string, Claim>((ans?.claims || []).map((c) => [c.id, c]));
  let exhibitNo = 0;

  const sources: { name: string; as_of?: string; sourced?: boolean }[] = [];
  const seen = new Set<string>();
  for (const g of result.grounding || []) {
    if (g.value == null) continue;
    const name = g.source_name || SOURCE_NAMES[g.source] || g.source;
    if (seen.has(name)) continue;
    seen.add(name);
    sources.push({ name, as_of: g.as_of, sourced: g.sourced });
  }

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
            const points = (b.points || [])
              .map((p: any) => {
                const c = byId.get(p.claim_id);
                const cx = p.x_claim_id ? byId.get(p.x_claim_id) : undefined;
                return { label: p.label, value: c?.value, unit: c?.unit, series: p.series, x_value: cx?.value, x_unit: cx?.unit };
              })
              .filter((p: any) => typeof p.value === "number");
            const svg = renderChart({ chart_type: b.chart_type, points });
            exhibitNo++;
            return (
              <figure className="exhibit" key={i}>
                <div className="exhibit__head">
                  <div className="exhibit__title">{b.title}</div>
                </div>
                {svg ? (
                  <div className="exhibit__body" dangerouslySetInnerHTML={{ __html: svg }} />
                ) : (
                  <div className="exhibit__body">
                    <FallbackTable points={points} />
                  </div>
                )}
                {null}
              </figure>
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
              {s.as_of ? ` · ${s.as_of}` : ""}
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

function FallbackTable({ points }: { points: any[] }) {
  return (
    <table className="data-table">
      <thead>
        <tr>
          <th>Item</th>
          <th style={{ textAlign: "right" }}>Value</th>
        </tr>
      </thead>
      <tbody>
        {points.map((p, i) => (
          <tr key={i}>
            <td>{p.series ? `${p.label} — ${p.series}` : p.label}</td>
            <td className="num">{formatValue(p.value, p.unit)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
