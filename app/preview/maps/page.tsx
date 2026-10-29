"use client";

// Path B (interactive) BASEMAP GALLERY — preview only, not wired into answers.
// Same 13 real LCDA properties (GIS coordinates) on four basemap styles, all
// keyless: default OpenStreetMap vs CARTO's designed styles (Positron / Voyager /
// Dark Matter). CARTO public tiles are fine for this evaluation; production would
// use a keyed free tier (MapTiler/Stadia/CARTO account) — decision for later.
// Leaflet is CDN-loaded so nothing is committed as a project dependency yet.
import { useEffect, useRef, useState, type CSSProperties } from "react";

type Marker = {
  name: string; lat: number; lng: number; status: string; subtype: string;
  acres: number | null; sqft: number | null; rail: boolean; ftz: boolean;
};

const PROPERTIES: Marker[] = [
  { name: "Tradeport East Business Center", lat: 31.776352, lng: -81.342194, status: "Active", subtype: "Industrial", acres: 678, sqft: null, rail: false, ftz: true },
  { name: "Tradeport West Business Center", lat: 31.783, lng: -81.427, status: "Active", subtype: "Industrial", acres: 596, sqft: null, rail: true, ftz: true },
  { name: "Hinesville Technology Park", lat: 31.7900728, lng: -81.6401617, status: "Active", subtype: "Industrial", acres: 31, sqft: null, rail: false, ftz: true },
  { name: "Midway IP Phase 3", lat: 31.79618, lng: -81.40502, status: "Active", subtype: "Industrial", acres: 24, sqft: null, rail: true, ftz: true },
  { name: "Seven Acres next to Tradeport East", lat: 31.775, lng: -81.36, status: "Active", subtype: "Commercial", acres: 7.7, sqft: null, rail: false, ftz: false },
  { name: "28,000 SF Building — Hinesville Tech Park", lat: 31.790639, lng: -81.638715, status: "Active", subtype: "Industrial", acres: 7.9, sqft: 28438, rail: false, ftz: true },
  { name: "Midway Industrial Park 5-Acre Sites", lat: 31.792645, lng: -81.410013, status: "Active", subtype: "Industrial", acres: 5.5, sqft: null, rail: true, ftz: true },
  { name: "20,000 Industrial Building", lat: 31.791, lng: -81.637, status: "Active", subtype: "Industrial", acres: 5.06, sqft: 20000, rail: false, ftz: false },
  { name: "Coffer South", lat: 31.765251, lng: -81.340564, status: "Active", subtype: "Industrial", acres: null, sqft: null, rail: false, ftz: false },
  { name: "Dorchester Commerce Center Phase 1", lat: 31.774192, lng: -81.376739, status: "Active", subtype: "Industrial", acres: null, sqft: null, rail: false, ftz: true },
  { name: "I-95 Islands Hwy Tract", lat: 31.765493, lng: -81.356828, status: "Inactive", subtype: "Industrial", acres: 154, sqft: null, rail: false, ftz: true },
  { name: "Tradeport East Spec Building", lat: 31.771233, lng: -81.347174, status: "Inactive", subtype: "Industrial", acres: 42, sqft: 1829520, rail: false, ftz: true },
  { name: "Dunwoody Court", lat: 31.783288, lng: -81.355444, status: "Inactive", subtype: "Industrial", acres: null, sqft: null, rail: false, ftz: true },
];

const COLOR = (m: Marker) => (m.status === "Inactive" ? "#9aa6ac" : m.subtype === "Commercial" ? "#7c6ad8" : "#0f7b4a");

const STYLES = [
  {
    key: "osm",
    title: "OpenStreetMap (default — what you saw before)",
    note: "Functional but busy; cartography not designed for dashboards.",
    url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution: "&copy; OpenStreetMap contributors",
  },
  {
    key: "positron",
    title: "CARTO Positron (light, minimal)",
    note: "The classic clean dashboard look — markers carry the story.",
    url: "https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png",
    attribution: "&copy; OpenStreetMap contributors &copy; CARTO",
  },
  {
    key: "voyager",
    title: "CARTO Voyager (polished, subtle color)",
    note: "Designed cartography with gentle color — roads/water readable without shouting.",
    url: "https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png",
    attribution: "&copy; OpenStreetMap contributors &copy; CARTO",
  },
  {
    key: "dark",
    title: "CARTO Dark Matter (dark, dramatic)",
    note: "Boardroom-dramatic; suits a dark UI theme.",
    url: "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png",
    attribution: "&copy; OpenStreetMap contributors &copy; CARTO",
  },
];

