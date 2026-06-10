"use client";

// Map rendering BAKE-OFF (preview only — not wired into the live answer flow).
// Compare path B (interactive Leaflet + OpenStreetMap, keyless, CDN-loaded so no
// permanent dependency) against the "static" feel (same map, interaction disabled —
// a faithful stand-in for a server-built <img>, which in production needs a tile
// provider key). Markers are the 13 REAL LCDA properties (lat/long from the GIS).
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

function buildMap(L: any, el: HTMLElement, interactive: boolean) {
  const opts = interactive
    ? {}
    : { dragging: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false, zoomControl: false, touchZoom: false };
  const map = L.map(el, opts);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 18,
    attribution: '&copy; OpenStreetMap contributors',
  }).addTo(map);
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
    marker.bindPopup(`<strong>${m.name}</strong><br/>${m.status} · ${m.subtype}${facts ? `<br/>${facts}` : ""}`);
    pts.push([m.lat, m.lng]);
  }
  map.fitBounds(pts, { padding: [30, 30] });
  return map;
}

export default function MapsPreview() {
  const interactiveRef = useRef<HTMLDivElement>(null);
  const staticRef = useRef<HTMLDivElement>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let maps: any[] = [];
    loadLeaflet()
      .then((L) => {
        if (interactiveRef.current) maps.push(buildMap(L, interactiveRef.current, true));
        if (staticRef.current) maps.push(buildMap(L, staticRef.current, false));
      })
      .catch((e) => setErr(e.message));
    return () => maps.forEach((m) => m.remove());
  }, []);

  const panel: CSSProperties = { border: "1px solid #d9e0e3", borderRadius: 12, overflow: "hidden", background: "#fff" };
  const head: CSSProperties = { padding: "10px 14px", borderBottom: "1px solid #eef2f4", fontWeight: 600, fontSize: 14, color: "#15323f" };
  const mapBox: CSSProperties = { height: 460, width: "100%" };

  return (
    <main style={{ maxWidth: 1200, margin: "0 auto", padding: "28px 20px", fontFamily: "system-ui, sans-serif", color: "#15323f" }}>
      <h1 style={{ fontSize: 22, margin: "0 0 4px" }}>Map rendering bake-off</h1>
      <p style={{ margin: "0 0 6px", color: "#4a5b63" }}>
        The 13 real LCDA properties (coordinates from the GIS). Compare the two paths, then tell me which to wire into answers.
      </p>
      <p style={{ margin: "0 0 20px", fontSize: 13, color: "#6b7a82" }}>
        <span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 5, background: "#0f7b4a", marginRight: 5 }} /> Active industrial
        <span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 5, background: "#7c6ad8", margin: "0 5px 0 16px" }} /> Active commercial
        <span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 5, background: "#9aa6ac", margin: "0 5px 0 16px" }} /> Inactive
      </p>

      {err && <div style={{ color: "#b02a2a", marginBottom: 16 }}>Map failed to load: {err}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20 }}>
        <div style={panel}>
          <div style={head}>B — Interactive (Leaflet + OpenStreetMap) · pan, zoom, click a pin</div>
          <div ref={interactiveRef} style={mapBox} />
        </div>
        <div style={panel}>
          <div style={head}>A — Static-style (interaction disabled) · stand-in for a server &lt;img&gt;</div>
          <div ref={staticRef} style={mapBox} />
        </div>
      </div>

      <div style={{ marginTop: 20, fontSize: 13, color: "#4a5b63", lineHeight: 1.6 }}>
        <p style={{ margin: "0 0 8px" }}>
          <strong>How to read this:</strong> Both panels render the same real data with a free OpenStreetMap basemap and zero API key.
          The left panel is the full interactive experience (path B). The right panel disables all interaction to approximate the
          <em> feel</em> of a static map image (path A).
        </p>
        <p style={{ margin: 0 }}>
          <strong>The real difference in production:</strong> Path B ships roughly what you see here (Leaflet/MapLibre + tiles), and needs
          a frontend map dependency. Path A would be a server-built <code>&lt;img&gt;</code> from a static-map provider (Mapbox/Geoapify/MapTiler) —
          which needs an API key and a small per-render cost, but adds no client dependency. Leaflet here is loaded from a CDN purely for this
          bake-off, so nothing is committed to the project yet.
        </p>
      </div>
    </main>
  );
}
