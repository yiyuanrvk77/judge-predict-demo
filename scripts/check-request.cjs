"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {test} = require("node:test");
const src = path.join(__dirname, "../src");
const sandbox = {window:{},URL};
vm.runInNewContext(fs.readFileSync(path.join(src,"online-request.js"),"utf8"), sandbox);
const api = sandbox.window.OnlineRequest;
const {snapshot:example,flows} = JSON.parse(fs.readFileSync(path.join(src,"request-example.json"),"utf8"));

test("sample can be imported, previewed and copied without a server", () => {
  assert.deepEqual(JSON.parse(api.stringify(example)), example);
  assert.deepEqual(Object.keys(example.input),["url","title","content","author","platform_hint","published_at","stats"]);
  assert.equal(example.content,undefined);
  assert.equal(api.stringify(JSON.stringify(example)),api.stringify(example));
  assert.deepEqual(JSON.parse(api.stringify(flows)),flows);
  assert.equal(api.preview(example).endpoint,"snapshot");
  assert.equal(api.preview(flows).endpoint,"flows");
});

test("old flat posts and body aliases migrate losslessly into input", () => {
  const {input,...header}=example;
  assert.deepEqual(JSON.parse(api.stringify({...input,...header})),example);
  for (const draft of [{body:" 原文\n"}, {content:" 原文\n"}, {input:{body:" 原文\n"}}, {body:" 原文\n",input:{content:" 原文\n"}}])
    assert.deepEqual(JSON.parse(api.stringify(draft)),{input:{content:" 原文\n"}});
  assert.deepEqual(JSON.parse(api.stringify({url:"https://example.org/a",input:{title:"仅标题"}})),
    {input:{url:"https://example.org/a",title:"仅标题"}});
});

test("top-level values take precedence, content uses body as fallback",()=>{
  assert.throws(()=>api.normalize({body:"甲",content:"乙"}),/不一致/);
  for (const draft of [{input:{body:"甲",content:"乙"}},
    {input:{body:"甲"},content:"乙"},{input:{content:"甲"},body:"乙"}]) {
    assert.equal(api.normalize(draft).input.content,"乙");
    assert.ok(api.preview(draft).notes.length);
  }
  assert.equal(api.normalize({input:{content:"",body:"可用原文"}}).input.content,"可用原文");
  assert.equal(api.normalize({input:{author:"内"},author:"外"}).input.author,"外");
  assert.equal(api.normalize({input:{subject_id:"内",options:{mode:"deep"}},subject_id:"外"}).subject_id,"外");
  assert.equal(api.normalize({input:{options:{mode:"deep"}}}).options.mode,"deep");
  const draft={input:{published_at:"2026-12-03T09:00:00+08:00",stats:{a:1,b:2}},
    published_at:"2026-12-03T01:00:00Z",stats:{b:2,a:1}};
  assert.deepEqual(JSON.parse(api.stringify(draft)),{input:draft.input});
});

test("url does not identify, deduplicate or require a project or subject", () => {
  const first=api.normalize({url:example.input.url,subject_id:"27"});
  const second=api.normalize({url:example.input.url,subject_id:"28"});
  assert.notEqual(first.subject_id,second.subject_id);
  assert.deepEqual(JSON.parse(api.stringify({content:"独立文本"})),{input:{content:"独立文本"}});
  assert.equal(api.normalize({project_id:"0002"}).project_id,"0002");
  assert.throws(()=>api.normalize({project_id:{name:"演示项目"}}),/project_id/);
});

