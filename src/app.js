(function () {
  "use strict";
  const cases = window.PredictData.cases;
  const byId = id => document.getElementById(id);
  const dialog = byId("dialog");
  const dialogBody = byId("dialogBody");
  const urlInput = byId("url");
  const recentAnalyses = [];
  let current = null;
  let lastFocus = null;
  let mode = "raw";
  let runToken = 0;
  let running = false;
  const runInputs = new WeakMap();
  let retainedFileNames = [];
  const percent = new Intl.NumberFormat("zh-CN",{maximumFractionDigits:2});
  const formatPercent = value => percent.format(value)+"%";
  const rawIds = {url:"rawUrl",title:"rawTitle",body:"rawBody",subject:"rawSubject",author:"rawAuthor",source:"rawSource",
    originalSource:"rawOriginalSource",citationSource:"rawCitationSource",media:"rawMedia",platform:"rawPlatform",
    context:"rawEvidence",windowDays:"rawWindow",topic:"rawTopic",transcript:"rawAsr",ocr:"rawOcr"};
  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function button(text, callback, cls) {
    const node = el("button", text, cls);
    node.type = "button";
    node.onclick = callback;
    return node;
  }
  function note(parent, text) { parent.append(el("p", text, "dialogNote")); }
  function focusView() { window.scrollTo(0, 0); }
  function modal(title) {
    cancelPending();
    lastFocus = document.activeElement;
    byId("dialogTitle").textContent = title;
    dialogBody.replaceChildren();
    if (!dialog.open) dialog.showModal();
  }
  function closeModal() { if (dialog.open) dialog.close(); }
  byId("close").onclick = closeModal;
  dialog.addEventListener("close", () => { if(lastFocus?.isConnected && !lastFocus.closest("[hidden]")) lastFocus.focus(); });
  function row(record, onSelect) {
    const item = button("", onSelect, "recentRow");
    item.append(el("i","◷"),el("small",record.platform),el("span",record.title),el("small",record.kind));
    return item;
  }
  function refreshRecent() {
    const recent = byId("recent");
    byId("recentHeading").textContent = recentAnalyses.length ? "最近分析" : "虚构案例";
    recent.replaceChildren();
    const list = recentAnalyses.length ? recentAnalyses : cases;
    for (const record of list.slice(0, 4)) recent.append(row(record, () => show(record)));
  }
  function home() {
    cancelPending();
    closeModal();
    byId("result").hidden = true;
    byId("landing").hidden = false;
    refreshRecent(); focusView();
  }
  function show(record) {
    cancelPending();
    closeModal(); current = record;
    const old = recentAnalyses.indexOf(record);
    if (old !== -1) recentAnalyses.splice(old,1);
    recentAnalyses.unshift(record);
    if (recentAnalyses.length > 15) recentAnalyses.pop();
    byId("landing").hidden = true; byId("result").hidden = false;
    byId("resultKind").textContent = record.kind === "历史研判" ? "虚构案例回放" : record.kind;
    byId("resultTitle").textContent = record.title;
    byId("resultMeta").textContent = [record.project,record.platform,record.id].filter(Boolean).join("  /  ");
    const onlineResult = record.persistResult || record.snapshotResult;
    let probabilityTitle = "下架概率";
    if (onlineResult) {
      probabilityTitle = record.snapshotResult ? (record.illustrative ? "T0 同步快照示例" : "T0 同步快照")+" · 下架概率" :
        record.illustrative ? "回包示例 · 下架概率" : "线上回包 · 下架概率";
    } else if (record.serviceResult) {
      const source = record.illustrative ? "示例回包" : "服务回包";
      probabilityTitle = source + " · 下架概率（" + record.windowLabel + "）";
    }
    if (record.kind === "历史研判") probabilityTitle = "示例下架概率";
    if (record.flowSteps?.length && Number.isFinite(record.probability)) {
      const days = runInputs.get(record)?.windowDays;
      probabilityTitle = (days ? days + " 日" : "") + "下架概率（演示参数）";
    }
    byId("probLabel").textContent = probabilityTitle;
    byId("prob").textContent = Number.isFinite(record.probability) ? formatPercent(record.probability) :
      record.insufficient ? "证据不足" : onlineResult ? "未出点值" : "未估计";
    const historicalRange = record.system?.interval?.method === "t0_distribution";
    const rangeLabel = historicalRange ? "T0 历史档位全距 " : record.t0 && record.wide ? "T0 宽区间 " : record.serviceResult ? "Wilson 区间 " :
      record.kind === "历史研判" ? "演示区间 " : "估计区间 ";
    const sampleSize = historicalRange && Number.isFinite(record.system.interval.n) ? " · n="+record.system.interval.n : "";
    byId("range").textContent = record.interval ? rangeLabel+record.interval.map(formatPercent).join("–")+sampleSize :
      record.insufficient ? "区间未出" : "区间未提供";
    byId("gradeLabel").textContent=record.serviceResult ? "服务内容档" : "演示档位";
    byId("grade").textContent = record.gradePlaceholder ? "未判档（D 级）" : record.grade || "未定档";
    byId("mappedFields").hidden=!record.serviceResult;
    byId("mappedLabel").textContent = record.snapshotResult ? "平台分" : record.persistResult ? "平台分与最终档" : "平台分与展示档";
    byId("mappedGrade").textContent=record.serviceResult ? (record.platformScore??"未配置平台分")+" · "+
      (record.displayGrade??(onlineResult ? "未定档" : "待映射")) : "";
    if (record.snapshotResult) byId("mappedGrade").textContent = record.platformScore??"未配置平台分";
    byId("actionLabel").textContent = record.kind === "历史研判" ? "示例复核建议" : "建议动作";
    byId("action").textContent = record.action;
    byId("summary").textContent = record.summary;
    byId("copy").textContent = onlineResult ? "复制原始回包" : "复制 JSON";
    byId("copyMsg").textContent = "";
    window.renderFlow(byId("flowTrace"),record);
    byId("editFlow").hidden = record.serviceResult || (!runInputs.has(record) && !record.url);
    byId("editFlow").textContent = runInputs.has(record) ? "修改原文并重跑" : "补充原文，按流程研判";
    window.renderDetails(byId("detail"),record);
    focusView();
  }
  function normalized(value) {
    try {
      const parsed = new URL(value);
      if (!["http:","https:"].includes(parsed.protocol) || parsed.username || parsed.password) return null;
      parsed.hash = "";
      for (const name of [...parsed.searchParams.keys()]) {
        if (/^utm_/i.test(name)) parsed.searchParams.delete(name);
      }
      parsed.searchParams.sort();
      return parsed.host.toLowerCase() + parsed.pathname.replace(/\/$/,"") + parsed.search;
    } catch { return null; }
  }
  function lookup(value) {
    const key = normalized(value);
    return key && cases.find(record => normalized(record.url) === key);
  }
  function resolve(value) {
    if (!normalized(value)) throw new Error("请输入完整的 http 或 https 内容链接。");
    const matched = lookup(value);
    if (matched) return matched;
    return { id:"",project:"项目待匹配",subject:"待核",platform:new URL(value).hostname,title:"待采集的内容",url:value,kind:"待接入",summary:"链接未匹配到本地快照。可补充原文，继续按流程研判。",grade:"未定档",probability:null,interval:null,sample:"缺少投前快照",action:"待补材料",general:"等待投前原文与可定位主张。",special:"等待项目规则及适用证据。",merge:"当前材料待核。",modelSeconds:null,groups:[{name:"本次输入",fields:[["链接",value]]}]};
  }
  function setSample(index) {
    switchMode("link");
    urlInput.value=cases[index].url; byId("analyze").disabled=false;urlInput.focus();
  }
  function library(mode) {
    modal({projects:"项目看板",tasks:"分析任务",cases:"虚构案例"}[mode]);
    const search=el("input");search.className="searchInput";search.type="search";search.placeholder="搜索项目、平台、案例或编号";search.setAttribute("aria-label",search.placeholder);
    const list=el("div");
    dialogBody.append(search,list);
    const filtered=mode==="tasks" ? cases.filter(x=>x.kind==="采集任务" || x.kind==="采集失败") : mode==="projects" ? cases.filter(x=>x.project && x.project!=="项目待核") : cases;
    function render(){
      list.replaceChildren();
      for(const record of filtered.filter(x=>[x.id,x.project,x.title,x.platform,x.kind].join(" ").toLowerCase().includes(search.value.trim().toLowerCase()))) list.append(row(record,()=>show(record)));
      if(!list.children.length)note(list,"没有匹配的案例。");
    }
    search.oninput=render;render();
  }
  function evaluate(payload) {
    const start=performance.now();const record=window.PredictAdapter.evaluate(payload);
    record.localComputeMs=performance.now()-start;
    return record;
  }
  function jsonEditor(label) {
    const editor = el("textarea",undefined,"jsonText");
    editor.setAttribute("aria-label",label);
    editor.spellcheck = false;
    return editor;
  }
  function readJson(editor) {
    if (editor.value.length > 3000000) throw new Error("请选择 3 MB 以内的 JSON。");
    try { return JSON.parse(editor.value); }
    catch { throw new Error("JSON 格式有误，请检查后再试。"); }
  }
  function jsonText(value) { return JSON.stringify(value,null,2); }
  function setStatus(status, text, error = false) {
    status.textContent = text;
    status.className = error ? "error" : "msg";
  }
  function jsonFilePicker(label, onRead, status) {
    const file = el("input");
    file.type = "file";
    file.accept = ".json,application/json";
    file.hidden = true;
    file.onchange = async () => {
      try {
        const selected = file.files[0];
        if (!selected) return;
        if (selected.size > 3000000) throw new Error("请选择 3 MB 以内的 JSON 文件。");
        onRead(await selected.text());
        setStatus(status,"已读取 "+selected.name);
      } catch (error) { setStatus(status,error.message,true); }
      finally { file.value = ""; }
    };
    return [button(label,()=>file.click(),"secondary"),file];
  }
  function snapshot(loadSample) {
    modal("导入回包或快照");
    note(dialogBody,"选择任务详情、独立回调、T0 同步快照或离线样例。可导入完整原件。");
    const editor = jsonEditor("回包或快照 JSON");
    const status = el("div",undefined,"msg");
    status.setAttribute("role","status");
    const actions = el("div",undefined,"dialogActions");
    const choices = el("div",undefined,"dialogActions");
    function load(value, message) {
      editor.value = jsonText(value);
      choices.replaceChildren();
      setStatus(status,message);
    }
    function run() {
      choices.replaceChildren();
      try {
        const payload = readJson(editor);
        const isEnvelope = window.PredictAdapter.isServiceEnvelope;
        const entries = payload && typeof payload === "object" && !isEnvelope(payload) ? Object.entries(payload) : [];
        const examples = entries.filter(([,entry])=>isEnvelope(entry));
        if (examples?.length) {
          setStatus(status,"检测到 "+examples.length+" 条回包，请选择一条。");
          for (const [key, entry] of examples) {
            choices.append(button(key,()=>{
              try { show(evaluate(entry)); }
              catch (error) { setStatus(status,error.message,true); }
            },"secondary"));
          }
          return;
        }
        show(evaluate(payload));
      } catch (error) { setStatus(status,error.message,true); }
    }
    editor.oninput = () => choices.replaceChildren();
    const fill = () => load(window.DemoExample,"已载入离线回放快照。");
    actions.append(button("查看结果",run,"primary"),
      button("正常回包",()=>load(window.ServiceExample.normal,"已载入正常回包示例。"),"secondary"),
      button("证据不足回包",()=>load(window.ServiceExample.insufficient,"已载入无点值及区间的回包示例。"),"secondary"),
      button("T0 同步快照",()=>load(window.ServiceExample.t0,"已载入 T0 历史档位全距示例。"),"secondary"),
      button("离线快照",fill,"secondary"),
      ...jsonFilePicker("选择 JSON 文件",value=>{editor.value=value;choices.replaceChildren();},status));
    dialogBody.append(editor,actions,status,choices);
    if (loadSample) fill();
  }
  function requestPreview() {
    modal("研判请求预览");
    note(dialogBody,"可预览同步快照或异步终判请求。可导入已有 JSON，或选择示例。");
    const editor = jsonEditor("研判请求输入 JSON");
    const output = jsonEditor("校验后的请求 JSON");
    output.readOnly = true;
    output.hidden = true;
    const status = el("div",undefined,"msg");
    status.setAttribute("role","status");
    const actions = el("div",undefined,"dialogActions");
    const endpoint = el("select",undefined,"searchInput");
    endpoint.setAttribute("aria-label","请求入口");
    for (const [value,label] of [["auto","自动识别入口"],["snapshot","同步快照 · judge-snapshot"],["flows","异步终判 · flows"]]) {
      const option = el("option",label);
      option.value = value;
      endpoint.append(option);
    }
    const copy = button("复制请求",async()=>{
      try {
        await navigator.clipboard.writeText(output.value);
        setStatus(status,"已复制请求 JSON。");
      } catch {
        output.select();
        setStatus(status,"已选中请求 JSON，可用 Ctrl+C 复制。");
      }
    },"secondary");
    copy.hidden = true;
    const clear = () => { output.hidden = copy.hidden = true; output.value = ""; setStatus(status,""); };
    editor.oninput = clear;
    endpoint.onchange = clear;
    function loadExample(type) {
      clear();
      endpoint.value = type;
      editor.value = jsonText(window.RequestExample[type]);
    }
    actions.append(button("生成请求",()=>{
      clear();
      try {
        const {request,notes,endpoint:chosen} = window.OnlineRequest.preview(readJson(editor),endpoint.value);
        output.value = jsonText(request);
        output.hidden = copy.hidden = false;
        setStatus(status,["已生成"+(chosen==="snapshot"?"同步快照":"异步终判")+"请求。",...notes].join(" "));
      } catch (error) { setStatus(status,error.message,true); }
    },"primary"),button("快照请求示例",()=>loadExample("snapshot"),"secondary"),
    button("终判请求示例",()=>loadExample("flows"),"secondary"),
    ...jsonFilePicker("选择请求 JSON",value=>{clear();endpoint.value="auto";editor.value=value;},status),copy);
    dialogBody.append(endpoint,editor,actions,status,output);
  }
  function calibrationPreview() {
    modal("下架概率校准复算");
    note(dialogBody,"选择冻结参数文件可复算当次结论。导入回包可核对 Wilson 区间，T0 同步快照保留历史档位全距。");
    const editor = jsonEditor("校准参数或回包 JSON");
    const results = jsonEditor("校准核对结果 JSON");
    results.readOnly = true;
    results.hidden = true;
    const status = el("div",undefined,"msg");
    status.setAttribute("role","status");
    const actions = el("div",undefined,"dialogActions");
    function clear() {
      results.value = "";
      results.hidden = true;
      setStatus(status,"");
    }
    function calculate(method) {
      clear();
      try {
        const input = readJson(editor);
        const record = method === "auditResult" && window.PredictAdapter.isServiceEnvelope(input)
          ? window.PredictAdapter.evaluate(input) : null;
        const data = record && !record.snapshotResult ? record.system : input;
        const result = window.JudgeOnlineCalibration[method](data);
        results.value = jsonText(result);
        results.hidden = false;
        if (method === "auditResult") {
          const messages = {matched:"点值与 Wilson 区间同源。", mismatch:"回包与复算口径有差异。",
            insufficient:"证据不足，点值与区间均为 null。", t0:"T0 回包保留平台历史档位全距。",
            no_point:"回包未出点值或区间。", unverifiable:"缺少区间复算所需的字段。"};
          setStatus(status,messages[result.status],result.status === "mismatch");
        } else {
          const frozen = result.parameter_source === "row_as_hit" ? "本次复算使用冻结参数行。" : "";
          setStatus(status,result.predicted_rate === null ? result.lookup.degrade_note :
            frozen+"已复算点值与 Wilson 区间，命中层级 "+result.lookup.level+"。");
        }
      } catch (error) { setStatus(status,error.message,true); }
    }
    function load(value) { clear(); editor.value = jsonText(value); }
    editor.oninput = clear;
    actions.append(button("按参数复算",()=>calculate("calibrate"),"primary"),
      button("核对回包区间",()=>calculate("auditResult"),"secondary"),
      button("参数行示例",()=>load({
        key:{platform_id:"P01",content_grade:"中",violation_type:"活动信息",prompt_version:"example-v1"},
        rows:[{platform_id:"P01",content_grade:"中",violation_type:"",prompt_version:"",
          base_rate:0.32,prior_strength:30,n:90,k:40,calibrated_rate:null,source:"演示参数"}]
      }),"secondary"),
      button("正常回包示例",()=>load(window.ServiceExample.normal),"secondary"),
      ...jsonFilePicker("选择参数或回包 JSON",value=>{clear();editor.value=value;},status));
    dialogBody.append(editor,actions,status,results);
  }
  function batch(){
    modal("批量分析");note(dialogBody,"每行一条内容链接，最多 100 条。匹配到的历史快照可逐条查看。");
    const area=el("textarea");area.className="batchText";area.setAttribute("aria-label","批量内容链接");
    const actions=el("div",undefined,"dialogActions"), list=el("div");list.setAttribute("aria-live","polite");
    actions.append(button("分析列表",()=>{
      list.replaceChildren();const rows=area.value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
      if(!rows.length || rows.length>100){note(list,"请输入 1 至 100 条链接。");return;}
      for(const [i,url] of rows.entries()){try{const record=resolve(url);list.append(button((i+1)+". "+record.title+" · "+(record.probability==null?"未估计":record.probability+"%")+" · "+record.kind,()=>show(record),"batchItem"));}catch(e){note(list,"第 "+(i+1)+" 行："+e.message);}}
    },"primary"),button("填入示例",()=>{area.value=[cases[0],cases.find(x=>x.kind==="采集失败")].filter(Boolean).map(x=>x.url).join("\n");list.replaceChildren();},"secondary"));dialogBody.append(area,actions,list);
  }
  const handlers={home,cases:()=>library("cases"),projects:()=>library("projects"),tasks:()=>library("tasks"),
    import:()=>snapshot(false),calcSample:()=>snapshot(true),request:requestPreview,calibration:calibrationPreview,batch};
  document.querySelectorAll("[data-action]").forEach(node=>node.onclick=handlers[node.dataset.action]);
  function cancelPending(){
    ++runToken;running=false;
    updateButtons();
  }
  function updateButtons(){
    const hasText = ["rawBody","rawTitle","rawAsr","rawOcr"].some(id=>byId(id).value.trim());
    byId("analyze").disabled = mode !== "link" || !urlInput.value.trim();
    byId("runFlow").disabled = mode !== "raw" || !hasText || running;
    byId("runFlow").textContent = running ? "核验中…" : "开始研判";
  }
  function switchMode(next){
    mode=next;cancelPending();
    byId("rawForm").hidden=mode!=="raw";byId("linkForm").hidden=mode!=="link";
    byId("rawMode").setAttribute("aria-pressed",String(mode==="raw"));
    byId("linkMode").setAttribute("aria-pressed",String(mode==="link"));
    byId("lead").textContent=mode==="raw"?"一次提取主张，分别核验通用与专项规则":"粘贴内容链接，查看本地已有研判记录";
    byId("formMsg").hidden=true;
  }
  function loadRaw(input){
    const values={source:"unknown",media:"unknown",topic:"general",windowDays:7,...input};
    for(const [name,id] of Object.entries(rawIds)) byId(id).value=values[name]??"";
    retainedFileNames=(input.referenceFiles || []).slice();
    byId("refs").value="";
    byId("retainedRefs").textContent=retainedFileNames.length ? "已记录文件名："+retainedFileNames.join("、") : "";
    switchMode("raw");
    byId("rawBody").focus();
  }
  function collectRaw(){
    const input={};
    for(const [name,id] of Object.entries(rawIds)) input[name]=byId(id).value;
    input.url=input.url.trim();
    if(input.url && !normalized(input.url))throw Error("原文链接格式有误，可改成完整的 http 或 https 链接，也可留空。");
    input.windowDays=Number(input.windowDays);
    input.referenceFiles=[...retainedFileNames,...Array.from(byId("refs").files,file=>file.name)];
    return input;
  }
  byId("rawMode").onclick=()=>switchMode("raw");
  byId("linkMode").onclick=()=>switchMode("link");
  byId("linkToFlow").onclick=()=>{
    if(urlInput.value.trim())byId("rawUrl").value=urlInput.value.trim();
    switchMode("raw");byId("rawBody").focus();
  };
  urlInput.onkeydown=e=>{
    if(e.key==="Enter" && !e.isComposing && mode==="link"){
      e.preventDefault();if(!byId("analyze").disabled)byId("form").requestSubmit(byId("analyze"));
    }
  };
  byId("fillFlow").onclick=()=>loadRaw(window.FlowEngine.example);
  byId("editFlow").onclick=()=>{
    if(!current)return;
    const input=runInputs.get(current) || {url:current.url,subject:current.subject==="待核"?"":current.subject,platform:current.platform};
    home();loadRaw(input);
  };
  byId("form").oninput=()=>{byId("formMsg").hidden=true;if(running)cancelPending();else updateButtons()};
  byId("form").onsubmit=async e=>{
    e.preventDefault();
    if(running)return;
    const token=++runToken;
    try{
      if(mode==="link"){show(resolve(urlInput.value.trim()));return;}
      const input=collectRaw();
      running=true;updateButtons();
      const record=await window.FlowEngine.run(input);
      if(token!==runToken)return;
      runInputs.set(record,input);show(record);
    }catch(err){
      if(token===runToken){byId("formMsg").hidden=false;byId("formMsg").textContent=err.message;}
    }finally{if(token===runToken){running=false;updateButtons()}}
  };
  switchMode("raw");
  for(const [buttonId,index,label] of [["sampleA",0,"活动期限案例"],["sampleB",cases.findIndex(x=>x.kind==="采集任务"),"视频采集任务"]]){
    const sample=byId(buttonId);sample.textContent=label;sample.onclick=()=>setSample(index);
  }
  byId("copy").onclick=async()=>{if(!current)return;const output=jsonText(current.rawEnvelope??current);try{await navigator.clipboard.writeText(output);byId("copyMsg").textContent="已复制当前结果 JSON。"}catch{modal("结果 JSON");const pre=jsonEditor("结果 JSON");pre.readOnly=true;pre.value=output;dialogBody.append(pre);pre.select();note(dialogBody,"按 Ctrl+C 复制所选内容。")}};
  refreshRecent();
})();
