"use client";

// Renders a verified "map" answer block. Markers arrive ALREADY RESOLVED to
// coordinates by the server (finalize → resolveMapMarkers) — this component never
// computes or trusts model-supplied positions. Leaflet is imported dynamically so
// it only loads in the browser (and only when an answer actually contains a map).
// Basemap: OpenStreetMap raster tiles; override via NEXT_PUBLIC_MAP_TILE_URL if we
// ever move to a keyed provider.
import { useEffect, useRef } from "react";

export type ResolvedMarker = {
  label: string;
  lat: number;
  lng: number;
  source?: string;
  status?: string | null;
  subtype?: string | null;
};

const TILE_URL = process.env.NEXT_PUBLIC_MAP_TILE_URL || "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";
const TILE_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

const markerColor = (m: ResolvedMarker) =>
  m.status === "Inactive" ? "#9aa6ac" : m.subtype === "Commercial" ? "#7c6ad8" : m.source === "LCDA GIS" ? "#0f7b4a" : "#1668a7";

// Marker label/status/subtype/source are model-supplied display strings that get
// injected into a Leaflet popup as raw HTML (bindPopup sets innerHTML). They MUST be
// HTML-escaped here: the numeric answer-verifier only scans these strings for stray
// *numbers*, not markup, so a digit-free payload (e.g. an onerror image) would
// otherwise execute in any viewer's browser — including on the public share page.
const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (s: string) => String(s).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

export default function MapBlock({ title, markers, sourceNote }: { title: string; markers: ResolvedMarker[]; sourceNote?: string }) {
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!boxRef.current || !markers?.length) return;
    let map: any;
    let cancelled = false;

    (async () => {
      const L = (await import("leaflet")).default;
      // Leaflet CSS, loaded once.
      if (!document.querySelector("link[data-leaflet-css]")) {
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
        link.setAttribute("data-leaflet-css", "1");
        document.head.appendChild(link);
      }
      if (cancelled || !boxRef.current) return;

      map = L.map(boxRef.current, { scrollWheelZoom: false }); // wheel zoom off: don't hijack page scroll
      L.tileLayer(TILE_URL, { maxZoom: 19, attribution: TILE_ATTRIBUTION }).addTo(map);

      const pts: [number, number][] = [];
      for (const m of markers) {
        const mk = L.circleMarker([m.lat, m.lng], {
          radius: 8,
          color: "#ffffff",
          weight: 1.5,
          fillColor: markerColor(m),
          fillOpacity: 0.95,
        }).addTo(map);
        const sub = [m.status, m.subtype, m.source].filter(Boolean).map((x) => escapeHtml(String(x))).join(" · ");
        mk.bindPopup(`<strong>${escapeHtml(m.label)}</strong>${sub ? `<br/>${sub}` : ""}`);
        pts.push([m.lat, m.lng]);
      }
      if (pts.length === 1) map.setView(pts[0], 13);
      else map.fitBounds(pts, { padding: [28, 28] });
    })();

    return () => {
      cancelled = true;
      if (map) map.remove();
    };
  }, [markers]);

  if (!markers?.length) return null;

  return (
    <figure className="exhibit">
      <div className="exhibit__head">
        <div className="exhibit__title">{title}</div>
      </div>
      <div className="exhibit__body" style={{ padding: 0 }}>
        <div ref={boxRef} style={{ height: 340, width: "100%" }} />
      </div>
      {sourceNote ? (
        <figcaption className="exhibit__note" style={{ fontSize: 12, color: "var(--ink-3)", padding: "8px 12px" }}>
          {sourceNote}
        </figcaption>
      ) : null}
    </figure>
  );
}