function loadLeaflet(): Promise<any> {
  const w = window as any;
  if (w.L) return Promise.resolve(w.L);
  if (!document.querySelector('link[data-leaflet]')) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
    link.setAttribute("data-leaflet", "1");
    document.head.appendChild(link);
  }
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
    s.onload = () => resolve((window as any).L);
    s.onerror = () => reject(new Error("Failed to load Leaflet from CDN"));
    document.body.appendChild(s);
  });
}

// Defensive (OBS-01): PROPERTIES are static today, but escape any string interpolated
// into the Leaflet popup HTML so this preview can't become an injection vector if it's
// ever wired to dynamic data (mirrors components/MapBlock.tsx).
const escHtml = (s: any) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));

function buildMap(L: any, el: HTMLElement, style: { url: string; attribution: string }) {
  const map = L.map(el);
  L.tileLayer(style.url, { maxZoom: 19, attribution: style.attribution }).addTo(map);
  const pts: any[] = [];
  for (const m of PROPERTIES) {
    const marker = L.circleMarker([m.lat, m.lng], {
      radius: 8, color: "#fff", weight: 1.5, fillColor: COLOR(m), fillOpacity: 0.95,
    }).addTo(map);
    const facts = [
      m.acres != null ? `${m.acres} acres` : null,
      m.sqft != null ? `${m.sqft.toLocaleString()} sq ft` : null,
      m.rail ? "rail-served" : null,
      m.ftz ? "Foreign Trade Zone" : null,
    ].filter(Boolean).join(" · ");
    marker.bindPopup(`<strong>${escHtml(m.name)}</strong><br/>${escHtml(m.status)} · ${escHtml(m.subtype)}${facts ? `<br/>${escHtml(facts)}` : ""}`);
    pts.push([m.lat, m.lng]);
  }
  map.fitBounds(pts, { padding: [28, 28] });
  return map;
}

export default function MapsPreview() {
  const refs = useRef<Record<string, HTMLDivElement | null>>({});
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let maps: any[] = [];
    loadLeaflet()
      .then((L) => {
        for (const s of STYLES) {
          const el = refs.current[s.key];
          if (el) maps.push(buildMap(L, el, s));
        }
      })
      .catch((e) => setErr(e.message));
    return () => maps.forEach((m) => m.remove());
  }, []);

  const panel: CSSProperties = { border: "1px solid #d9e0e3", borderRadius: 12, overflow: "hidden", background: "#fff" };
  const head: CSSProperties = { padding: "10px 14px", borderBottom: "1px solid #eef2f4", fontWeight: 600, fontSize: 14, color: "#15323f" };
  const sub: CSSProperties = { fontWeight: 400, fontSize: 12, color: "#6b7a82", marginTop: 2 };
  const mapBox: CSSProperties = { height: 420, width: "100%" };

  return (
    <main style={{ maxWidth: 1240, margin: "0 auto", padding: "28px 20px", fontFamily: "system-ui, sans-serif", color: "#15323f" }}>
      <h1 style={{ fontSize: 22, margin: "0 0 4px" }}>Basemap gallery — path B (interactive)</h1>
      <p style={{ margin: "0 0 6px", color: "#4a5b63" }}>
        Same 13 real LCDA properties on four basemap styles. All interactive — pan, zoom, click pins. All keyless.
      </p>
      <p style={{ margin: "0 0 20px", fontSize: 13, color: "#6b7a82" }}>
        <span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 5, background: "#0f7b4a", marginRight: 5 }} /> Active industrial
        <span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 5, background: "#7c6ad8", margin: "0 5px 0 16px" }} /> Active commercial
        <span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 5, background: "#9aa6ac", margin: "0 5px 0 16px" }} /> Inactive
      </p>

      {err && <div style={{ color: "#b02a2a", marginBottom: 16 }}>Map failed to load: {err}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20 }}>
        {STYLES.map((s) => (
          <div key={s.key} style={panel}>
            <div style={head}>
              {s.title}
              <div style={sub}>{s.note}</div>
            </div>
            <div ref={(el) => { refs.current[s.key] = el; }} style={mapBox} />
          </div>
        ))}
      </div>

      <div style={{ marginTop: 20, fontSize: 13, color: "#4a5b63", lineHeight: 1.6 }}>
        <p style={{ margin: "0 0 8px" }}>
          <strong>Licensing note (honest):</strong> the CARTO styles here use CARTO&apos;s public tile CDN — fine for this evaluation;
          a public production app should use a keyed free tier (MapTiler / Stadia / CARTO account) or Mapbox. Same look, just a key.
        </p>
        <p style={{ margin: 0 }}>
          <strong>One step further:</strong> Mapbox/MapTiler vector styles add crisper text, custom brand colors, and smoother zoom —
          but require a key from day one. Pick a favorite style here first; the provider decision follows from it.
        </p>
      </div>
    </main>
  );
}
