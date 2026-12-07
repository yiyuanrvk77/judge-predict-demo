const assert = require('node:assert/strict');
const fs = require('node:fs');
const {calibrate, auditResult} = require('../src/online-calibration.js');

const key = {platform_id: 'bilibili', content_grade: '中', violation_type: '商誉侵害', prompt_version: 'v1'};
const local = {...key, violation_type: '', prompt_version: '', base_rate: 0.35, n: 100, k: 45};
const violation = {...local, violation_type: key.violation_type, calibrated_rate: 0.4};
const prompt = {...local, prompt_version: key.prompt_version, calibrated_rate: 0.5};
const exact = {...local, ...key, calibrated_rate: 0.6, param_ref: 'test:exact'};
const globalGrade = {...local, platform_id: '*', calibrated_rate: 0.7};
const specificGlobal = {...globalGrade, violation_type: key.violation_type, calibrated_rate: 0.8};
const gradeBaseline = {content_grade: key.content_grade, base_rate: 0.33};
const run = (rows, extra = {}) => calibrate({key, rows, ...extra});
const approx = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} vs ${expected}`);

const frozenRows = [local, globalGrade, violation, exact, specificGlobal];
const frozenBefore = structuredClone(frozenRows);
const matched = run(frozenRows);
assert.deepEqual(frozenRows, frozenBefore);
assert.equal(matched.predicted_rate, 0.6);
assert.equal(matched.lookup.level, 'exact');
assert.equal(matched.lookup.degraded, false);
assert.equal(matched.lookup.param_ref, 'test:exact');
assert.deepEqual(matched.lookup.key, key);
assert.deepEqual(run([...frozenRows].reverse()), matched);

const platform = run([specificGlobal, local, violation]);
assert.equal(platform.lookup.level, 'platform_grade');
assert.equal(platform.lookup.degraded, true);
assert.equal(platform.predicted_rate, 0.4);
const globalOnly = run([globalGrade, specificGlobal, {...exact, prompt_version: 'v0'}]);
assert.equal(globalOnly.lookup.level, 'global_grade');
assert.equal(globalOnly.predicted_rate, 0.8);
for (const platform_id of ['', '*', null]) {
  assert.equal(run([{...globalGrade, platform_id}]).lookup.level, 'global_grade');
}

for (const rows of [[prompt, violation, globalGrade], [exact, exact, globalGrade]]) {
  const ambiguous = run(rows, {gradeBaselines: [gradeBaseline]});
  assert.equal(ambiguous.lookup.level, 'none');
  assert.equal(ambiguous.predicted_rate, null);
  assert.match(ambiguous.lookup.degrade_note, /多个/);
}
assert.equal(run([{...exact, k: 101}, local, globalGrade]).predicted_rate, null);
assert.equal(run([{...exact, calibrated_rate: NaN}, local]).predicted_rate, null);
assert.equal(run([{...exact, n: 0, k: 0, prior_strength: 0}]).predicted_rate, null);
assert.equal(run([]).lookup.level, 'none');

const baseline = run([], {gradeBaselines: [{...gradeBaseline, n: 8, k: 4}]});
assert.equal(baseline.lookup.level, 'grade_baseline');
assert.equal(baseline.predicted_rate, 0.33);
assert.equal(baseline.n, 0);
assert.equal(baseline.k, 0);
assert.equal(baseline.observed_rate, null);
assert.equal(baseline.interval.n, 30);
assert.equal(run([], {gradeBaselines: [gradeBaseline, gradeBaseline]}).predicted_rate, null);

const formula = run([local]);
approx(formula.predicted_rate, 55.5 / 130);
approx(formula.interval.low, 0.3451947581787224);
approx(formula.interval.high, 0.512846388968353);
approx(formula.observed_rate, 0.45);
assert.equal(formula.interval.n, 130);
assert.equal(formula.interval.k, 56);
assert.equal(formula.interval.z, 1.96);
for (const credibility of ['明确可信', '较可信']) {
  const adjusted = run([exact], {credibility});
  approx(adjusted.predicted_rate, 0.45);
  assert.equal(adjusted.interval.k, Math.round(adjusted.predicted_rate * 130));
  assert.equal(adjusted.lookup.adjustments[0].multiplier, 0.75);
}
for (const credibility of ['疑似失实', '明确失实']) {
  const adjusted = run([{...exact, calibrated_rate: 0.9}], {credibility});
  assert.equal(adjusted.predicted_rate, 0.95);
  assert.deepEqual(adjusted.lookup.adjustments.map(row => row.type), ['credibility', 'clamp']);
}
const zero = run([{...exact, calibrated_rate: 0}]);
assert.equal(zero.predicted_rate, 0.02);
assert.equal(zero.lookup.adjustments[0].type, 'clamp');
assert.equal(run([exact], {credibility: '其余'}).predicted_rate, exact.calibrated_rate);
assert.equal(run([exact], {insufficient: true}).interval, null);
assert.equal(run([exact], {t0: true}).interval, null);

const published = {judgement: {system: {...formula, predicted_rate: 0.427,
  interval: {...formula.interval, low: 0.345, high: 0.513}}}};
const publishedBefore = structuredClone(published);
assert.equal(auditResult(published).status, 'matched');
assert.deepEqual(published, publishedBefore);
const edge = run([{...exact, n: 1, k: 0, calibrated_rate: 0.02049}]);
assert.equal(auditResult({...edge, predicted_rate: 0.02,
  interval: {...edge.interval, low: 0.003, high: 0.144}}).status, 'matched');
const mixed = {...published.judgement.system, interval: {...formula.interval, low: 0.415, high: 0.585}};
assert.equal(auditResult(mixed).status, 'mismatch');
assert.match(auditResult(mixed).issues[0], /端点/);
assert.equal(auditResult({...mixed, interval: {...formula.interval, n: 100}}).status, 'mismatch');
assert.equal(auditResult({...mixed, prior_strength: undefined}).status, 'unverifiable');
assert.equal(auditResult({insufficient: true, predicted_rate: null, interval: null}).status, 'insufficient');
assert.equal(auditResult({insufficient: true, predicted_rate: 0, interval: null}).status, 'mismatch');
assert.equal(auditResult({predicted_rate: null, interval: null}).status, 'no_point');
const t0 = {t0: true, wide: true, predicted_rate: null, interval: {low: 0.1, high: 0.9, method: 'distribution'}};
assert.deepEqual(auditResult(t0), {status: 't0', issues: [], expected: null});
assert.deepEqual(t0.interval, {low: 0.1, high: 0.9, method: 'distribution'});

if (process.argv[2]) {
  const sample = JSON.parse(fs.readFileSync(process.argv[2], 'utf8').replace(/^\uFEFF/, ''));
  const sampleBefore = structuredClone(sample);
  assert.equal(auditResult(sample.normal).status, 'matched');
  assert.equal(auditResult(sample.insufficient_evidence_c).status, 'insufficient');
  assert.deepEqual(sample, sampleBefore);
  console.log('附件回包一致，证据不足字段保留 null。');
}

console.log('校准对账通过。');
