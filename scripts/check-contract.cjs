const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = path.join(__dirname, '../src');
const examples = JSON.parse(fs.readFileSync(path.join(source, 'service-example.json'), 'utf8'));
// The previous versioned import remains available for older exported files.
const sample = {
  schema:'judge-service-result/v1', illustrative:true, id:'legacy-example', title:'旧版示例', subject:'主体甲', platform:'平台甲',
  content_grade_scale:{version:'four-a', ids:['C1','C2','C3','C4']}, legacy_grade:'中', content_grade:'C2',
  legacy_mapping:{version:'migration-a', content_grade_version:'four-a',
    rows:['无','低','中','高','极高'].map((legacy_grade,i)=>({legacy_grade, content_grade:['C1','C1','C2','C3','C4'][i]}))},
  platform_score:6, display_grade:'D3', platform_mapping:{version:'display-a', content_grade_version:'four-a',
    rows:[{platform:'平台甲',content_grade:'C2',platform_score:6,display_grade:'D3'}]},
  calibration:{version:'parameters-a',window_days:null,scenario:null,probability_pct:36,wilson_interval_pct:[31.43,68.57],
    fallback_level:2,k:12,n:24,confidence_adjustment:{factor:0.8}}
};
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

function replay(name, edit) {
  const input = structuredClone(examples[name]);
  if (edit) edit(input, input.judgement.system);
  const original = JSON.stringify(input);
  const out = evaluate(input);
  assert.equal(JSON.stringify(out.rawEnvelope), original, 'replay retains all fields');
  assert.equal(JSON.stringify(input), original, 'import does not mutate the envelope');
  return out;
}
const normal = replay('normal');
assert.equal(normal.persistResult,true);
assert.equal(normal.grade,'低有');
assert.equal(normal.displayGrade,'中');
assert.equal(normal.finalGradeV25,'中下架概率');
assert.equal(normal.probability,31.25);
assert.deepEqual(Array.from(normal.interval),[17.95,48.57]);
assert.equal(normal.system,normal.calibration);
assert.equal(normal.evidenceLevel,'B');
assert.equal(normal.subjectState,'auto');
assert.equal(normal.action,examples.normal.judgement.system.action.text);
assert.deepEqual(normal.lookup,examples.normal.judgement.system.lookup);
assert.deepEqual(normal.risk,examples.normal.judgement.system.risk);
assert.equal(normal.windowDays,null);
const missing = replay('insufficient');
assert.equal(missing.insufficient,true);
assert.equal(missing.probability,null);
assert.equal(missing.interval,null);
assert.equal(missing.contentGrade,null);
assert.equal(missing.displayGrade,null);
assert.equal(missing.subjectState,'none');
for (const evidence_level of ['A','B','C','D']) {
  assert.equal(replay('normal',(_,s)=>s.evidence_level=evidence_level).evidenceLevel,evidence_level);
}
for (const content_grade of ['高','中','低有','低无','无']) {
  assert.equal(replay('normal',(_,s)=>s.content_grade=content_grade).contentGrade,content_grade);
}
for (const final_grade of ['无','低','中','高']) {
  assert.equal(replay('normal',(_,s)=>s.final_grade=final_grade).finalGrade,final_grade);
}
const authoritative = replay('normal',(p,s)=>{
  p.judgement.jev.takedown_probability=0.9;
  p.judgement.detail['内容档']='高';
  p.legacy12['下架概率']='高';
  p.features.calibrate.interval={low:0,high:1};
  s.predicted_rate=0;
  s.interval.low=0;
  s.interval.high=1;
  s.n=5;
  s.k=5;
  s.lookup.adjustments=[{factor:0.8}];
  p.features.future_extension={extra:['preserved']};
});
assert.equal(authoritative.grade,'低有');
assert.equal(authoritative.probability,0);
assert.deepEqual(Array.from(authoritative.interval),[0,100]);
assert.equal(authoritative.platformScore,7);
const t0 = replay('normal',(_,s)=>{ s.t0=true;s.wide=true;s.predicted_rate=null;s.interval.low=0.1;s.interval.high=0.8; });
assert.equal(t0.t0,true);
assert.equal(t0.probability,null);
assert.deepEqual(Array.from(t0.interval),[10,80]);
for (const edit of [
  p=>p.judgement_id='js-123', p=>p.callback.judgement_id='js-000000000000',
  p=>p.persist_backend='other',p=>p.persisted=true,p=>p.version='2.0.0',
  p=>p.payload_version='2.0',p=>p.event='other',p=>delete p.judgement.detail,
  (_,s)=>s.content_grade='极高',(_,s)=>s.final_grade='C1',(_,s)=>s.evidence_level='E',
  (_,s)=>s.subject_state='other',(_,s)=>s.platform_score='7',(_,s)=>s.platform_score=0,(_,s)=>s.predicted_rate=35,
  (_,s)=>s.interval.low=2,(_,s)=>s.interval.low=0.9,(_,s)=>s.insufficient=true,(_,s)=>s.t0=true
]) assert.throws(()=>replay('normal',edit));
console.log('Verified persist envelope, service authority, units, T0 and insufficient-evidence replay.');
