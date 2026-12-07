(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.JudgeOnlineCalibration = factory();
})(typeof window === "object" ? window : globalThis, function () {
  "use strict";

  const GRADES = new Set(["高", "中", "低有", "低无", "无"]);
  const DEFAULT_PRIOR_STRENGTH = 30;
  const Z_95 = 1.96;
  const ROUNDING_TOLERANCE = 0.0005 + Number.EPSILON;
  const MIN_POINT = 0.02;
  const MAX_POINT = 0.95;
  const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const isRate = value => Number.isFinite(value) && value >= 0 && value <= 1;
  const isCount = value => Number.isSafeInteger(value) && value >= 0;
  const isWeight = value => Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;

  function normalizeKey(value, parameterRow = false) {
    if (!isObject(value) || !GRADES.has(value.content_grade)) return null;
    const platform = value.platform_id;
    const global = parameterRow && (platform === "" || platform === "*" || platform === null);
    if (!global && (typeof platform !== "string" || !platform.trim() || platform === "*")) return null;
    const violation = value.violation_type ?? "";
    const prompt = value.prompt_version ?? "";
    if (typeof violation !== "string" || typeof prompt !== "string") return null;
    return {platform_id: global ? "" : platform, content_grade: value.content_grade,
      violation_type: violation, prompt_version: prompt};
  }

  function selectParameter(key, rows, gradeBaselines) {
    let best = null;
    let tie = false;
    for (const row of rows) {
      const candidate = normalizeKey(row, true);
      if (!candidate || candidate.content_grade !== key.content_grade ||
          (candidate.platform_id && candidate.platform_id !== key.platform_id) ||
          (candidate.violation_type && candidate.violation_type !== key.violation_type) ||
          (candidate.prompt_version && candidate.prompt_version !== key.prompt_version)) continue;
      const specificity = Number(Boolean(candidate.violation_type)) + Number(Boolean(candidate.prompt_version));
      const rank = (candidate.platform_id ? 3 : 0) + specificity; // A platform match outranks both global optional segments.
      if (best && best.rank > rank) continue;
      if (best && best.rank === rank) {
        tie = true;
        continue;
      }
      const level = !candidate.platform_id ? "global_grade" : specificity === 2 ? "exact" : "platform_grade";
      best = {row, rank, level};
      tie = false;
    }
    // No ordering exists between equally specific rows with different wildcard segments.
    if (tie) return {issue: "同一退化层有多个同等具体的参数行"};
    if (best) return best;

    const baselines = gradeBaselines.filter(row => isObject(row) && row.content_grade === key.content_grade);
    if (baselines.length > 1) return {issue: "同一内容档有多个显式人工基线"};
    if (baselines.length === 0) return {issue: "没有匹配的校准参数或显式人工基线"};
    // A manual baseline has prior weight but contributes no real outcomes.
    const {base_rate, prior_strength, param_ref} = baselines[0];
    return {row: {base_rate, prior_strength, param_ref, n: 0, k: 0}, level: "grade_baseline"};
  }

  function wilson(point, n) {
    const zSquared = Z_95 ** 2;
    const denominator = 1 + zSquared / n;
    const center = (point + zSquared / (2 * n)) / denominator;
    const halfWidth = Z_95 * Math.sqrt((point * (1 - point) + zSquared / (4 * n)) / n) / denominator;
    return {low: Math.max(0, center - halfWidth), high: Math.min(1, center + halfWidth), method: "wilson",
      z: Z_95, n, k: Math.round(point * n)};
  }

  function noPoint(key, note, insufficient = false, degraded = true) {
    return {predicted_rate: null, interval: null, insufficient, base_rate: null, prior_strength: null,
      n: null, k: null, observed_rate: null,
      lookup: {key: key ?? {}, level: "none", degraded, degrade_note: note, param_ref: null, adjustments: []}};
  }

  function credibilityMultiplier(value) {
    if (value === "明确可信" || value === "较可信") return 0.75;
    if (value === "疑似失实" || value === "明确失实") return 1.15;
    return 1;
  }

  function calibrate({key: rawKey, rows = [], gradeBaselines = [], credibility, insufficient = false, t0 = false} = {}) {
    const key = normalizeKey(rawKey);
    if (insufficient) return noPoint(key, "证据不足，未计算点值和区间", true, false);
    if (t0) return noPoint(key, "T0 宽区间以原回包为准", false, false);
    if (!key) return noPoint(key, "缺有效的平台和内容档校准键");
    if (!Array.isArray(rows) || !Array.isArray(gradeBaselines)) return noPoint(key, "校准参数与人工基线须为数组");
    const {row, level, issue} = selectParameter(key, rows, gradeBaselines);
    if (!row) return noPoint(key, issue);

    const {base_rate, n, k, calibrated_rate} = row;
    const prior_strength = row.prior_strength ?? DEFAULT_PRIOR_STRENGTH;
    const effectiveN = n + prior_strength;
    if (!isRate(base_rate) || !isWeight(prior_strength) || !isCount(n) || !isCount(k) || k > n ||
        !isWeight(effectiveN) || effectiveN === 0 || (calibrated_rate != null && !isRate(calibrated_rate))) {
      return noPoint(key, "命中的校准参数无效，无法复算");
    }

    const rawPoint = calibrated_rate ?? (k + prior_strength * base_rate) / effectiveN;
    const multiplier = credibilityMultiplier(credibility);
    const adjusted = rawPoint * multiplier;
    const point = Math.min(MAX_POINT, Math.max(MIN_POINT, adjusted));
    const adjustments = [];
    if (multiplier !== 1) adjustments.push({type: "credibility", multiplier, before: rawPoint, after: adjusted});
    if (point !== adjusted) adjustments.push({type: "clamp", min: MIN_POINT, max: MAX_POINT, before: adjusted, after: point});

    const notes = {exact: "", platform_grade: "退化到平台×内容档", global_grade: "退化到全平台×内容档",
      grade_baseline: "退化到显式档位人工基线"};
    return {predicted_rate: point, interval: wilson(point, effectiveN), insufficient: false, base_rate,
      prior_strength, n, k, observed_rate: n ? k / n : null,
      lookup: {key, level, degraded: level !== "exact", degrade_note: notes[level],
        param_ref: row.param_ref ?? null, adjustments}};
  }

  function auditResult(input) {
    const system = isObject(input) && "judgement" in input ? input.judgement?.system : input;
    const report = (status, issues = [], expected = null) => ({status, issues, expected});
    if (!isObject(system)) return report("unverifiable", ["缺少 judgement.system"]);
    const {predicted_rate, interval, n, prior_strength} = system;
    if (system.insufficient === true) {
      return predicted_rate === null && interval === null ? report("insufficient") :
        report("mismatch", ["证据不足时点值和区间应同时为 null"]);
    }
    if (system.t0 === true || system.lookup?.level === "t0_distribution") {
      return predicted_rate === null ? report("t0") : report("mismatch", ["T0 点值应为 null"]);
    }
    if (predicted_rate === null) {
      return interval === null ? report("no_point") : report("mismatch", ["无点值的回包出现了非 T0 区间"]);
    }
    const effectiveN = n + prior_strength;
    if (!isRate(predicted_rate) || !isCount(n) || !isWeight(prior_strength) || !isWeight(effectiveN) || effectiveN === 0) {
      return report("unverifiable", ["回包缺少有效点值、真实样本数或先验强度"]);
    }

    const expected = wilson(predicted_rate, effectiveN);
    const issues = [];
    if (predicted_rate < MIN_POINT || predicted_rate > MAX_POINT) issues.push("点值超出线上钳制范围");
    if (!isObject(interval)) return report("mismatch", [...issues, "有点值时缺少区间"], expected);
    if (interval.method !== expected.method || interval.z !== expected.z) issues.push("区间方法或 z 与 Wilson 95% 不一致");
    if (interval.n !== expected.n) issues.push("区间样本数与 n+m 不一致");
    const pointRounding = Math.round(predicted_rate * 1000) / 1000 === predicted_rate ? ROUNDING_TOLERANCE : 0;
    const lower = pointRounding ? wilson(Math.max(0, predicted_rate - pointRounding), effectiveN) : expected;
    const upper = pointRounding ? wilson(Math.min(1, predicted_rate + pointRounding), effectiveN) : expected;
    if (!isRate(interval.low) || !isRate(interval.high) || interval.low > interval.high ||
        interval.low < lower.low - ROUNDING_TOLERANCE || interval.low > upper.low + ROUNDING_TOLERANCE ||
        interval.high < lower.high - ROUNDING_TOLERANCE || interval.high > upper.high + ROUNDING_TOLERANCE) {
      issues.push("区间端点与最终点值及 n+m 的复算结果不一致");
    }
    // A rounded displayed point can alter the rounded equivalent count by one.
    const effectiveK = predicted_rate * effectiveN;
    if (!Number.isFinite(interval.k) || interval.k < 0 || interval.k > Math.ceil(effectiveN) ||
        Math.abs(interval.k - effectiveK) > 0.5 + pointRounding * effectiveN) {
      issues.push("区间等效成功数与最终点值及 n+m 不一致");
    }
    return report(issues.length ? "mismatch" : "matched", issues, expected);
  }

  return Object.freeze({calibrate, auditResult});
});
