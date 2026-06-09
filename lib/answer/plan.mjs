// Heuristic planner: decide which data a question needs.
//
// A deliberately simple keyword/stem mapper so the pipeline works end-to-end
// without the model. It will be replaced by a Claude-driven planner that reads
// the full question and the dataset's document index. Patterns use a LEADING word
// boundary + stem (no trailing boundary) so "unemploy" matches "unemployment".
// Over-fetching is safe (extra data, still verified); under-fetching misses data.

export function planQuestion(question) {
  const q = ` ${question.toLowerCase()} `;
  const plan = { metrics: [], internalKeys: [], parks: false, employers: false };
  const has = (re) => re.test(q);

  if (has(/\b(income|earn|wage|salar|paid|affluen)/)) plan.metrics.push("median_household_income", "per_capita_income");
  if (has(/\b(home|house|housing|property value|real estate)/)) plan.metrics.push("median_home_value");
  if (has(/\b(gdp|econom|gross domestic)/)) plan.metrics.push("gdp");
  if (has(/\b(unemploy|jobless|labor force|labour force)/)) plan.metrics.push("unemployment_rate");
  if (has(/\b(population|resident|how many people|inhabitant|demograph)/)) plan.metrics.push("population");
  if (has(/\b(cost of living|affordab|expensive|cheap to live)/)) plan.internalKeys.push("cost_of_living_overall", "cost_of_living_housing");
  if (has(/\b(park|industrial|\bsite|acreage|acres|\bland\b)/)) plan.parks = true;
  if (has(/\b(employer|industr|compan|jobs|manufactur|distribution|workforce)/)) plan.employers = true;

  plan.metrics = [...new Set(plan.metrics)];
  return plan;
}
