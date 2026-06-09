// Read-only probe of the QCEW open-data API and BEA's parameter-discovery API, to
// design the BLS/BEA generalizations against real structures. Free. No Claude.
// Run: node --env-file=.env scripts/probe-bls-bea.mjs

const BEAKEY = process.env.BEA_API_KEY;
const j = async (u) => (await fetch(u)).json();

console.log("=== QCEW annual averages — Liberty County (area 13179), 2023 ===");
try {
  const recs = await j("https://data.bls.gov/cew/data/api/2023/a/area/13179.json");
  const arr = Array.isArray(recs) ? recs : recs.data || [];
  console.log("records:", arr.length);
  console.log("record fields:", Object.keys(arr[0] || {}).join(", "));
  console.log("agglvl_codes present:", [...new Set(arr.map((r) => r.agglvl_code))].sort().join(", "));
  const total = arr.find((r) => r.industry_code === "10" && r.own_code === "0");
  if (total) console.log(`TOTAL all-industries: emp=${total.annual_avg_emplvl} avg_annual_pay=$${total.avg_annual_pay} estabs=${total.annual_avg_estabs} (agglvl ${total.agglvl_code})`);
  // private, sector level — find manufacturing-ish
  const mfg = arr.filter((r) => ["1013", "31-33"].includes(r.industry_code));
  console.log("manufacturing records:", mfg.slice(0, 4).map((r) => `ind=${r.industry_code} own=${r.own_code} agglvl=${r.agglvl_code} title="${r.industry_title || "?"}" emp=${r.annual_avg_emplvl} pay=$${r.avg_annual_pay}`));
} catch (e) {
  console.log("QCEW probe failed:", e.message);
}

console.log("\n=== BEA GetParameterValues — Regional TableName (sample) ===");
try {
  const bt = await j(`https://apps.bea.gov/api/data?&UserID=${BEAKEY}&method=GetParameterValues&datasetname=Regional&ParameterName=TableName&ResultFormat=json`);
  const tables = bt?.BEAAPI?.Results?.ParamValue || bt?.BEAAPI?.Results?.[0]?.ParamValue || [];
  console.log("table count:", tables.length);
  for (const t of tables.filter((t) => /CAGDP2|CAINC1|CAINC4|CAEMP25/.test(t.Key || t.TableName))) console.log(`  ${t.Key || t.TableName}: ${t.Desc || t.Description}`);
} catch (e) {
  console.log("BEA TableName probe failed:", e.message);
}

console.log("\n=== BEA LineCodes for CAINC1 (personal income summary) ===");
try {
  const bl = await j(`https://apps.bea.gov/api/data?&UserID=${BEAKEY}&method=GetParameterValuesFiltered&datasetname=Regional&TargetParameter=LineCode&TableName=CAINC1&ResultFormat=json`);
  const lines = bl?.BEAAPI?.Results?.ParamValue || [];
  for (const l of lines) console.log(`  ${l.Key || l.LineCode}: ${l.Desc || l.Description}`);
} catch (e) {
  console.log("BEA LineCode probe failed:", e.message);
}
