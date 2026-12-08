(function () {
  "use strict";

  let nextId = 1;
  const missing = "未提供";

  function display(value) {
    if (value === null || value === undefined || value === "") return missing;
    if (typeof value === "object") return JSON.stringify(value, null, 2);
    return String(value);
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = display(text);
    return node;
  }

  function branch(name, hint, result, cls) {
    const card = el("div", "pd-branch " + cls);
    card.append(el("strong", "pd-branch-name", name), el("div", "pd-hint", hint), el("p", "", result ?? missing));
    return card;
  }

  const lookupLabels = {
    exact:"精确键", platform_grade:"平台 × 内容档", global_grade:"全平台 × 内容档",
    grade_baseline:"档位人工基线", none:"无可用参数", t0_distribution:"T0 分布"
  };
  const evidenceLabels = {A:"充分",B:"部分",C:"极弱",D:"无效"};
  const subjectLabels = {specified:"指定主体",auto:"自动选取",none:"零命中"};

  function renderPersistResult(panel, record) {
    const system = record.system;
    const lookup = system.lookup;
    const interval = system.interval;
    const envelope = record.serviceEnvelope??record.rawEnvelope;
    const lookupLevel = lookup?.level;
    panel.append(el("h3","pd-heading","线上研判依据"));
    const facts = el("dl","pd-facts");
    const fields = [
      ["研判编号",envelope.judgement_id], ["任务引用",envelope.task_ref],
      ["产物版本",envelope.version], ["回调载荷版本",envelope.payload_version],
      ["内容档",record.gradePlaceholder ? "未判档（D 级占位）" : record.contentGrade??"未定档"],
      ["平台",system.platform_id], ["平台分",system.platform_score??"未配置"],
      ["最终档",system.final_grade || "未定档"], ["最终档措辞",system.final_grade_v25],
      ["证据分级",system.evidence_level ? system.evidence_level+" · "+(evidenceLabels[system.evidence_level]??"") : null],
      ["评估主体",system.target_subject], ["主体状态",subjectLabels[system.subject_state]??system.subject_state],
      ["风险",system.risk?.level], ["风险评分",system.risk?.score], ["风险因素",system.risk?.factors],
      ["动作代码",system.action?.code], ["动作依据",system.action?.reason],
      ["退化层",lookupLevel ? lookupLevel+" · "+(lookupLabels[lookupLevel]??"") : (system.insufficient ? "未进入校准" : null)],
      ["是否退化",lookup?.degraded], ["退化说明",lookup?.degrade_note], ["校准键",lookup?.key],
      ["提示词版本",envelope.features?.prompt_version], ["参数引用",lookup?.param_ref],
      ["可信度修正",lookup?.adjustments], ["历史样本 k / n", Number.isFinite(system.n) && Number.isFinite(system.k) ? system.k+" / "+system.n : null],
      ["先验权重 m",system.prior_strength], ["区间有效样本数",interval?.n],
      ["区间算法",interval?.method], ["说明",system.disclaimer]
    ];
    for (const [label,value] of fields) facts.append(el("dt","",label),el("dd","",value));
    panel.append(facts);
  }

  function renderSnapshot(panel,record) {
    const {system,preprocess,dag}=record;
    panel.append(el("h3","pd-heading","T0 同步快照"));
    const facts=el("dl","pd-facts");
    const fields=[
      ["平台",preprocess.platform_name||record.platform],["平台分",record.platformScore??"未配置"],
      ["证据分级",record.evidenceLevel],["快照版本",record.snapshot.version],
      ["区间口径","平台历史各内容档的校准值全距"],["历史样本数",system.interval?.n],
      ["历史内容档分布",record.distributionGrades],["区间来源",system.lookup?.level],
      ["建议动作",system.action?.text],["DAG 状态",dag?.status],["说明",system.disclaimer]
    ];
    for (const [label,value] of fields) facts.append(el("dt","",label),el("dd","",value));
    panel.append(facts);
  }

  function renderBasis(panel, record) {
    if (record.snapshotResult) {
      renderSnapshot(panel,record);
      return;
    }
    if (record.persistResult) {
      renderPersistResult(panel,record);
      return;
    }
    if (record.serviceResult) {
      panel.append(el("h3","pd-heading",record.illustrative ? "服务回包示例" : "导入的服务结果"));
      const facts = el("dl","pd-facts");
      const cal = record.calibration;
      for (const [label, value] of [
        ["原演示档",record.demoGrade], ["服务内容档",record.contentGrade ?? "待映射"],
        ["平台配置分",record.platformScore], ["展示档",record.displayGrade ?? "待映射"],
        ["分档版本",record.gradingVersion], ["平台映射版本",record.mappingVersion],
        ["观察窗",record.windowLabel], ["场景",record.scenario], ["服务退化层",cal?.fallback_level],
        ["命中分组",cal?.fallback_basis], ["参数版本",cal?.version], ["可信度修正记录",cal?.confidence_adjustment]
      ]) {
        facts.append(el("dt","",label),el("dd","",value??missing));
      }
      panel.append(facts);
      return;
    }
    if (record.flowSteps?.length) {
      panel.append(el("h3", "pd-heading", "这次结论的依据"));
      const basis = el("dl", "pd-facts");
      for (const [label, value] of [["通用规则", record.general], ["专项条款", record.special], ["合并计分", record.merge], ["概率依据", record.sample]]) {
        basis.append(el("dt", "", label), el("dd", "", value));
      }
      panel.append(basis);
      return;
    }
    if (record.kind === "待接入") {
      panel.append(el("h3", "pd-heading", "待接入的研判材料"));
      const waiting = el("dl", "pd-facts");
      for (const [label, value] of [
        ["当前材料", record.summary], ["通用核验", record.general], ["专项核验", record.special],
        ["估计状态", record.merge || record.sample || "等待投前研判材料和已发布校准参数"]
      ]) {
        waiting.append(el("dt", "", label), el("dd", "", value ?? missing));
      }
      panel.append(waiting);
      return;
    }
    const flow = el("div", "pd-flow");
    flow.setAttribute("aria-label", "两路共享主张，分别核验后汇合");
    const start = el("div", "pd-flow-node");
    start.append(el("span", "pd-step", "输入"), el("strong", "", "同一份主张与证据"));
    const branches = el("div", "pd-branches");
    branches.append(
      branch("通用线", "主体指向 · 通用规则", record.general, "pd-general"),
      branch("专项线", "项目事件 · 专项条款", record.special, "pd-special")
    );
    const merge = el("div", "pd-merge");
    const mergeTitle = el("div", "pd-merge-title");
    mergeTitle.append(el("span", "pd-step", "D4.5"), el("strong", "", "汇合去重与语境核验"));
    merge.append(mergeTitle, el("p", "", record.merge ?? missing));
    flow.append(start, el("div", "pd-fork"), branches, el("div", "pd-join"), merge);
    const title = record.kind === "本地计算" ? "导入主张的双路核验" : "虚构案例的双路复核";
    panel.append(el("h3", "pd-heading", title), flow);
    if (record.sample) {
      const basis = el("dl", "pd-facts");
      basis.append(el("dt", "", "概率依据"), el("dd", "", record.sample));
      panel.append(basis);
    }
  }

  function renderProperties(panel, record) {
    const groups = (Array.isArray(record.groups) ? record.groups : []).map(group => ({
      name: display(group.name),
      fields: (Array.isArray(group.fields) ? group.fields : [])
        .filter(pair => Array.isArray(pair) && pair.length >= 2)
        .map(([key, value]) => [display(key), display(value)])
    }));
    const tools = el("div", "pd-prop-tools");
    const input = el("input", "pd-filter");
    input.type = "search";
    input.placeholder = "搜索字段名称或字段值";
    input.setAttribute("aria-label", input.placeholder);
    const count = el("span", "pd-hint");
    count.setAttribute("aria-live", "polite");
    tools.append(input, count);
    const list = el("div", "pd-groups");
    panel.append(tools, list);

    function draw() {
      const query = input.value.trim().toLowerCase();
      list.replaceChildren();
      let visible = 0;
      for (const group of groups) {
        const matching = group.fields.filter(pair =>
          !query || [group.name, ...pair].some(text => text.toLowerCase().includes(query))
        );
        if (!matching.length) continue;
        const section = el("details", "pd-group");
        section.open = Boolean(query) || visible === 0;
        visible += matching.length;
        const header = el("summary", "");
        header.append(el("strong", "", group.name), el("span", "pd-hint", matching.length + " 项"));
        const fields = el("dl", "pd-fields");
        for (const [key, value] of matching) {
          fields.append(el("dt", "", key), el("dd", value === missing ? "pd-hint" : "", value));
        }
        section.append(header, fields);
        list.append(section);
      }
      count.textContent = visible + " 个字段";
      if (visible === 0) list.append(el("p", "pd-empty", query ? "没有匹配的字段" : "此条记录未提供来源字段"));
    }
    input.addEventListener("input", draw);
    draw();
  }

  function renderTiming(panel, record) {
    if (record.kind === "待接入") {
      panel.append(el("h3", "pd-heading", "等待接口任务"), el("p", "pd-empty", "尚无该条内容的采集、研判或校准计时。"));
      return;
    }
    if (record.kind === "本地计算") {
      const measured = Number.isFinite(record.localComputeMs) && record.localComputeMs >= 0;
      panel.append(el("h3", "pd-heading", "本次离线计算"));
      const timings = el("dl", "pd-facts");
      timings.append(el("dt", "", "浏览器程序计算"), el("dd", "", measured ? record.localComputeMs.toFixed(2) + " 毫秒" : "未记录"));
      timings.append(el("dt", "", "模型调用"), el("dd", "", record.flowSteps?.length ? "0 次，由本地规则读取本次输入。" : "0 次，使用导入的主张与证据。"));
      if (record.flowSteps?.length) {
        for (const step of record.flowSteps) {
          if (!Number.isFinite(step.ms)) continue;
          timings.append(el("dt", "", step.label), el("dd", "", step.ms.toFixed(2) + " 毫秒"));
        }
        if (record.flowMode) timings.append(el("dt", "", "两路调度"), el("dd", "", record.flowMode));
      }
      panel.append(timings);
      return;
    }
    if (record.kind !== "历史研判") {
      const timingGroup = Array.isArray(record.groups) && record.groups.find(group => group?.name === "历史执行记录");
      panel.append(el("h3", "pd-heading", record.kind === "采集任务" ? "采集任务计时示例" : "该条记录的计时"));
      if (Array.isArray(timingGroup?.fields) && timingGroup.fields.length) {
        const timings = el("dl", "pd-facts");
        for (const [name, value] of timingGroup.fields) {
          timings.append(el("dt", "", name), el("dd", "", value ?? missing));
        }
        panel.append(timings);
      } else {
        panel.append(el("p", "pd-empty", "记录中未提供各阶段耗时。"));
      }
      return;
    }
    panel.append(el("h3", "pd-heading", "案例执行耗时"), el("p", "pd-empty", "回放只提供虚构的证据与结论。使用流程研判运行一次，可查看本机各步骤耗时。"));
  }

  window.renderDetails = function renderDetails(container, record) {
    container.replaceChildren();
    if (!record) return;
    const baseId = "pd-detail-" + nextId++;
    const root = el("section", "pd-detail");
    const tabs = el("div", "pd-tabs");
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "结果详情");
    const panels = el("div", "pd-panels");
    const views = [["研判依据", renderBasis], ["数据属性", renderProperties], ["执行耗时", renderTiming]];
    const buttons = [];
    const bodies = [];
    function setActive(index) {
      buttons.forEach((tab, i) => {
        tab.setAttribute("aria-selected", String(index === i));
        tab.tabIndex = i === index ? 0 : -1;
        bodies[i].hidden = i !== index;
      });
    }
    views.forEach(([name, render], index) => {
      const tab = el("button", "pd-tab", name);
      tab.type = "button";
      tab.id = baseId + "-tab-" + index;
      tab.setAttribute("role", "tab");
      const body = el("section", "pd-panel");
      body.id = baseId + "-view-" + index;
      body.setAttribute("role", "tabpanel");
      body.tabIndex = 0;
      body.setAttribute("aria-labelledby", tab.id);
      tab.setAttribute("aria-controls", body.id);
      tab.addEventListener("click", () => setActive(index));
      tab.addEventListener("keydown", event => {
        const n = views.length;
        const indices = { ArrowRight: (index + 1) % n, ArrowLeft: (index + n - 1) % n, Home: 0, End: n - 1 };
        if (!Object.prototype.hasOwnProperty.call(indices, event.key)) return;
        event.preventDefault();
        const target = indices[event.key];
        setActive(target);
        buttons[target].focus();
      });
      render(body, record);
      buttons.push(tab);
      bodies.push(body);
      tabs.append(tab);
      panels.append(body);
    });
    setActive(0);
    root.append(tabs, panels);
    container.append(root);
  };
})();
