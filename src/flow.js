/* Browser-only raw text pipeline. Evidence, rule decisions and parameter versions
   stay with the record. The small installed ruleset is for a fictional activity. */
(() => {
  "use strict";

  const example = Object.freeze({
    url: "https://example.org/judge-demo/activity", title: "主体甲活动时间讨论（虚构样例）",
    body: "主体甲本次活动于2026年12月1日结束。\n读者问：“主体甲本次活动于2026年12月1日结束吗？”\n我觉得主体甲本次活动很有意思。",
    subject: "主体甲", author: "演示用户甲", platform: "平台甲", source: "ordinary",
    context: "主体甲本次活动截至2026年12月3日。", windowDays: 7, topic: "activity",
    transcript: "", ocr: "", referenceFiles: Object.freeze([])
  });
  const assetNames = {title:"标题", body:"正文", transcript:"ASR 转写", ocr:"OCR 文字", terms:"投前参考材料"};
  const stanceNames = {assertion:"直接陈述",quotation:"转引",negated:"否定",clarification:"澄清",opinion:"个人观点",question:"疑问",unknown:"归属待核"};
  const sourceNames = {ordinary:"普通来源",restricted:"受限来源",unknown:"来源待核"};
  const mediaNames = {ordinary:"普通来源",authoritative:"权威媒体",official:"官方机构",unknown:"媒体层级待核"};
  const branchVersion = "local-branch-v2";
  const now = () => performance.now();
  const group = (name, fields) => ({name, fields});
  let sequence = 0;

  function snapshotInput(raw, at, id) {
    const text = key => typeof raw[key] === "string" ? raw[key] : "";
    const assets = Object.entries({title:text("title"),body:text("body"),transcript:text("transcript"),ocr:text("ocr"),terms:text("context")})
      .filter(([,value]) => value.trim())
      .map(([key,value]) => Object.freeze({id:key, version:id + "-" + key, available_at:at, status:"done", text:value}));
    if (assets.some(asset => asset.text.length > 80000))
      throw Error("单个原文字段超过本地演示的 8 万字符上限。请按文章分条运行。");
    const source = Object.hasOwn(sourceNames, raw.source) ? raw.source : "unknown";
    const media = Object.hasOwn(mediaNames,raw.media) ? raw.media : "unknown";
    const provenance = Object.freeze({
      current_account:text("author").trim(), original_source:text("originalSource").trim(),
      cited_source:text("citationSource").trim(), media_tier:media, verification:"manual_input"
    });
    const effectiveSource = ["authoritative","official"].includes(media) ? "restricted" : source;
    return Object.freeze({id, at, assets:Object.freeze(assets), source:effectiveSource, provenance,
      url:text("url").trim(), subject:text("subject").trim(),
      author:text("author").trim(), platform:text("platform").trim(), topic:raw.topic === "activity" ? "activity" : "general",
      windowDays:Number(raw.windowDays), files:Object.freeze(Array.isArray(raw.referenceFiles) ? raw.referenceFiles.filter(file => typeof file === "string").slice() : [])});
  }

  function inspectStance(quote) {
    if (/[?？]|是否|是真的吗/.test(quote)) return "question";
    if (/澄清|辟谣|更正/.test(quote)) return "clarification";
    if (/并非|没有|并未|否认|不实|不成立|不是/.test(quote)) return "negated";
    if (/[“”「」『』"‘’]|转引|转述|转载|据称|有人说|网传|报道称|(?:车主|司机|驾驶员|店员|经销商|第三方)(?:称|表示|说)/.test(quote)) return "quotation";
    if (/我觉得|我认为|在我看来|个人观点/.test(quote)) return "opinion";
    return "assertion";
  }

  function findTarget(quote,subject) {
    const explicit=quote.match(/(?:批评对象是|指责的是|批评的是|矛头指向|被批评的是)(?:这名|该名|该)?(车主|司机|驾驶员|店员|经销商|第三方)/)
      || quote.match(/(车主|司机|驾驶员|店员|经销商|第三方)(?:本人|私自|疑似|涉嫌|擅自|恶意|故意|的)?(?:违规停车|违停|乱停|停车占道|占用车位|辱骂|伪造|造假)/);
    if (explicit) return explicit[1];
    if (!subject || !quote.includes(subject) || /车主|司机|驾驶员|店员|经销商|第三方/.test(quote.replaceAll(subject,""))) return "";
    return subject;
  }

  function extractClaims(input) {
    const claims = [];
    const known = new Map();
    for (const asset of input.assets.filter(item => item.id !== "terms")) {
      const chars = Array.from(asset.text);
      let start = 0;
      let quoteDepth = 0;
      let quotedSegment = false;
      function add(end) {
        let left = start, right = end;
        while (left < right && /\s/u.test(chars[left])) left++;
        while (right > left && /\s/u.test(chars[right-1])) right--;
        if (right <= left) return;
        const quote = chars.slice(left,right).join("");
        const multimedia = asset.id === "transcript" || asset.id === "ocr";
        let stance = inspectStance(quote);
        if (stance === "assertion" && quotedSegment) stance = "quotation";
        if (stance === "assertion" && multimedia) stance = "unknown";
        const speaker = multimedia ? "多媒体发言人待核" : stance === "quotation" || stance === "question" ? "引述或提问者待核" : input.author || "发言人待补";
        const target = findTarget(quote,input.subject);
        const anchor = {asset_id:asset.id,asset_version:asset.version,start_cp:left,end_cp:right,quote};
        const key = JSON.stringify([quote,speaker,target,stance]);
        if (known.has(key)) {
          known.get(key).anchors.push(anchor);
          return;
        }
        const claim = {id:"C"+(claims.length+1),version:input.id+"-claims",available_at:input.at,
          field:asset.id,quote,speaker,target,stance,anchor,anchors:[anchor]};
        known.set(key,claim);
        claims.push(claim);
      }
      for (let i=0; i<chars.length; i++) {
        const ch = chars[i];
        if (/[“「『]/.test(ch)) { quoteDepth++; quotedSegment = true; }
        if (/[”」』]/.test(ch)) { quoteDepth = Math.max(0, quoteDepth-1); quotedSegment = true; }
        if (ch === '"') { quoteDepth = quoteDepth ? 0 : 1; quotedSegment = true; }
        if (!/[。！？!?；;\r\n]/.test(ch)) continue;
        if (quoteDepth && !/[\n\r]/.test(ch)) continue;
        add(i+1); start=i+1; quotedSegment = quoteDepth>0;
      }
      add(chars.length);
    }
    if (claims.length > 800) throw Error("原文超过本地演示的 800 个不同句段上限。请按文章分条运行。");
    for (const c of claims) {
      c.anchors.forEach(Object.freeze); Object.freeze(c.anchors); Object.freeze(c);
    }
    return Object.freeze(claims);
  }

  // This closed function runs identically on the main thread and in a Blob worker.
  function checkBranch(job) {
    const started = performance.now();
    const {branch,claims,scope,generalScope,reference,at,author} = job;
    const specific = branch === "special";
    const rows = [], notes = [], findings = [];
    const categories = [
      ["侮辱",/辱骂|侮辱|蠢货|废物/], ["诽谤",/诽谤|造假|诈骗|伪造/],
      ["误导",/误导|虚假宣传|以次充好/], ["隐私",/隐私|身份证号|住址|手机号|电话号码/],
      ["传闻",/传闻|网传|据说|听说/], ["抹黑",/抹黑|恶意攻击|恶意诋毁/]
    ];
    // A single explicit activity deadline. Apply the same semantics to the
    // statement and its reference, including when they use different notation.
    function deadline(value) {
      const sentence=value.trim().replace(/[ \t\u3000]/gu,"").replace(/[。.！!]$/u,"");
      const prefix=/^主体甲(?:的)?(?:本次|本期|此次|这次)活动/u.exec(sentence);
      if (!prefix) return null;
      const predicate=sentence.slice(prefix[0].length);
      const dates=predicate.match(/20\d{2}(?:年\d{1,2}月\d{1,2}日|-\d{1,2}-\d{1,2}|\/\d{1,2}\/\d{1,2})/gu);
      if (!dates || dates.length!==1) return null;
      const form=predicate.replace(dates[0],"@");
      const endsOn=/^(?:将于|于|定于|将在|在)@(?:当天)?(?:截止|结束|到期)$/u;
      const runsUntil=/^(?:截至|截止至|截止到|延续至|持续至)@$/u;
      const namedDate=/^(?:的)?(?:截止日期|截止时间|截止日|结束日期|结束时间|结束日)(?:为|是|定为|[：:])@$/u;
      if (!(endsOn.test(form)||runsUntil.test(form)||namedDate.test(form))) return null;
      const [y,month,d]=dates[0].match(/\d+/gu).map(Number);
      const date = new Date(Date.UTC(y,month-1,d));
      return date.getUTCFullYear() === y && date.getUTCMonth()+1 === month && date.getUTCDate() === d ? date.getTime() : null;
    }
    const referenceDate = reference ? deadline(reference.text) : null;
    const datesByClaim = new Map();
    for (const c of claims) {
      if (c.target!=="主体甲" || c.stance!=="assertion") continue;
      const date=deadline(c.quote);
      if (date!==null) datesByClaim.set(c.id,date);
    }
    const conflictingDates=new Set(datesByClaim.values()).size>1;
    const firstClaimByDate=new Map();
    if (specific && !scope) notes.push("本次主体、平台或专题未匹配已装载的示例活动规则，保留通用线结果。");
    for (const c of claims) {
      if (specific && !scope) break;
      const prefix = c.id + " · ";
      function finding(code, reason, evidence_status, candidate = null, duplicate_of = null) {
        findings.push({claim_id:c.id,code,reason,evidence_status,candidate,duplicate_of});
        notes.push(prefix+reason);
      }
      function row(dimension,rule,review,code,reason,evidence_status) {
        const r = {claim_id:c.id,claim_version:c.version,available_at:at,dimension,canonical_rule_id:rule,
          rule_version:rule === "DEMO-R1" ? "rules-v1" : "待接入",review,reason};
        if (specific) Object.assign(r,{project_id:"DEMO-P01",topic_id:"DEMO-T01"});
        if (review === "verified") r.evidence = {asset_id:reference.id,version:reference.version,quote:reference.text};
        rows.push(r);
        finding(code,reason,evidence_status,r);
      }
      if ((specific ? scope : generalScope) && datesByClaim.has(c.id)) {
        const date=datesByClaim.get(c.id);
        if (!author) row("活动事实","DEMO-R1","pending","QUOTE_CONTEXT_UNVERIFIED","有明确截止日期，原文发言人待补。","located");
        else if (conflictingDates) row("活动事实","DEMO-R1","pending","FACT_PENDING","同一活动在原文有多个截止日期，需核实版本和语境。","pending");
        else if (firstClaimByDate.has(date)) finding("DUPLICATE_RULE_HIT","与 "+firstClaimByDate.get(date)+" 指向同一截止日期，保留原句，合并核验。","located",null,firstClaimByDate.get(date));
        else if (referenceDate === null) row("活动事实","DEMO-R1","pending","COUNTEREVIDENCE_MISSING","缺可核对的投前活动条款，须有主体和完整截止日期。","missing");
        else if (referenceDate === date) row("活动事实","DEMO-R1","excluded","NO_MATCH","原句日期与本次输入的活动条款一致。","verified");
        else row("活动事实","DEMO-R1","verified","APPLIED",specific ? "专项核对同一活动、同一日期条款，原句截止日期与材料不一致。" : "通用事实比对发现原句的截止日期与本次输入的活动条款不一致。","verified");
        if (!firstClaimByDate.has(date)) firstClaimByDate.set(date,c.id);
        continue;
      }
      if (["question","quotation","negated","clarification","opinion"].includes(c.stance)) {
        finding("NO_MATCH","疑问、引用、否定、澄清或个人观点，排除自动计分。","excluded");
        continue;
      }
      if (c.target && c.target !== job.subject) {
        finding("NO_MATCH","本句的行为人指向"+c.target+"，排除目标主体计分。","excluded"); continue;
      }
      if (!specific) {
        const hits = categories.filter(([,pattern]) => pattern.test(c.quote));
        for (const [dimension] of hits) row(dimension,"待核-"+dimension,"pending",
          !c.target ? "TARGET_UNVERIFIED" : c.stance === "unknown" ? "QUOTE_CONTEXT_UNVERIFIED" : "FACT_PENDING",
          dimension+"线索仅作召回，须核对原句指向、事实及适用规则。","located");
        if (hits.length) continue;
      }
      if (c.field === "title" && !/活动于|截止|结束|截至|到期|延续至|持续至/.test(c.quote)) {
        finding("NO_MATCH","标题保留作上下文。","located");
        continue;
      }
      const code = !c.target ? "TARGET_UNVERIFIED" : c.stance === "unknown" ? "QUOTE_CONTEXT_UNVERIFIED" :
        generalScope ? "NO_MATCH" : "RULE_UNAVAILABLE";
      const reason = !c.target ? "原句未明确指向所填主体，待核归属。" :
        c.stance === "unknown" ? "多媒体原句已定位，发言归属待核。" :
        generalScope ? "原句未匹配可核验条款。" : "当前主体或平台未装载演示规则。";
      if (!specific && code !== "NO_MATCH") row("适用性","待核-原句","pending",code,reason,"located");
      else finding(code,reason,"located");
    }
    return {rows, notes, findings, ms:performance.now()-started};
  }

  async function reviewBranches(common, useWorkers) {
    const jobs = ["general","special"].map(branch => ({...common,branch}));
    const serial = mode => ({results:jobs.map(checkBranch),mode});
    if (!useWorkers) return serial("短文本串行");
    if (typeof Worker !== "function" || typeof URL.createObjectURL !== "function")
      return serial("当前环境未提供 Worker，已串行核验");
    let blobUrl;
    const workers = [];
    const timers = [];
    try {
      const script = '"use strict";const check='+checkBranch.toString()+';self.onmessage=e=>self.postMessage(check(e.data));';
      blobUrl = URL.createObjectURL(new Blob([script],{type:"text/javascript"}));
      const results = await Promise.all(jobs.map(job => new Promise((resolve,reject) => {
        const worker = new Worker(blobUrl);
        workers.push(worker);
        const timer = setTimeout(() => reject(Error("Worker 超时")),15000);
        timers.push(timer);
        worker.onmessage = event => {clearTimeout(timer);resolve(event.data);};
        worker.onerror = event => {event.preventDefault?.();reject(Error("Worker 执行失败"));};
        worker.onmessageerror = () => reject(Error("Worker 数据传递失败"));
        worker.postMessage(job);
      })));
      return {results,mode:"双 Worker 并行"};
    } catch {
      return serial("Worker 未完成，已串行重新核验");
    } finally {
      timers.forEach(clearTimeout); workers.forEach(worker => worker.terminate());
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    }
  }

  function isDemoProject(s) {
    if (s.subject !== example.subject || s.platform !== example.platform) return false;
    if (!s.url) return true;
    try { const url = new URL(s.url); return ["http:","https:"].includes(url.protocol) && url.hostname === "example.org"; }
    catch { return false; }
  }

  function provenanceFields(s) {
    const source = s.provenance;
    return [["当前账号",source.current_account],["原始来源",source.original_source],
      ["文中引用",source.cited_source],["媒体层级",mediaNames[source.media_tier]],["核验方式","表单自报"]];
  }

  function sourceDetail(s) {
    return sourceNames[s.source]+"。"+provenanceFields(s).map(([label,value])=>label+" "+(value||"未提供")).join(" · ")+"。";
  }

  function freezeTrace(s, claims, grading) {
    const materials = s.assets.map(({id,version,available_at,status})=>Object.freeze({id,version,available_at,status}));
    return Object.freeze({
      input_snapshot_id:s.id, evidence_cutoff_at:s.at, prediction_at:s.at,
      available_materials:Object.freeze(materials), attachment_names:s.files, source:s.provenance,
      claim_version:claims[0]?.version??null, grading_version:grading?.version??null
    });
  }

  function claimAudits(claims, branches, grading, ledger) {
    const verdicts = new Map();
    const adoptedKeys = new Set();
    const pointsByRule = new Map((grading?.rules??[]).map(rule=>[rule.id,rule.points]));
    for (const entry of ledger??[]) {
      verdicts.set(JSON.stringify([entry.主张,entry.维度,entry.规则]),entry);
    }
    const byClaim = new Map();
    for (const [branch,result] of branches) {
      for (const finding of result.findings) {
        const row = finding.candidate;
        const key = row ? JSON.stringify([row.claim_id,row.dimension,row.canonical_rule_id]) : null;
        const final = verdicts.get(key);
        let code = finding.code;
        let reason = finding.reason;
        let adopted = 0;
        if (code === "APPLIED") {
          if (final?.review === "conflict") {
            code = "FACT_PENDING";
            reason = final.理由;
          } else if (final?.review !== "verified") {
            code = "RULE_UNAVAILABLE";
            reason = "生效计分规则或版本未通过核验。";
          } else if (adoptedKeys.has(key)) {
            code = "DUPLICATE_RULE_HIT";
          } else {
            adoptedKeys.add(key);
            adopted = final.分数;
          }
        }
        const points = row ? pointsByRule.get(row.canonical_rule_id)??null : null;
        let items = byClaim.get(finding.claim_id);
        if (!items) byClaim.set(finding.claim_id,items=[]);
        items.push({
          branch, code, reason, evidence_status:finding.evidence_status,
          dimension:row?.dimension??null, rule_id:row?.canonical_rule_id??null,
          rule_version:points===null?null:row.rule_version,
          original_points:points, adjusted_points:row?.review==="verified"?points:points===null?null:0,
          adopted_points:adopted, duplicate_of:finding.duplicate_of
        });
      }
    }
    return claims.map(claim=>{
      const decisions = byClaim.get(claim.id)??[];
      const blocked = decisions.find(({code})=>!["APPLIED","DUPLICATE_RULE_HIT","NO_MATCH"].includes(code));
      const usable = decisions.some(({code})=>code==="APPLIED");
      let action = {code:"watch_only",text:"仅关注",reason:"当前主张无可采用的计分规则。"};
      if (blocked) action = {code:blocked.code==="COUNTEREVIDENCE_MISSING"?"collect_first":"review",
        text:blocked.code==="COUNTEREVIDENCE_MISSING"?"先补证据":"待核验",reason:blocked.reason};
      else if (usable) action = {code:"review",text:"人工核验原件与主体资格",reason:"已核对演示条款，需人工确认材料与提交资格。"};
      return {...claim,action,decisions,primary_reason:blocked?.code??decisions[0]?.code??"NO_MATCH"};
    });
  }

  function earlyRecord(s,missingContent=false) {
    const restricted=s.source==="restricted";
    const action=missingContent?"待补原文":restricted?"转人工或仅监测":"补证或待核";
    const reason=missingContent?"缺少待研判原文。请提供标题、正文、OCR 或 ASR 文本。":restricted?
      "入口已标记受限来源，分流至人工核验或监测留档。":"来源资格待核，补齐来源材料后可重新研判。";
    const frozen=freezeTrace(s,[],null);
    const trace={snapshot_id:s.id,prediction_at:s.at,scheduling:"入口分流",
      branches:["general","special"].map(branch=>({branch,version:branchVersion,status:"skipped",reason}))};
    const steps=[
      {id:"source",label:"来源与账号核验",status:missingContent?"已记录":restricted?"受限":"待核",detail:sourceDetail(s)+(missingContent?"":reason)},
      {id:"snapshot",label:"冻结输入材料",status:missingContent?"待补":"仅留档",detail:"已保留送审时提供的材料与版本，快照 "+s.id+"。"+(missingContent?reason:"")},
      ...[["claims","一次提取共享主张"],["general","通用线核验"],["special","专项线核验"],["merge","汇合去重与语境核验"],["grade","按证据计分定档"]]
        .map(([id,label])=>({id,label,status:"跳过",detail:reason})),
      {id:"action",label:"动作与材料快照",status:missingContent?"待补":restricted?"转人工":"待核",detail:action+"，输入冻结于 "+s.at+"。"},
      {id:"freeze",label:"预测材料版本冻结",status:"已留档",detail:frozen},
      {id:"probability",label:"下架概率校准",status:"未估计",detail:reason},
      {id:"trace",label:"分支版本与耗时留痕",status:"本地留痕",detail:trace}
    ];
    return {id:"LOCAL-"+s.id,project:isDemoProject(s)?"示例项目 01":"本地原文研判",subject:s.subject||"主体待补",
      platform:s.platform||"平台待补",title:s.assets.find(a=>a.id==="title")?.text||"来源核验记录",url:s.url,kind:"本地计算",
      summary:reason,grade:"未定档",probability:null,interval:null,sample:reason,action,general:reason,special:reason,
      merge:"无待汇合分支。",modelSeconds:null,flowMode:"入口分流",flowClaims:[],flowSteps:steps,
      flowAudit:{source:s.provenance,frozen,trace},
      groups:[group("来源与分流",[...provenanceFields(s),["来源标记",sourceNames[s.source]+"（表单自报）"],["动作",action],["观察窗",s.windowDays],["专题",s.topic],["附件名",s.files.join("、")]]),
        group("冻结材料",[["快照 ID",s.id],["输入冻结时间",s.at],...s.assets.map(a=>[assetNames[a.id]+" · "+a.version,a.text])])]};
  }

  async function run(raw={}) {
    if (!window.PredictAdapter?.evaluate) throw Error("本地计分模块尚未加载。");
    const began=now(), at=new Date().toISOString();
    const id="RAW-"+Date.now().toString(36)+"-"+(++sequence).toString(36);
    const s=snapshotInput(raw,at,id);
    if (s.source!=="ordinary") {
      const record=earlyRecord(s);
      record.localComputeMs=now()-began;
      return record;
    }
    if (!s.assets.some(a=>a.id!=="terms")) {
      const record=earlyRecord(s,true);
      record.localComputeMs=now()-began;
      return record;
    }
    const generalScope=isDemoProject(s);
    const scope=generalScope && s.topic==="activity";
    const reference=s.assets.find(a=>a.id==="terms");
    const demo=window.DemoExample;
    const grading=generalScope ? demo?.grading : null;
    const calibration=scope && s.windowDays===7 ? demo?.calibration : null;
    const freezeMs=now()-began, extractStart=now();
    const claims=extractClaims(s), extractionMs=now()-extractStart;
    const verificationStart=now();
    const {results:[general,special],mode}=await reviewBranches(
      {claims,scope,generalScope,subject:s.subject,reference,at,author:s.author},claims.length>=3 || claims.some(c=>c.anchor.end_cp-c.anchor.start_cp>=800));
    const verifyMs=now()-verificationStart;
    const title=s.assets.find(a=>a.id==="title")?.text;
    const inputContent=s.assets.filter(a=>a.id!=="terms");
    const metadata={id:"LOCAL-TASK-"+id,输入方式:"本地粘贴或表单",来源类型:sourceNames[s.source],
      转写:s.assets.some(a=>a.id==="transcript")?"手工提供 ASR 文本":"未提供",图中文字:s.assets.some(a=>a.id==="ocr")?"手工提供 OCR 文本":"未提供",
      附件名:s.files,附件说明:"文件名只作索引，计分依据取自投前参考材料正文。"};
    const payload={
      schema:"judge-demo/v1",prediction_at:at,window_days:s.windowDays,scenario:scope?"活动规则核验":null,
      project:{id:generalScope?"DEMO-P01":"LOCAL-PROJECT",name:generalScope?"示例项目 01":"本地原文研判",subject:s.subject||"主体待补",topic:s.topic},
      task:metadata,content:{title:title || inputContent[0]?.text.slice(0,64) || "待补原文",platform:s.platform||"平台待补",author:s.author,url:s.url,topic_id:scope?"DEMO-T01":null},
      snapshot:{id:s.id,evidence_cutoff_at:s.at,assets:s.assets},claims,general_candidates:general.rows,special_candidates:special.rows,grading,calibration
    };
    const evaluatedStart=now();
    const r=window.PredictAdapter.evaluate(payload);
    const evaluateMs=now()-evaluatedStart;
    const noRulesHit=!general.rows.length && !special.rows.length;
    const selected=!noRulesHit && scope && r.probability!==null;
    const reason=!s.subject?"未填写目标主体":!scope?"本地没有该主体、平台及专题的已发布参数":noRulesHit?"未匹配可计分的活动主张":s.windowDays!==7?"该观察窗没有已发布演示参数":r.sample;
    const calibrationAudit=r.groups.find(g=>g.name==="概率校准").fields;
    const matched=selected ? JSON.parse(calibrationAudit.find(([key])=>key==="匹配行")[1]) : null;
    if (!selected) {r.probability=null;r.sample=reason;r.summary="本次未估计下架概率。"+reason+"。";}
    else r.summary="当前输入与演示活动条款的日期不一致，采用虚构的 7 日分组参数计算。";
    const noVerdict=!inputContent.length || !s.subject || !generalScope || !grading || noRulesHit;
    if (noVerdict) r.grade="待核";
    if (noRulesHit) {
      r.merge="采纳 0 个计分键，当前输入未匹配可计分的活动主张。";
      const audit=r.groups.find(g=>g.name==="计分审计");
      for (const field of audit.fields) {
        if (field[0]==="合计分数") field[1]=null;
        if (field[0]==="待核") field[1]="未匹配可计分的活动主张";
      }
    }
    if (!selected) {
      const result=calibrationAudit.find(([key])=>key==="结果");
      result[1]=reason;
    }
    if (!s.subject || r.grade==="待核") r.action="补证或待核";
    else if (selected) r.action="人工核对原件与主体资格";
    r.flowMode=mode;
    r.flowClaims=claimAudits(claims,[["通用线",general],["专项线",special]],grading,r.scoreLedger);
    const frozen=freezeTrace(s,claims,grading);
    const flowTrace={
      snapshot_id:s.id, prediction_at:s.at, scheduling:mode,
      branches:[["general",general,true],["special",special,scope]].map(([branch,result,applicable])=>({
        branch,version:branchVersion,status:!applicable?"not_applicable":result.rows.some(row=>row.review==="pending")?"pending":"done",
        claim_version:frozen.claim_version,rule_versions:[...new Set(result.rows.map(row=>row.rule_version).filter(value=>value!=="待接入"))],
        judgement_ms:result.ms
      })),
      grading_version:grading?.version??null,calibration_version:selected?calibration.version:null,
      verification_ms:verifyMs,evaluation_ms:evaluateMs
    };
    r.flowAudit={source:s.provenance,frozen,trace:flowTrace};
    const pending=rows=>rows.some(row=>row.review==="pending");
    const describeBranch=(result)=>mode+"。"+(result.notes.join("\n")||"本次没有可供核验的原句。");
    const elapsed=now()-began;
    r.flowSteps=[
      {id:"source",label:"来源与账号核验",status:s.source==="ordinary"?"已记录":"待核",
        detail:sourceDetail(s)+"平台 "+(s.platform||"待补")+"。"},
      {id:"snapshot",label:"冻结输入材料",status:inputContent.length?"已冻结":"待补",
        detail:"快照 "+s.id+"，输入冻结于 "+s.at+"。包含 "+(s.assets.map(a=>assetNames[a.id]).join("、")||"0 项材料")+"。每项保留输入原文、版本和本地可用时间。",ms:freezeMs},
      {id:"claims",label:"一次提取共享主张",status:claims.length?"已提取":"待补",
        detail:"本地按句切分一次，得到 "+claims.length+" 个去重句段。标题、正文和已有转写共享同一份主张。原句位置使用 Unicode 字符偏移，区间左闭右开。",ms:extractionMs},
      {id:"general",label:"通用线核验",status:pending(general.rows)?"待核":general.rows.length?"已核验":"无命中",detail:describeBranch(general),ms:general.ms},
      {id:"special",label:"专项线核验",status:!scope?"未适用":pending(special.rows)?"待核":special.rows.length?"已核验":"无命中",detail:describeBranch(special),ms:special.ms},
      {id:"merge",label:"汇合去重与语境核验",status:r.grade==="待核"?"待核":"已汇合",detail:r.merge+" 同一主张、维度、规则只记一次。"},
      {id:"grade",label:"按证据计分定档",status:r.grade,detail:r.grade==="待核"?"仍有待确认的原句、材料或规则。已核验明细见计分审计。":"使用 "+grading.version+" 的阈值，结果为「"+r.grade+"」。"},
      {id:"action",label:"逐条主张动作",status:"已给建议",detail:"逐条查看采用依据、待核项和补证建议。材料真实性与权利人资格由人工确认。"},
      {id:"freeze",label:"预测材料版本冻结",status:"已冻结",detail:frozen},
      {id:"probability",label:"下架概率校准",status:selected?"已计算":"未估计",detail:selected?
        r.sample+"，虚构参数 "+calibration.version+"。按 (k + m × base) ÷ (n + m) 计算，即 ("+matched.k+" + "+matched.m+" × "+matched.base+") ÷ ("+matched.n+" + "+matched.m+") = "+r.probability+"%。此演示分组未发布区间。":reason+"。"},
      {id:"trace",label:"分支版本与耗时留痕",status:"本地留痕",detail:{...flowTrace,total_ms:elapsed}}
    ];
    r.groups.push(group("原句定位与发言归属",claims.map(c=>[c.id+" · "+stanceNames[c.stance],
      c.quote+"\n"+c.anchors.map(a=>assetNames[a.asset_id]+" ["+a.start_cp+", "+a.end_cp+")").join("、")+" · 发言人 "+c.speaker+" · 指向 "+(c.target||"待核")])),
      group("本次双路核验",[["调度",mode],["通用线",describeBranch(general)],["专项线",describeBranch(special)],["输入冻结时间",at],["参考材料","本地输入，来源及真实性待独立核实。"]]),
      group("版本留痕",[["D7.5 预测材料",frozen],["D9 执行记录",flowTrace]]));
    r.localComputeMs=now()-began;
    return r;
  }
  window.FlowEngine=Object.freeze({example,run});
})();
