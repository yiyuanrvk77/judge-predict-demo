(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.JudgeOnlineCalibration = factory();
})(typeof window === "object" ? window : globalThis, function () {
  "use strict";

  const GRADES = new Set(["高", "中", "低有", "低无", "无"]);
  const LOOKUP_LEVELS = new Set(["exact", "platform_grade", "global_grade", "grade_baseline"]);
  const DEFAULT_BASE_RATES = Object.freeze({"高": 0.70, "中": 0.50, "低有": 0.30, "低无": 0.10});
  const FROZEN_ROW_TYPE = "frozen_row_snapshot_from_response";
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
    const fallback = DEFAULT_BASE_RATES[key.content_grade];
    if (baselines.length === 0 && fallback === undefined) return {issue: "没有匹配的校准参数或档位人工基线"};
    // A manual baseline has prior weight but contributes no real outcomes.
    const {base_rate, prior_strength, param_ref} = baselines[0] ?? {base_rate: fallback};
    return {row: {base_rate, prior_strength, param_ref, n: 0, k: 0}, level: "grade_baseline"};
  }

  function wilson(point, n, k) {
    const zSquared = Z_95 ** 2;
    const denominator = 1 + zSquared / n;
    const center = (point + zSquared / (2 * n)) / denominator;
    const halfWidth = Z_95 * Math.sqrt((point * (1 - point) + zSquared / (4 * n)) / n) / denominator;
    return {low: Math.max(0, center - halfWidth), high: Math.min(1, center + halfWidth), method: "wilson",
      z: Z_95, n, k};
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

  function calculatePoint(key, {row, level, issue}, multiplier, recordedAdjustment = null) {
    if (!row) return noPoint(key, issue);

    const {base_rate, n, k, calibrated_rate} = row;
    const prior_strength = row.prior_strength ?? DEFAULT_PRIOR_STRENGTH;
    const effectiveN = n + prior_strength;
    if (!isRate(base_rate) || !isWeight(prior_strength) || !isCount(n) || !isCount(k) || k > n ||
        !isWeight(effectiveN) || effectiveN === 0 || (calibrated_rate != null && !isRate(calibrated_rate))) {
      return noPoint(key, "命中的校准参数无效，无法复算");
    }

    const rawPoint = calibrated_rate ?? (k + prior_strength * base_rate) / effectiveN;
    const adjusted = rawPoint * multiplier;
    const point = multiplier === 1 ? adjusted : Math.min(MAX_POINT, Math.max(MIN_POINT, adjusted));
    const adjustments = [];
    if (multiplier !== 1) adjustments.push({type: "credibility", ...recordedAdjustment, multiplier, before: rawPoint, after: adjusted});
    if (point !== adjusted) adjustments.push({type: "clamp", min: MIN_POINT, max: MAX_POINT, before: adjusted, after: point});

    const notes = {exact: "", platform_grade: "退化到平台×内容档", global_grade: "退化到全平台×内容档",
      grade_baseline: "退化到档位人工基线"};
    return {predicted_rate: point, interval: wilson(point, effectiveN, k + Math.round(prior_strength * base_rate)),
      insufficient: false, base_rate,
      prior_strength, n, k, observed_rate: n ? k / n : null,
      lookup: {key, level, degraded: level !== "exact", degrade_note: notes[level],
        param_ref: row.param_ref ?? null, adjustments}};
  }

  function calibrateFrozen(row) {
    const key = normalizeKey(row);
    if (!key || !LOOKUP_LEVELS.has(row.lookup_level)) {
      return noPoint(key, "冻结文件需要有效的 row_as_hit 和原命中层级，现表参考行不能代替");
    }
    const adjustment = row.credibility;
    const multiplier = adjustment?.multiplier ?? 1;
    if (adjustment != null && (adjustment.factor !== "credibility" || !Number.isFinite(adjustment.multiplier) ||
        multiplier <= 0 || multiplier > 2 || adjustment.applied_after_lookup === false)) {
      return noPoint(key, "row_as_hit 的冻结可信度修正无效");
    }
    // Preserve the captured pre-adjustment precision. The current parameter table may have changed.
    const parameter = {...row, calibrated_rate: row.calibrated_rate ?? row.calibrated_rate_derived};
    const result = calculatePoint(key, {row: parameter, level: row.lookup_level}, multiplier, adjustment);
    if (result.lookup.level === "none") return result;
    const lookup = {...result.lookup, degraded: row.degraded ?? result.lookup.degraded,
      degrade_note: row.degrade_note ?? result.lookup.degrade_note};
    return {...result, lookup, parameter_source: "row_as_hit"};
  }

  function calibrate(input = {}) {
    if (!isObject(input)) return noPoint(null, "校准输入须为对象");
    if (input.type === FROZEN_ROW_TYPE || "row_as_hit" in input) return calibrateFrozen(input.row_as_hit);
    const {key: rawKey, rows = [], gradeBaselines = [], credibility, insufficient = false, t0 = false} = input;
    const key = normalizeKey(rawKey);
    if (insufficient) return noPoint(key, "证据不足，未计算点值和区间", true, false);
    if (t0) return noPoint(key, "T0 宽区间以原回包为准", false, false);
    if (!key) return noPoint(key, "缺有效的平台和内容档校准键");
    if (!Array.isArray(rows) || !Array.isArray(gradeBaselines)) return noPoint(key, "校准参数与人工基线须为数组");
    return calculatePoint(key, selectParameter(key, rows, gradeBaselines), credibilityMultiplier(credibility));
  }

  function auditReport(status, issues = [], expected = null) {
    return {status, issues, expected};
  }

  function auditT0(system, provisionalRate) {
    const {predicted_rate, interval, n, wide} = system;
    if (predicted_rate !== null || wide !== true || !isObject(interval) || interval.method !== "t0_distribution" ||
        !isRate(interval.low) || !isRate(interval.high) || interval.low > interval.high ||
        !isCount(interval.n) || (n != null && interval.n !== n)) {
      return auditReport("mismatch", ["T0 需要空点值及有效的平台历史分布宽区间"]);
    }
    if (provisionalRate != null && (provisionalRate.low !== interval.low || provisionalRate.high !== interval.high ||
        provisionalRate.n !== interval.n || provisionalRate.method !== interval.method)) {
      return auditReport("mismatch", ["T0 回包的区间与 preprocess.provisional_rate 不一致"]);
    }
    return {...auditReport("t0"), reported_interval: {...interval}};
  }

  function auditResult(input) {
    const snapshot = input?.data?.snapshot;
    const envelope = isObject(input) && "judgement" in input ? input : input?.callback;
    const system = snapshot ? snapshot.prediction : envelope ? envelope.judgement?.system : input;
    if (!isObject(system)) return auditReport("unverifiable", ["缺少 judgement.system 或 data.snapshot.prediction"]);
    const {predicted_rate, interval, n, k, base_rate, prior_strength} = system;
    if (system.insufficient === true) {
      return predicted_rate === null && interval === null ? auditReport("insufficient") :
        auditReport("mismatch", ["证据不足时点值和区间应同时为 null"]);
    }
    if (system.t0 === true || system.lookup?.level === "t0_distribution") {
      return auditT0(system, snapshot?.preprocess?.provisional_rate);
    }
    if (predicted_rate === null) {
      return interval === null ? auditReport("no_point") : auditReport("mismatch", ["无点值的回包出现了非 T0 区间"]);
    }
    const effectiveN = n + prior_strength;
    if (!isRate(predicted_rate) || !isCount(n) || !isCount(k) || k > n || !isRate(base_rate) ||
        !isWeight(prior_strength) || !isWeight(effectiveN) || effectiveN === 0) {
      return auditReport("unverifiable", ["回包缺少有效点值、真实样本数、下架数、基线或先验强度"]);
    }

    const effectiveK = k + Math.round(prior_strength * base_rate);
    const expected = wilson(predicted_rate, effectiveN, effectiveK);
    const issues = [];
    const adjustments = system.lookup?.adjustments;
    const adjusted = Array.isArray(adjustments) && adjustments.some(item =>
      (item?.factor ?? item?.type) === "credibility" && Number.isFinite(item.multiplier) && item.multiplier !== 1);
    if (adjusted && (predicted_rate < MIN_POINT || predicted_rate > MAX_POINT)) {
      issues.push("可信度修正后的点值超出线上钳制范围");
    }
    if (!isObject(interval)) return auditReport("mismatch", [...issues, "有点值时缺少区间"], expected);
    if (interval.method !== expected.method || interval.z !== expected.z) issues.push("区间方法或 z 与 Wilson 95% 不一致");
    if (interval.n !== expected.n) issues.push("区间样本数与 n+m 不一致");
    const pointRounding = Math.round(predicted_rate * 1000) / 1000 === predicted_rate ? ROUNDING_TOLERANCE : 0;
    const lower = pointRounding ? wilson(Math.max(0, predicted_rate - pointRounding), effectiveN, effectiveK) : expected;
    const upper = pointRounding ? wilson(Math.min(1, predicted_rate + pointRounding), effectiveN, effectiveK) : expected;
    if (!isRate(interval.low) || !isRate(interval.high) || interval.low > interval.high ||
        interval.low < lower.low - ROUNDING_TOLERANCE || interval.low > upper.low + ROUNDING_TOLERANCE ||
        interval.high < lower.high - ROUNDING_TOLERANCE || interval.high > upper.high + ROUNDING_TOLERANCE) {
      issues.push("区间端点与最终点值及 n+m 的复算结果不一致");
    }
    if (interval.k !== expected.k) {
      issues.push("区间等效成功数与 k+round(m×base) 不一致");
    }
    return auditReport(issues.length ? "mismatch" : "matched", issues, expected);
  }

  return Object.freeze({calibrate, auditResult});
});
