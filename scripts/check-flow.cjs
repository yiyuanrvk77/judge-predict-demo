// Exercise the same entry points embedded into the standalone HTML, without live services.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');
const { webcrypto } = require('node:crypto');
const { resolveObjectURL } = require('node:buffer');
const { Worker: ThreadWorker } = require('node:worker_threads');

const directory = path.join(__dirname, '..', 'src');
const read = name => fs.readFileSync(path.join(directory, name), 'utf8');
const browser = { performance, crypto: webcrypto, structuredClone, URL, Blob, setTimeout, clearTimeout, console };
browser.window = browser;
browser.DemoExample = JSON.parse(read('example.json'));
const sandbox = vm.createContext(browser);
vm.runInContext(read('adapter.js'), sandbox, { filename: 'adapter.js' });
const adapter = browser.PredictAdapter;
let captured;
browser.PredictAdapter = {
  evaluate(payload) {
    captured = structuredClone(payload);
    return adapter.evaluate(payload);
  },
};
vm.runInContext(read('flow.js'), sandbox, { filename: 'flow.js' });
const engine = browser.FlowEngine;
const steps = ['source', 'snapshot', 'claims', 'general', 'special', 'merge', 'grade', 'action', 'freeze', 'probability', 'trace'];
const tests = [];
function test(label, check) { tests.push({ label, check }); }
async function run(changes = {}) {
  const input = { ...structuredClone(engine.example), ...changes };
  const before = structuredClone(input);
  captured = undefined;
  const record = await engine.run(input);
  assert.deepEqual(input, before, 'input was modified');
  assert.equal(record.kind, '本地计算');
  assert.deepEqual(Array.from(record.flowSteps, row => row.id), steps);
  for (const row of record.flowSteps) {
    assert.ok(row.label && row.status && row.detail, 'empty node: ' + row.id);
    if (row.ms != null) assert.ok(Number.isFinite(row.ms) && row.ms >= 0, 'invalid measured time');
  }
  return record;
}

