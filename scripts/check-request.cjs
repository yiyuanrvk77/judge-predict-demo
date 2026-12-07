"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {test} = require("node:test");
const src = path.join(__dirname, "../src");
const sandbox = {window:{}};
vm.runInNewContext(fs.readFileSync(path.join(src,"online-request.js"),"utf8"), sandbox);
const api = sandbox.window.OnlineRequest;
const example = JSON.parse(fs.readFileSync(path.join(src,"request-example.json"),"utf8"));

test("sample can be imported, previewed and copied without a server", () => {
  assert.deepEqual(JSON.parse(api.stringify(example)), example);
  assert.equal(api.stringify(JSON.stringify(example)),api.stringify(example));
});

test("body is an exact alias and conflicting source material is rejected", () => {
  assert.equal(api.stringify({body:" 原文\n"}),api.stringify({content:" 原文\n"}));
  assert.deepEqual(JSON.parse(api.stringify({body:"甲",content:"甲"})),{content:"甲"});
  assert.throws(()=>api.normalize({body:"甲",content:"乙"}),/content 与 body/);
});

test("url does not identify, deduplicate or require a project or subject", () => {
  const first=api.normalize({url:example.url,subject_id:27});
  const second=api.normalize({url:example.url,subject_id:28});
  assert.notEqual(first.subject_id,second.subject_id);
  assert.deepEqual(JSON.parse(api.stringify({content:"独立文本"})),{content:"独立文本"});
  assert.equal(api.normalize({project_id:"0002"}).project_id,"0002");
  assert.throws(()=>api.normalize({project_id:{name:"演示项目"}}),/project_id/);
});

test("top-level and options keys are restricted to the request contract", () => {
  for (const key of ["news_uuid","topic_id","judgement_id","data","subject_name","project","unknown"])
    assert.throws(()=>api.normalize({[key]:"x"}),new RegExp(key));
  assert.throws(()=>api.normalize({options:{timeout_ms:5}}),/options\.timeout_ms/);
});

test("each confirmed enum accepts only its exact declared values", () => {
  for (const [name,values] of Object.entries({
    mode:["fast","standard","deep"],response_level:["auto","t0","t1","t2"],gate:["auto","skip","force"]
  })) {
    for (const value of values) assert.equal(api.normalize({options:{[name]:value}}).options[name],value);
    for (const value of [values[0].toUpperCase(),"",null,0,false]) {
      assert.throws(()=>api.normalize({options:{[name]:value}}),new RegExp("options\\."+name));
    }
  }
});

test("optional fields pass JSON values through, including an explicit false and nested file references", () => {
  const fields={stats:{counter:0},reference_files:[{opaque_key:"x"},"ref2"],options:{
    event_lookup:false,web_search:true,credibility_down:0,credibility_up:{opaque_setting:1}
  }};
  const out=api.normalize(fields);
  assert.deepEqual(JSON.parse(JSON.stringify(out)),fields);
  out.stats.counter=1;
  out.reference_files[0].opaque_key="y";
  assert.equal(fields.stats.counter,0);
  assert.equal(fields.reference_files[0].opaque_key,"x");
  assert.throws(()=>api.normalize({stats:[]}),/stats/);
  assert.throws(()=>api.normalize({reference_files:{}}),/reference_files/);
});

test("ISO time preserves the instant and fractional precision in UTC+08", () => {
  assert.equal(api.normalize({published_at:"2026-12-31T22:05:02.00480Z"}).published_at,"2027-01-01T06:05:02.00480+08:00");
  assert.equal(api.normalize({published_at:"2024-02-29T23:40-04:00"}).published_at,"2024-03-01T11:40:00+08:00");
  for (const invalid of ["2025-02-29T10:00Z","2026-12-03T09:00","2026-11-31T09:00Z","2026-12-03T25:00Z","2026-12-03T01:00+08:90"])
    assert.throws(()=>api.normalize({published_at:invalid}),/published_at/);
});

test("invalid JSON and non-serializable JavaScript values fail before preview", () => {
  assert.throws(()=>api.normalize("{"),/JSON/);
  assert.throws(()=>api.normalize("[]"),/对象/);
  assert.throws(()=>api.normalize({stats:{count:NaN}}),/stats\.count/);
  const cycle={}; cycle.self=cycle;
  assert.throws(()=>api.normalize({stats:cycle}),/stats\.self/);
});
