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
  const rawIds = {url:"rawUrl",title:"rawTitle",body:"rawBody",subject:"rawSubject",author:"rawAuthor",source:"rawSource",platform:"rawPlatform",context:"rawEvidence",windowDays:"rawWindow",topic:"rawTopic",transcript:"rawAsr",ocr:"rawOcr"};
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
    let probabilityTitle = "下架概率";
    if (record.serviceResult) {
      const source = record.illustrative ? "示例回包" : "服务回包";
      probabilityTitle = source + " · 下架概率（" + record.windowLabel + "）";
    }
    if (record.kind === "历史研判") probabilityTitle = "示例下架概率";
    if (record.flowSteps?.length && Number.isFinite(record.probability)) {
      const days = runInputs.get(record)?.windowDays;
      probabilityTitle = (days ? days + " 日" : "") + "下架概率（演示参数）";
    }
    byId("probLabel").textContent = probabilityTitle;
    byId("prob").textContent = Number.isFinite(record.probability) ? record.probability+"%" : "未估计";
    const rangeLabel=record.serviceResult ? "Wilson 区间 " : record.kind === "历史研判" ? "演示区间 " : "估计区间 ";
    byId("range").textContent = record.interval ? rangeLabel+record.interval.join("% – ")+"%" : "区间未提供";
    byId("gradeLabel").textContent=record.serviceResult ? "服务内容档（四档）" : "演示档位";
    byId("grade").textContent = record.grade || "未定档";
    byId("mappedFields").hidden=!record.serviceResult;
    byId("mappedGrade").textContent=record.serviceResult ? (record.platformScore??"分值待补")+" → "+(record.displayGrade??"待映射") : "";
    byId("actionLabel").textContent = record.kind === "历史研判" ? "示例复核建议" : "建议动作";
    byId("action").textContent = record.action;
    byId("summary").textContent = record.summary;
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
  function snapshot(loadSample) {
    modal("导入快照或服务结果");
    note(dialogBody,"选择一种示例，或读取 JSON 文件。演示快照在本地试算；服务结果按回包展示四档、平台映射和校准明细。");
    const editor=el("textarea");editor.className="jsonText";editor.setAttribute("aria-label","研判快照 JSON");editor.spellcheck=false;
    const fill=()=>{editor.value=JSON.stringify(window.DemoExample,null,2);status.textContent="已载入虚构样例，可编辑后试算。";};
    const fillService=()=>{editor.value=JSON.stringify(window.ServiceExample,null,2);status.textContent="已载入虚构的接口回包示例，字段名仅用于演示适配。";};
    const status=el("div","","msg");status.setAttribute("role","status");
    const actions=el("div",undefined,"dialogActions");
    const file=el("input");file.type="file";file.accept=".json,application/json";file.hidden=true;
    const run=button("查看结果",()=>{try {if(editor.value.length>3000000)throw new Error("快照超过 3 MB。");let payload;try{payload=JSON.parse(editor.value)}catch{throw new Error("JSON 格式有误，请检查后再试。")}show(evaluate(payload));}catch(e){status.textContent=e.message;status.className="error";}},"primary");
    file.onchange=async()=>{try{const f=file.files[0];if(!f)return;if(f.size>3000000)throw new Error("请选择 3 MB 以内的 JSON 文件。");editor.value=await f.text();status.textContent="已读取 "+f.name;}catch(e){status.textContent=e.message}};
    actions.append(run,button("演示五档示例",fill,"secondary"),button("服务四档示例",fillService,"secondary"),button("选择 JSON 文件",()=>file.click(),"secondary"),file);
    dialogBody.append(editor,actions,status);if(loadSample)fill();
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
  const handlers={home,cases:()=>library("cases"),projects:()=>library("projects"),tasks:()=>library("tasks"),import:()=>snapshot(false),calcSample:()=>snapshot(true),batch};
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
    const values={source:"unknown",topic:"general",windowDays:7,...input};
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
  byId("copy").onclick=async()=>{if(!current)return;const output=JSON.stringify(current,null,2);try{await navigator.clipboard.writeText(output);byId("copyMsg").textContent="已复制当前结果 JSON。"}catch{modal("结果 JSON");const pre=el("textarea");pre.className="jsonText";pre.readOnly=true;pre.value=output;dialogBody.append(pre);pre.select();note(dialogBody,"按 Ctrl+C 复制所选内容。")}};
  refreshRecent();
})();
