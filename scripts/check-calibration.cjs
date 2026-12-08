const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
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
for (const [content_grade, base] of [['高', 0.70], ['中', 0.50], ['低有', 0.30], ['低无', 0.10]]) {
  const fallback = run([], {key: {...key, content_grade}});
  assert.equal(fallback.lookup.level, 'grade_baseline');
  assert.equal(fallback.lookup.degraded, true);
  assert.equal(fallback.predicted_rate, base);
  assert.equal(fallback.n, 0);
  assert.equal(fallback.k, 0);
  assert.equal(fallback.observed_rate, null);
  assert.equal(fallback.interval.n, 30);
  assert.equal(fallback.interval.k, Math.round(30 * base));
  assert.ok(fallback.interval.low < base && fallback.interval.high > base);
  assert.equal(auditResult(fallback).status, 'matched');
}
const noBaseline = run([], {key: {...key, content_grade: '无'}});
assert.equal(noBaseline.lookup.level, 'none');
assert.equal(noBaseline.predicted_rate, null);
assert.equal(noBaseline.interval, null);

const baseline = run([], {gradeBaselines: [{...gradeBaseline, n: 8, k: 4}]});
assert.equal(baseline.lookup.level, 'grade_baseline');
assert.equal(baseline.predicted_rate, 0.33);
assert.equal(baseline.n, 0);
assert.equal(baseline.k, 0);
assert.equal(baseline.observed_rate, null);
assert.equal(baseline.interval.n, 30);
assert.equal(baseline.interval.k, 10);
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
  assert.equal(adjusted.interval.k, 56);
  assert.ok(adjusted.interval.high < matched.interval.high);
  assert.equal(adjusted.lookup.adjustments[0].multiplier, 0.75);
  assert.equal(auditResult(adjusted).status, 'matched');
  const oldCount = {...adjusted, interval: {...adjusted.interval, k: 59}};
  assert.match(auditResult(oldCount).issues[0], /k\+round/);
}
for (const credibility of ['疑似失实', '明确失实']) {
  const adjusted = run([{...exact, calibrated_rate: 0.9}], {credibility});
  assert.equal(adjusted.predicted_rate, 0.95);
  assert.equal(adjusted.interval.k, 56);
  assert.deepEqual(adjusted.lookup.adjustments.map(row => row.type), ['credibility', 'clamp']);
  assert.equal(auditResult(adjusted).status, 'matched');
}
const zero = run([{...exact, calibrated_rate: 0}]);
assert.equal(zero.predicted_rate, 0);
assert.deepEqual(zero.lookup.adjustments, []);
assert.equal(auditResult(zero).status, 'matched');
const adjustedZero = run([{...exact, calibrated_rate: 0}], {credibility: '明确可信'});
assert.equal(adjustedZero.predicted_rate, 0.02);
assert.deepEqual(adjustedZero.lookup.adjustments.map(row => row.type), ['credibility', 'clamp']);
const highRate = run([{...exact, calibrated_rate: 0.97}], {credibility: '其余'});
assert.equal(highRate.predicted_rate, 0.97);
assert.equal(highRate.interval.k, 56);
assert.deepEqual(highRate.lookup.adjustments, []);
assert.equal(auditResult(highRate).status, 'matched');
const clampMissing = {...highRate, lookup: {...highRate.lookup, adjustments: [{type: 'credibility', multiplier: 1.15}]}};
assert.match(auditResult(clampMissing).issues[0], /钳制/);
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
const distribution = {low: 0, high: 0.72, method: 't0_distribution', n: 64};
const t0 = {t0: true, wide: true, predicted_rate: null, interval: {...distribution}};
const snapshot = {data: {snapshot: {preprocess: {provisional_rate: distribution}, prediction: t0}}};
assert.deepEqual(auditResult(t0), {status: 't0', issues: [], expected: null, reported_interval: distribution});
assert.deepEqual(auditResult(snapshot).reported_interval, distribution);
assert.deepEqual(t0.interval, distribution);
assert.equal(auditResult({...t0, interval: {...distribution, method: 'wilson'}}).status, 'mismatch');
assert.equal(auditResult({data: {snapshot: {...snapshot.data.snapshot,
  preprocess: {provisional_rate: {...distribution, n: 100}}}}}).status, 'mismatch');

