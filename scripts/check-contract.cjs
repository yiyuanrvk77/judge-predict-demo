const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = path.join(__dirname, '../src');
const sample = JSON.parse(fs.readFileSync(path.join(source, 'service-example.json'), 'utf8'));
const env = {window: {}};
vm.runInNewContext(fs.readFileSync(path.join(source, 'adapter.js'), 'utf8'), env);
const {evaluate} = env.window.PredictAdapter;

function run(edit) {
  const input = structuredClone(sample);
  if (edit) edit(input);
  const before = JSON.stringify(input);
  const result = evaluate(input);
  assert.equal(JSON.stringify(input), before);
  return result;
}

const base = run();
assert.equal(base.serviceResult, true);
assert.equal(base.illustrative, true);
assert.equal(base.demoGrade, '中');
assert.equal(base.contentGrade, 'C2');
assert.equal(base.platformScore, 6);
assert.equal(base.displayGrade, 'D3');
assert.equal(base.probability, 36);
assert.deepEqual(base.interval, [31.43, 68.57]);
assert.deepEqual(base.calibration, sample.calibration);
assert.equal(base.windowDays, null);
assert.equal(base.windowLabel, '旧键未分窗');

for (const legacy of ['无', '低']) {
  const mapped = run(p => {
    delete p.content_grade;
    delete p.display_grade;
    p.legacy_grade = legacy;
  });
  assert.equal(mapped.contentGrade, 'C1');
  assert.equal(mapped.displayGrade, null);
}
const missingCrosswalk = run(p => {
  delete p.legacy_mapping;
  delete p.content_grade;
});
assert.equal(missingCrosswalk.contentGrade, null);
assert.equal(missingCrosswalk.displayGrade, null);
assert.match(missingCrosswalk.summary, /对照表/);
assert.equal(missingCrosswalk.probability, 36, 'preserve the separately supplied service probability');

// An authoritative four-grade result does not require a legacy score.
const native = run(p => {
  delete p.legacy_grade;
  delete p.legacy_mapping;
});
assert.equal(native.contentGrade, 'C2');
assert.equal(native.demoGrade, null);

for (const edit of [
  p => p.content_grade_scale.ids.push('C5'),
  p => p.content_grade_scale.ids[1] = 'C1',
  p => p.content_grade = 'C5',
  p => p.legacy_mapping.rows.pop(),
  p => p.legacy_mapping.rows[0].legacy_grade = '低',
  p => p.legacy_mapping.content_grade_version = 'older',
  p => p.content_grade = 'C3',
  p => p.platform_mapping.content_grade_version = 'older',
  p => p.platform_mapping.rows.push(p.platform_mapping.rows[0]),
  p => p.display_grade = 'another grade',
  p => p.platform_score = '6',
  p => p.calibration.wilson_interval_pct = [57,32],
  p => p.calibration.probability_pct = 101,
  p => p.calibration.window_days = 8
]) assert.throws(() => run(edit));

// The import never recalculates a point or interval, applies a confidence multiplier,
// or mixes cohorts when a display mapping or a calibration field is missing.
const zero = run(p => {
  p.calibration.probability_pct = 0;
  p.calibration.k = 24;
  p.calibration.window_days = 30;
  p.calibration.scenario = '示例场景';
  p.calibration.confidence_adjustment = null;
  p.platform_score = 0;
});
assert.equal(zero.probability, 0);
assert.equal(zero.windowDays, 30);
assert.equal(zero.scenario, '示例场景');
assert.equal(zero.platformScore, 0);
assert.equal(zero.displayGrade, null);
assert.deepEqual(zero.interval, sample.calibration.wilson_interval_pct);
assert.equal(run(p => delete p.calibration.probability_pct).probability, null);
assert.equal(run(p => delete p.calibration.wilson_interval_pct).interval, null);
assert.equal(run(p => delete p.calibration.window_days).windowLabel, '观察窗未提供');
assert.equal(run(p => delete p.calibration).calibration, null);
assert.equal(run(p => delete p.platform_mapping).displayGrade, null);
assert.equal(run(p => p.platform = '平台乙').displayGrade, null);
console.log('Verified four-grade mapping, independent display grades and read-only service calibration.');