test("top-level and options keys are restricted to the request contract", () => {
  for (const key of ["news_uuid","topic_id","judgement_id","subject_name","project","unknown"])
    assert.throws(()=>api.normalize({[key]:"x"}),new RegExp(key));
  for(const key of ["submit","news_uuid"])
    assert.throws(()=>api.normalize({input:{[key]:"x"}}),new RegExp("input\\."+key));
  for(const value of [null,[],17])
    assert.throws(()=>api.normalize({input:value}),/input/);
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

test("transport metadata stays on the envelope and input stats are deep copied", () => {
  const fields={input:{stats:{counter:0}},data:{opaque_field:"x"},biz_key:"demo",
    priority:"low",callback_url:"https://example.org/callback",submit:false,
    reference_files:["tos://example-fixtures/ref-a","ref2"],options:{event_lookup:false,web_search:true,
    credibility_down:0.25,credibility_up:2}};
  const out=api.normalize(fields);
  assert.deepEqual(JSON.parse(JSON.stringify(out)),fields);
  out.input.stats.counter=1;
  out.reference_files[0]="y";
  assert.equal(fields.input.stats.counter,0);
  assert.equal(fields.reference_files[0],"tos://example-fixtures/ref-a");
  assert.throws(()=>api.normalize({stats:[]}),/stats/);
  assert.throws(()=>api.normalize({reference_files:{}}),/reference_files/);
});

test("known HTTP 400 cases fail offline with a field-specific error", () => {
  assert.throws(()=>api.normalize({...example,subject_id:123}),/subject_id/);
  assert.throws(()=>api.normalize({...example,reference_files:{}}),/reference_files/);
  assert.throws(()=>api.normalize({...example,reference_files:[{}]}),/reference_files/);
  assert.throws(()=>api.normalize({...example,options:{event_lookup:"true"}}),/event_lookup/);
  assert.throws(()=>api.normalize({...example,options:{web_search:"false"}}),/web_search/);
  for (const name of ["credibility_down","credibility_up"]) {
    for (const value of [0,-1,2.001,"1",false,null,Infinity]) {
      assert.throws(()=>api.normalize({...example,options:{[name]:value}}),new RegExp(name));
    }
    for (const value of [0.001,1,2]) assert.equal(api.normalize({...example,options:{[name]:value}}).options[name],value);
  }
});

test("flow validation covers strategy, business key, versions, payload, priority and callback",()=>{
  const edits=[
    [p=>p.strategy_id="unsupported","strategy_id"],[p=>delete p.strategy_id,"strategy_id"],
    [p=>delete p.biz_key,"biz_key"],[p=>p.biz_key="甲".repeat(129),"biz_key"],
    [p=>delete p.payload_version,"payload_version"],[p=>p.payload_version="2.0","payload_version"],
    [p=>p.payload=[],"payload"],[p=>p.payload=null,"payload"],[p=>p.payload="{}","payload"],
    [p=>p.payload.payload_version="2.0","payload_version"],[p=>p.priority="urgent","priority"],
    [p=>p.callback_url="http://127.0.0.1/callback","callback_url"]
  ];
  for (const [edit,field] of edits) {
    const candidate=structuredClone(flows); edit(candidate);
    assert.throws(()=>api.normalize(candidate,"flows"),new RegExp(field));
  }
  assert.throws(()=>api.normalize(example,"flows"));
  assert.throws(()=>api.normalize(flows,"snapshot"));
  for(const [key,value] of [["subject_id",12],["project_id",12],["background_info",{}],["data",[]],["submit","false"]])
    assert.throws(()=>api.normalize({...example,[key]:value}),new RegExp(key));
});

test("accepted empty input, absent kernel and deferred planning are separate outcomes",()=>{
  assert.deepEqual(JSON.parse(api.stringify({})),{});
  assert.match(api.preview({}).notes.join(" "),/证据不足/);
  const t2=api.preview({input:{options:{response_level:"t2"}}});
  assert.equal(t2.request.options.response_level,"t2");
  assert.match(t2.notes.join(" "),/501/);
  const empty=api.preview({...flows,payload:{}});
  assert.deepEqual(JSON.parse(JSON.stringify(empty.request.payload)),{});
  assert.match(empty.notes.join(" "),/PAYLOAD_INVALID/);
  const inner=api.preview({...flows,payload:{...flows.payload,biz_key:"ignored-example"}});
  assert.equal(inner.request.biz_key,flows.biz_key);
  assert.match(inner.notes.join(" "),/payload.biz_key/);
  assert.ok(!api.preview(example).notes.some(x=>x.includes("PAYLOAD_INVALID")));
  assert.ok(!api.preview(flows).notes.some(x=>x.includes("PAYLOAD_INVALID")));
});

test("ISO time preserves the instant and fractional precision in UTC+08", () => {
  assert.equal(api.normalize({published_at:"2026-12-31T22:05:02.00480Z"}).input.published_at,"2027-01-01T06:05:02.00480+08:00");
  assert.equal(api.normalize({input:{published_at:"2024-02-29T23:40-04:00"}}).input.published_at,"2024-03-01T11:40:00+08:00");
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