const frozenFixture = {
  type: 'frozen_row_snapshot_from_response',
  row_as_hit: {...exact, lookup_level: 'platform_grade', degraded: true, calibrated_rate: null,
    calibrated_rate_derived: 0.527879, credibility: {factor: 'credibility', value: '较可信', multiplier: 0.75}},
  table_state_at_query_example: {matched_key_current_row: {...exact, calibrated_rate: 0.95}}
};
const frozenFixtureBefore = structuredClone(frozenFixture);
const captured = calibrate(frozenFixture);
assert.equal(captured.parameter_source, 'row_as_hit');
assert.equal(captured.lookup.level, 'platform_grade', 'use the recorded fallback level');
assert.equal(captured.lookup.degraded, true);
assert.equal(captured.lookup.adjustments[0].factor, 'credibility');
assert.equal(captured.lookup.adjustments[0].multiplier, 0.75);
approx(captured.predicted_rate, frozenFixture.row_as_hit.calibrated_rate_derived * 0.75);
assert.equal(captured.interval.k, 56);
assert.equal(auditResult(captured).status, 'matched');
assert.deepEqual(frozenFixture, frozenFixtureBefore);
assert.equal(calibrate({...frozenFixture, row_as_hit: null}).predicted_rate, null);

function readJson(filename) {
  return JSON.parse(fs.readFileSync(filename, 'utf8').replace(/^\uFEFF/, ''));
}

function checkFrozenSamples(dir) {
  const read = filename => readJson(path.join(dir, filename));
  const normal = read('01-normal-task-detail.json');
  const insufficient = read('02-insufficient-task-detail.json');
  const sync = read('03-t0-snapshot.json');
  const parameters = read('04-frozen-param-row.json');
  const before = structuredClone([normal, insufficient, sync, parameters]);

  const result = calibrate(parameters);
  const recorded = normal.judgement.system;
  assert.equal(result.parameter_source, 'row_as_hit');
  assert.equal(result.lookup.level, recorded.lookup.level);
  assert.deepEqual(result.lookup.key, recorded.lookup.key);
  for (const field of ['base_rate', 'prior_strength', 'n', 'k']) assert.equal(result[field], recorded[field]);
  assert.equal(result.lookup.adjustments[0].multiplier, recorded.lookup.adjustments[0].multiplier);
  approx(result.predicted_rate, recorded.predicted_rate);
  for (const field of ['low', 'high']) approx(result.interval[field], recorded.interval[field]);
  for (const field of ['k', 'n', 'z', 'method']) assert.equal(result.interval[field], recorded.interval[field]);
  assert.equal(auditResult(normal).status, 'matched');
  assert.equal(auditResult(normal.callback).status, 'matched');
  assert.equal(auditResult({callback: normal.callback}).status, 'matched');

  const current = Object.entries(parameters).find(([key]) => key.startsWith('table_state_at_query_'))[1];
  const currentRow = current.matched_key_current_row;
  assert.notEqual(calibrate({key: result.lookup.key, rows: [currentRow], credibility: result.lookup.adjustments[0].value})
    .predicted_rate, result.predicted_rate);

  for (const envelope of [insufficient, insufficient.callback]) {
    const system = envelope.judgement.system;
    assert.equal(system.evidence_level, 'D');
    assert.equal(system.content_grade, '无');
    assert.equal(system.action.code, 'insufficient');
    assert.equal(system.predicted_rate, null);
    assert.equal(system.interval, null);
    assert.equal(auditResult(envelope).status, 'insufficient');
  }

  const t0Audit = auditResult(sync);
  assert.equal(t0Audit.status, 't0');
  assert.equal(t0Audit.expected, null);
  assert.deepEqual(t0Audit.reported_interval, sync.data.snapshot.prediction.interval);
  assert.equal(t0Audit.reported_interval.low, 0);
  assert.deepEqual([normal, insufficient, sync, parameters], before);
  console.log('冻结命中行复算、任务产物、回调及 T0 同步结构核对通过。');
}

if (process.argv[2]) {
  const input = process.argv[2];
  if (fs.statSync(input).isDirectory()) {
    checkFrozenSamples(input);
  } else {
    const sample = readJson(input);
    const sampleBefore = structuredClone(sample);
    assert.equal(auditResult(sample.normal).status, 'matched');
    assert.equal(auditResult(sample.insufficient_evidence_c).status, 'insufficient');
    assert.deepEqual(sample, sampleBefore);
    console.log('附件回包一致，证据不足字段保留 null。');
  }
}

console.log('校准对账通过。');