test('golden input, shared claims, cohort, and deduplication', async () => {
  const record = await run();
  assert.equal(record.probability, 40);
  assert.equal(record.grade, '中');
  assert.match(record.sample, /9\s*\/\s*20/);
  assert.ok(captured, 'no frozen inputs passed to the calculator');
  const key = row => JSON.stringify([row.claim_id, row.dimension, row.canonical_rule_id]);
  const general = new Set(captured.general_candidates.map(key));
  assert.ok(captured.special_candidates.some(row => general.has(key(row))), 'missing cross-branch match');
  assert.match(record.merge, /重复\s*[1-9]/);
  const audited = record.flowClaims.find(claim => claim.decisions.some(item => item.code === 'APPLIED'));
  assert.ok(audited, 'expected a claim with a scored rule');
  assert.equal(audited.action.code,'review');
  assert.equal(audited.decisions.find(item=>item.code==='APPLIED').rule_version,'rules-v1');
  assert.equal(audited.decisions.reduce((sum,item)=>sum+item.adopted_points,0),2);
  assert.equal(audited.decisions.find(item=>item.code==='DUPLICATE_RULE_HIT').adopted_points,0);
  assert.ok(record.flowClaims.some(claim=>claim.action.code==='watch_only'));
  assert.equal(record.flowAudit.frozen.input_snapshot_id,captured.snapshot.id);
  assert.ok(record.flowAudit.frozen.available_materials.every(asset=>asset.available_at<=record.flowAudit.frozen.prediction_at));
  assert.equal(record.flowAudit.trace.branches.length,2);
  assert.ok(record.flowAudit.trace.branches.every(branch=>branch.claim_version===record.flowAudit.frozen.claim_version));
});
test('evidence removed', async () => {
  const record = await run({ context: '', referenceFiles: [] });
  assert.equal(record.probability, null);
  const blocked = record.flowClaims.find(claim=>claim.primary_reason==='COUNTEREVIDENCE_MISSING');
  assert.equal(blocked.action.code,'collect_first');
  assert.ok(blocked.decisions.every(item=>item.adopted_points===0));
  assert.equal((await run({ context: '', referenceFiles: ['主体甲本次活动截至2026年12月3日.pdf'] })).probability, null,
    'a filename does not supply evidence text');
});
test('reference corroborates the claim', async () => {
  const record = await run({ context: '主体甲本次活动截至2026年12月1日。', referenceFiles: [] });
  assert.equal(record.probability, null, 'agreeing dates cannot score as a verified contradiction');
});
test('natural phrasing with an ISO date compares the calendar date to the terms', async () => {
  const statement = { title: '', body: '主体甲的本次活动将于2026-12-01结束。' };
  const mismatch = await run(statement);
  assert.equal(mismatch.probability, 40);
  assert.ok(captured.general_candidates.some(row => row.review === 'verified'));
  assert.ok(captured.special_candidates.some(row => row.review === 'verified'));
  const aligned = await run({ ...statement, context: '主体甲本次活动截至2026年12月1日。' });
  assert.equal(aligned.probability, null);
  assert.ok(captured.general_candidates.some(row => row.review === 'excluded'));
  assert.ok(captured.special_candidates.some(row => row.review === 'excluded'));
});
test('target changed', async () => {
  const record = await run({ subject: '主体丁' });
  assert.equal(record.probability, null);
});
test('restricted source', async () => {
  const record = await run({ source: 'restricted' });
  assert.match(record.action, /人工|监测|受限/);
  assert.equal(record.probability, null);
  assert.equal(record.grade, '未定档');
  assert.equal(captured, undefined, 'D−1 allowed the calculator to run');
  const skipped = record.flowSteps.filter(step => step.status === '跳过').map(step => step.id);
  assert.deepEqual(Array.from(skipped), ['claims', 'general', 'special', 'merge', 'grade']);
  const unknown = await run({ source: 'unknown' });
  assert.equal(unknown.probability, null);
  assert.equal(unknown.flowClaims.length, 0);
  assert.equal(captured, undefined);
  const media = await run({ source:'ordinary',media:'authoritative',originalSource:'来源甲',citationSource:'来源乙' });
  assert.equal(captured,undefined,'verified media choice should block both branches before scoring');
  assert.match(media.flowSteps[0].detail,/原始来源 来源甲.*文中引用 来源乙.*权威媒体/);
});
test('general rule still runs with the project-specific branch switched off', async () => {
  const record = await run({ topic: 'general' });
  assert.ok(captured.general_candidates.some(row => row.review === 'verified'));
  assert.equal(captured.special_candidates.length, 0);
  assert.equal(record.grade, '中');
  assert.equal(record.probability, null);
  assert.match(record.flowSteps.find(step => step.id === 'special').status, /未适用/);
});
test('different platform and observation window', async () => {
  assert.equal((await run({ platform: '其他演示平台' })).probability, null);
  assert.equal((await run({ windowDays: 30 })).probability, null);
});
test('empty source cannot be replaced with the supplied reference', async () => {
  // The form can reject empty input; the engine can return a missing-material state instead.
  try {
    const record = await run({ title: '', body: '' });
    assert.equal(record.probability, null);
    assert.equal(captured, undefined);
    assert.equal(record.grade, '未定档');
    assert.equal(record.action, '待补原文');
  } catch (error) {
    if (error.code === 'ERR_ASSERTION' || !/原文|正文|标题|内容|输入/.test(error.message)) throw error;
  }
});
test('quotation and explicit negation cannot inherit the original assertion score', async () => {
  const assertion = '主体甲本次活动于2026年12月1日结束。';
  assert.equal((await run({ title: '', body: assertion })).probability, 40, 'positive control for context');
  const quote = await run({ title: '', body: '据转述，“' + assertion + '”' });
  assert.equal(quote.probability, null);
  const negation = await run({ title: '', body: '主体甲本次活动并非于2026年12月1日结束。' });
  assert.equal(negation.probability, null);
});
test('unsupported claim', async () => {
  const record = await run({ title: '', body: '主体甲的书架是棕色的。' });
  assert.equal(record.probability, null);
});
test('code-point anchors refer to the actual frozen text', async () => {
  const input = structuredClone(engine.example);
  const record = await run({ title: '', body: '📘。' + input.body });
  assert.ok(record.flowSteps.find(step => step.id === 'claims'));
  assert.ok(captured?.claims.length, 'no anchors produced');
  const byId = new Map(captured.snapshot.assets.map(asset => [asset.id, asset]));
  for (const claim of captured.claims) {
    const anchor = claim.anchor;
    const asset = byId.get(anchor.asset_id);
    assert.equal(anchor.asset_version, asset.version);
    assert.equal(Array.from(asset.text).slice(anchor.start_cp, anchor.end_cp).join(''), anchor.quote);
  }
  assert.ok(captured.claims.some(claim => claim.anchor.start_cp >= 2),
    'test needs an anchor after the supplementary code point');
});
test('identical title and body share one scored claim with two anchors', async () => {
  const assertion = '主体甲本次活动于2026年12月1日结束。';
  const record = await run({ title: assertion, body: assertion });
  assert.equal(record.probability, 40);
  assert.equal(captured.claims.length, 1);
  assert.deepEqual(captured.claims[0].anchors.map(a => a.asset_id).sort(), ['body', 'title']);
  assert.equal(captured.general_candidates.length, 1);
  assert.equal(captured.special_candidates.length, 1);
});
test('ASR and OCR retain their own anchors, with unconfirmed speaker', async () => {
  const original = '主体甲本次活动于2026年12月1日结束。';
  const record = await run({ title: '', body: '', transcript: original, ocr: original });
  assert.equal(record.probability, null);
  const anchors = captured.claims.flatMap(c => c.anchors);
  assert.deepEqual(anchors.map(a => a.asset_id).sort(), ['ocr', 'transcript']);
  assert.ok(captured.claims.every(c => c.stance === 'unknown'));
});
test('short and unavailable parallel paths both preserve the outcome', async () => {
  const short = await run({ title: '', body: '主体甲本次活动于2026年12月1日结束。' });
  assert.equal(short.probability, 40);
  assert.match(short.flowMode, /短文本串行/);
  const serial = await run();
  assert.match(serial.flowMode, /未提供 Worker.*串行/);
  // File/enterprise policies may reject Blob-backed Worker construction even when the API exists.
  let attempted = 0;
  browser.Worker = class { constructor() { attempted++; throw Error('Workers blocked'); } };
  try {
    const recovered = await run();
    assert.ok(attempted > 0);
    assert.match(recovered.flowMode, /未完成.*串行/);
    assert.equal(recovered.probability, serial.probability);
    assert.equal(recovered.grade, serial.grade);
    assert.equal(recovered.merge, serial.merge);
  } finally {
    delete browser.Worker;
  }
});
test('two separate Node workers execute the emitted browser worker script and reply', async () => {
  const baseline = await run();
  const sent = [], replies = [], threadIds = new Set();
  let maxOutstanding = 0;
  // Only adapt browser message transport. Each worker executes the application's actual Blob script.
  const transport = [
    "const { parentPort } = require('node:worker_threads');",
    "globalThis.self = { postMessage: result => parentPort.postMessage(result) };",
    "parentPort.on('message', data => self.onmessage({data}));"
  ].join('\n');
  class LocalThread {
    constructor(url) {
      this.source = resolveObjectURL(url);
      assert.ok(this.source instanceof Blob, 'expected an active application-created Blob URL');
    }
    async postMessage(job) {
      sent.push(job.branch);
      maxOutstanding = Math.max(maxOutstanding, sent.length - replies.length);
      try {
        const source = await this.source.text();
        if (this.closed) return;
        this.thread = new ThreadWorker(transport + '\n' + source, { eval: true });
        threadIds.add(this.thread.threadId);
        this.thread.once('error', error => this.onerror(error));
        this.thread.once('message', data => {
          replies.push({ branch: job.branch, data });
          this.onmessage({ data });
        });
        this.thread.postMessage(job);
      } catch (error) {
        this.onerror(error);
      }
    }
    terminate() {
      this.closed = true;
      this.thread?.terminate();
    }
  }
  browser.Worker = LocalThread;
  try {
    const record = await run();
    assert.match(record.flowMode, /双 Worker 并行/);
    assert.deepEqual(sent.sort(), ['general', 'special']);
    assert.equal(threadIds.size, 2);
    assert.equal(maxOutstanding, 2, 'branch dispatches did not overlap');
    assert.equal(replies.length, 2);
    for (const reply of replies) {
      const row = reply.data.rows.find(candidate => candidate.review === 'verified');
      assert.ok(row, 'worker returned no usable rule result');
      assert.equal(Boolean(row.project_id), reply.branch === 'special');
    }
    assert.equal(record.grade, baseline.grade);
    assert.equal(record.probability, baseline.probability);
    assert.equal(record.merge, baseline.merge);
  } finally {
    delete browser.Worker;
  }
});

(async () => {
  let failed = 0;
  for (const { label, check } of tests) {
    try { await check(); console.log('PASS', label); }
    catch (error) { failed++; console.error('FAIL', label, error.stack); }
  }
  console.log(tests.length - failed, 'of', tests.length, 'flow scenarios passed');
  process.exitCode = failed ? 1 : 0;
})();
