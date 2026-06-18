"use client";

// Renders a verified "choropleth" answer block. Areas arrive ALREADY RESOLVED by
// the server (finalize → resolveChoropleths): authoritative Census TIGERweb
// boundary geometry, the verified claim value, and a normalized t∈[0,1]. This
// component only maps t onto a color ramp and draws — it never computes data,
// scales, or shapes. Leaflet is imported dynamically (browser-only, on demand).
import { useEffect, useRef } from "react";
// @ts-ignore — JS module
import { formatValue } from "@/lib/render/format.mjs";

export type ResolvedArea = {
  label: string;
  name: string;
  geo_type: string;
  geoid: string;
  value: number;
  unit?: string;
  t: number; // 0 (min) … 1 (max), server-computed from verified claim values
  geometry: any | null; // GeoJSON; null when the boundary couldn't be fetched
  boundary_error?: string;
};

type Legend = { min: number; max: number; unit?: string } | null;

const TILE_URL = process.env.NEXT_PUBLIC_MAP_TILE_URL || "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";
const TILE_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

// Sequential teal ramp (light → dark), in the app's palette family. The server
// sends t; theming stays client-side.
const RAMP = ["#dceeee", "#b3d9da", "#84bfc2", "#56a3a8", "#2f8389", "#15616a"];
const colorFor = (t: number) => RAMP[Math.max(0, Math.min(RAMP.length - 1, Math.round(t * (RAMP.length - 1))))];

// Area labels (and the formatted value/unit) are injected into a Leaflet tooltip/popup
// as raw HTML (bindTooltip/bindPopup set innerHTML), so they MUST be HTML-escaped. The
// numeric verifier only scans these strings for stray *numbers*, not markup — without
// this, a digit-free payload in a label would execute on the public share page.
const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (s: string) => String(s).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

export default function ChoroplethBlock({
  title,
  areas,
  legend,
  sourceNote,
}: {
  title: string;
  areas: ResolvedArea[];
  legend?: Legend;
  sourceNote?: string;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const shaded = (areas || []).filter((a) => a.geometry);
  const unshaded = (areas || []).filter((a) => !a.geometry);

  useEffect(() => {
    if (!boxRef.current || !shaded.length) return;
    let map: any;
    let cancelled = false;

    (async () => {
      const L = (await import("leaflet")).default;
      if (!document.querySelector("link[data-leaflet-css]")) {
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
        link.setAttribute("data-leaflet-css", "1");
        document.head.appendChild(link);
      }
      if (cancelled || !boxRef.current) return;

      map = L.map(boxRef.current, { scrollWheelZoom: false });
      L.tileLayer(TILE_URL, { maxZoom: 19, attribution: TILE_ATTRIBUTION }).addTo(map);

      const group = L.featureGroup();
      for (const a of shaded) {
        const layer = L.geoJSON(a.geometry as any, {
          style: {
            color: "#0e4d55", // boundary stroke
            weight: 1.5,
            fillColor: colorFor(a.t),
            fillOpacity: 0.62,
          },
        });
        const label = `<strong>${escapeHtml(a.label)}</strong><br/>${escapeHtml(formatValue(a.value, a.unit))}`;
        // Hover shows the value (sticky = follows the cursor); click still opens a popup.
        layer.bindTooltip(label, { sticky: true, direction: "top", opacity: 0.95 });
        layer.bindPopup(label);
        layer.addTo(group);
      }
      group.addTo(map);
      map.fitBounds(group.getBounds(), { padding: [24, 24] });
    })();

    return () => {
      cancelled = true;
      if (map) map.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify((areas || []).map((a) => a.geoid + ":" + a.t))]);

  if (!areas?.length) return null;

  return (
    <figure className="exhibit">
      <div className="exhibit__head">
        <div className="exhibit__title">{title}</div>
      </div>
      <div className="exhibit__body" style={{ padding: 0, position: "relative" }}>
        <div ref={boxRef} style={{ height: 380, width: "100%" }} />
        {legend ? (
          <div
            style={{
              position: "absolute",
              right: 10,
              bottom: 10,
              zIndex: 800, // above tiles, below popups
              background: "rgba(255,255,255,0.92)",
              borderRadius: 6,
              padding: "6px 10px",
              fontSize: 11,
              lineHeight: 1.4,
              boxShadow: "0 1px 4px rgba(0,0,0,0.15)",
              pointerEvents: "none",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span>{formatValue(legend.min, legend.unit, { compact: true })}</span>
              <span
                style={{
                  display: "inline-block",
                  width: 90,
                  height: 10,
                  borderRadius: 3,
                  background: `linear-gradient(to right, ${RAMP[0]}, ${RAMP[RAMP.length - 1]})`,
                }}
              />
              <span>{formatValue(legend.max, legend.unit, { compact: true })}</span>
            </div>
          </div>
        ) : null}
      </div>
      {(sourceNote || unshaded.length) ? (
        <figcaption className="exhibit__note" style={{ fontSize: 12, color: "var(--ink-3)", padding: "8px 12px" }}>
          {sourceNote}
          {unshaded.length ? (
            <>
              {sourceNote ? " " : ""}
              Boundary unavailable for {unshaded.map((a) => `${a.label} (${formatValue(a.value, a.unit)})`).join(", ")} — value shown here instead of on the map.
            </>
          ) : null}
        </figcaption>
      ) : null}
    </figure>
  );
}
