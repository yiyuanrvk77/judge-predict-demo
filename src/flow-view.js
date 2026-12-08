(function () {
  "use strict";

  const stages = {
    source: ["D−1 / D2", "来源核验"], snapshot: ["D0", "材料快照"],
    claims: ["D1 / D1.5", "共享主张"], general: ["通用线", "主体与通用规则"],
    special: ["专项线", "项目与专项规则"], merge: ["D4.5", "语境核验与去重"],
    grade: ["D6", "计分定档"], action: ["D7", "逐条主张动作"], freeze: ["D7.5", "预测材料冻结"],
    probability: ["D8", "概率校准"], trace: ["D9", "留痕与回流"]
  };
  const statusLabels = {
    done: "完成", completed: "完成", verified: "已核验", ok: "完成",
    pending: "待核", blocked: "受阻", skipped: "跳过", excluded: "已排除",
    failed: "失败", missing: "缺失", unavailable: "不可用", partial: "部分完成"
  };
  const sources = {title: "标题", body: "正文", ocr: "OCR 文字", transcript: "ASR 转写", terms: "投前参考材料"};
  const stances = {
    assertion: "直接陈述", quotation: "转引", negated: "否定", clarification: "澄清",
    opinion: "个人观点", question: "疑问", unknown: "归属待核"
  };
  const evidenceStates = {verified:"已核验",located:"已定位",pending:"待核",missing:"缺证",excluded:"已排除"};
  let viewNumber = 0;

  function make(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function statusOf(step) {
    if (!step.status) return "";
    return Object.hasOwn(statusLabels, step.status) ? statusLabels[step.status] : String(step.status);
  }

  function describe(value) {
    if (value == null || value === "") return "该节点没有附加明细。";
    if (Array.isArray(value)) return value.map(describe).join("\n");
    if (typeof value === "object") return JSON.stringify(value, null, 2);
    return String(value);
  }

  function timing(ms) {
    if (!Number.isFinite(ms) || ms < 0) return "";
    if (ms > 0 && ms < 0.01) return "本次计时 <0.01 ms";
    return "本次计时 " + ms.toLocaleString("zh-CN", {maximumFractionDigits: 2}) + " ms";
  }

  function paged(items, row, title) {
    const list = make("div", "fv-list");
    list.setAttribute("role", "group");
    list.setAttribute("aria-label", title);
    const body = make("div", "fv-list-body");
    const count = 8;
    let start = 0;
    function populate() {
      body.replaceChildren(...items.slice(start, start + count).map(row));
    }
    populate();
    list.append(body);
    if (items.length > count) {
      const nav = make("div", "fv-list-nav");
      const prev = make("button", "", "上一页");
      const next = make("button", "", "下一页");
      const range = make("span");
      range.setAttribute("aria-live", "polite");
      function position() {
        range.textContent = (start + 1) + "–" + Math.min(start + count, items.length) + " / " + items.length;
        prev.disabled = start === 0;
        next.disabled = start + count >= items.length;
      }
      for (const [button, delta] of [[prev, -count], [next, count]]) {
        button.type = "button";
        button.setAttribute("aria-label", title + "，" + button.textContent);
        button.addEventListener("click", () => {
          start += delta;
          populate();
          position();
          body.querySelector("summary")?.focus();
        });
      }
      position();
      nav.append(prev, range, next);
      list.append(nav);
    }
    return list;
  }

  function claimDetails(claim, summaryText) {
    const box = make("details", "fv-claim");
    const summary = make("summary");
    summary.append(make("span", "fv-claim-id", claim.id), make("span", "fv-claim-text", summaryText));
    const quote = make("blockquote", "fv-quote", claim.quote || "原句待补");
    if ((claim.quote?.length || 0) > 250) quote.tabIndex = 0;
    const meta = make("dl", "fv-claim-meta");
    for (const [label, value] of [["发言人", claim.speaker], ["实际指向", claim.target],
      ["语气", stances[claim.stance] || claim.stance]]) {
      meta.append(make("dt", "", label), make("dd", "", value || "待核"));
    }
    const anchors = Array.isArray(claim.anchors) && claim.anchors.length ? claim.anchors : (claim.anchor ? [claim.anchor] : []);
    const origin = make("div", "fv-origins");
    origin.append(make("strong", "", "来源与字符区间"));
    function originLabel(a) {
      const field = a.asset_id || claim.field;
      const source = sources[field] || field || "来源待补";
      const hasSpan = Number.isInteger(a.start_cp) && Number.isInteger(a.end_cp) && a.start_cp >= 0 && a.end_cp >= a.start_cp;
      return make("div", "fv-origin", source + (hasSpan ? " [" + a.start_cp + ", " + a.end_cp + ")" : " · 区间待补"));
    }
    if (anchors.length) origin.append(paged(anchors, originLabel, "证据位置"));
    else origin.append(originLabel({}));
    box.append(summary, quote, meta, origin);
    if (claim.action) box.append(make("p","fv-detail-body",claim.action.text+" · "+claim.action.reason));
    for (const decision of claim.decisions??[]) {
      const audit = make("dl","fv-claim-meta");
      const scores = [decision.original_points,decision.adjusted_points,decision.adopted_points];
      const fields = [
        ["核验分支",decision.branch], ["原因码",decision.code],
        ["证据状态",evidenceStates[decision.evidence_status]??decision.evidence_status],
        ["规则版本",decision.rule_version??"未命中"],
        ["原始 / 调整 / 采纳分",scores.map(value=>value??"—").join(" / ")],
        ["核验依据",decision.reason]
      ];
      for (const [label,value] of fields) audit.append(make("dt","",label),make("dd","",value));
      box.append(audit);
    }
    return box;
  }

  window.renderFlow = function (container, record) {
    container.replaceChildren();
    const steps = new Map();
    for (const step of Array.isArray(record?.flowSteps) ? record.flowSteps : []) {
      if (step && Object.hasOwn(stages, step.id)) steps.set(step.id, step);
    }
    container.hidden = !steps.size;
    if (!steps.size) return;
    const claims = new Map((Array.isArray(record.flowClaims) ? record.flowClaims : [])
      .filter(claim => typeof claim?.id === "string").map(claim => [claim.id, claim]));

    const uid = "local-flow-" + (++viewNumber);
    const shell = make("section", "fv-shell");
    const heading = make("div", "fv-header");
    const title = make("h2", "", "本次研判轨迹");
    title.id = uid;
    shell.setAttribute("aria-labelledby", uid);
    heading.append(title, make("span", "fv-tip", "点选节点查看依据"));
    const grid = make("div", "fv-grid");
    const diagram = make("div", "fv-chart");
    const info = make("section", "fv-inspector");
    info.id = uid + "-details";
    info.setAttribute("aria-label", "所选节点的运行明细");
    info.setAttribute("aria-live", "polite");
    const buttons = new Map();

    function select(step) {
      for (const [key, control] of buttons) {
        control.setAttribute("aria-pressed", String(key === step.id));
      }
      const [code, fallback] = stages[step.id];
      const headline = make("h3", "fv-detail-title", step.label || fallback);
      const caption = make("div", "fv-detail-meta");
      caption.append(make("span", "fv-code", code));
      const status = statusOf(step);
      if (status) caption.append(make("span", "fv-state", status));
      const elapsed = timing(step.ms);
      info.replaceChildren(caption, headline);
      const detail = describe(step.detail);
      if ((step.id === "general" || step.id === "special") && claims.size) {
        const mode = record.flowMode ? record.flowMode + "。" : "";
        const hasMode = mode && detail.startsWith(mode);
        if (hasMode) info.append(make("p", "fv-detail-body", mode));
        const notes = (hasMode ? detail.slice(mode.length) : detail).split("\n").filter(Boolean);
        if (notes.length) info.append(paged(notes, note => {
          const match = /^([\w-]+)\s*·\s*(.+)$/u.exec(note);
          const claim = match && claims.get(match[1]);
          return claim ? claimDetails(claim, match[2]) : make("p", "fv-detail-body", note);
        }, "分支核验明细"));
      } else {
        info.append(make("p", "fv-detail-body", detail));
      }
      if (elapsed) info.append(make("div", "fv-elapsed", elapsed));
      if (step.id === "claims" && claims.size) {
        info.append(paged(Array.from(claims.values()), claim => {
          const text = Array.from(String(claim.quote || "原句待补"));
          return claimDetails(claim, text.slice(0, 42).join("") + (text.length > 42 ? "…" : ""));
        }, "共享主张原句"));
      }
      if (step.id === "action" && claims.size) {
        info.append(paged(Array.from(claims.values()),claim=>claimDetails(claim,claim.action?.text??"待核"),"逐条主张动作"));
      }
    }

    function control(id) {
      const step = steps.get(id);
      if (!step) return null;
      const [code, fallback] = stages[id];
      const node = make("button", "fv-node fv-" + id);
      node.type = "button";
      node.setAttribute("aria-controls", info.id);
      const top = make("span", "fv-node-top");
      top.append(make("span", "fv-code", code));
      const status = statusOf(step);
      if (status) top.append(make("span", "fv-state", status));
      node.append(top, make("span", "fv-label", step.label || fallback));
      node.addEventListener("click", () => {
        select(step);
        if (window.matchMedia("(max-width: 760px)").matches) {
          info.scrollIntoView({block: "nearest"});
        }
      });
      buttons.set(id, node);
      return node;
    }

    function wire(type) {
      const line = make("div", "fv-wire fv-" + type);
      line.setAttribute("aria-hidden", "true");
      return line;
    }

    function single(id) {
      const node = control(id);
      if (!node) return;
      if (diagram.childElementCount) diagram.append(wire("down"));
      diagram.append(node);
    }
    single("source"); single("snapshot"); single("claims");
    const branches = [control("general"), control("special")].filter(Boolean);
    if (branches.length === 2) {
      const pair = make("div", "fv-branches");
      pair.append(...branches);
      diagram.append(wire("fork"), pair, wire("join"));
      const merge = control("merge");
      if (merge) diagram.append(merge);
    } else {
      if (branches.length) diagram.append(wire("down"), branches[0]);
      single("merge");
    }
    single("grade");
    single("action"); single("freeze"); single("probability"); single("trace");
    const firstConcern = Array.from(steps.values()).find(step => /缺证|待核|受阻|失败|缺失|待补/.test(statusOf(step)));
    select(firstConcern || steps.get("merge") || steps.values().next().value);
    grid.append(diagram, info);
    shell.append(heading, grid);
    container.append(shell);
  };
})();
