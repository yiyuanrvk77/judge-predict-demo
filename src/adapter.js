/* Local, versioned import contract. All decisions use the supplied frozen inputs. */
(() => {
  "use strict";

  const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const hasText = value => typeof value === "string" && value.trim() !== "";
  const finite = value => typeof value === "number" && Number.isFinite(value);
  const format = value => isObject(value) || Array.isArray(value) ? JSON.stringify(value, null, 2) : value;
  const group = (name, data) => ({name, fields: Object.entries(data).map(([key, value]) => [key, format(value)])});

  // Require an explicit timezone so two browsers agree on the frozen evidence boundary.
  function timestamp(value) {
    if (!hasText(value) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return NaN;
    return Date.parse(value);
  }

  function inTime(value, cutoff) {
    return timestamp(value) <= cutoff;
  }

  function primaryKey(items, label) {
    const result = new Map();
    for (const item of items) {
      if (!isObject(item) || !hasText(item.id) || result.has(item.id)) throw Error(label + "含缺失或重复的 id");
      result.set(item.id, item);
    }
    return result;
  }

  function eligibleSource(asset, cutoff) {
    return asset?.status === "done" && hasText(asset.version) && hasText(asset.text) && inTime(asset.available_at, cutoff);
  }

  function checkAnchor(claim, state) {
    const anchor = claim.anchor;
    const asset = state.assets.get(anchor?.asset_id);
    if (!eligibleSource(asset, state.cutoff) || !hasText(anchor?.asset_version) || anchor.asset_version !== asset.version) return "原始材料缺失、迟到或版本不匹配";
    const {start_cp: start, end_cp: end, quote} = anchor;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || !hasText(quote)) return "原句定位不完整";
    if (!state.assetCharacters.has(asset.id)) state.assetCharacters.set(asset.id, Array.from(asset.text));
    const chars = state.assetCharacters.get(asset.id);
    if (end > chars.length || chars.slice(start, end).join("") !== quote) return "原句与快照字符位置不一致";
    return "";
  }

  function inspectBranch(name, candidates, state) {
    const lines = [];
    for (const row of candidates) {
      if (!isObject(row)) throw Error(name + "的候选项须为对象");
      const claim = state.claims.get(row.claim_id);
      const key = JSON.stringify([row.claim_id, row.dimension, row.canonical_rule_id]);
      const label = [row.claim_id, row.canonical_rule_id].map(value => hasText(value) ? value : "未提供").join(" / ");
      const note = reason => lines.push(label + " · " + reason);
      const pending = reason => {state.pending.add(reason); note("待核：" + reason);};
      if (name === "专项线") {
        if (!hasText(row.project_id)) { pending("专项缺项目标识"); continue; }
        if (row.project_id !== state.project.id) { note("项目不适用"); continue; }
        if (row.topic_id != null && row.topic_id !== state.content.topic_id) {
          if (!hasText(state.content.topic_id)) pending("内容缺专题标识");
          else note("专题不适用");
          continue;
        }
      }
      if (!claim || !hasText(row.dimension) || !hasText(row.canonical_rule_id)) { pending("候选规则或所引主张缺失"); continue; }
      if (row.claim_version !== claim.version || !inTime(row.available_at,state.prediction)) {
        pending("分支核验迟到、缺时间或引用了不同的主张版本"); continue;
      }
      if (!hasText(claim.speaker) || !hasText(claim.target) || !hasText(claim.stance)) { pending("发言归属或语境缺失"); continue; }
      const issue = checkAnchor(claim, state);
      if (issue) { pending(issue); continue; }
      if (claim.target !== state.project.subject || ["quotation","negated","clarification","opinion"].includes(claim.stance)) {
        note("排除：" + (claim.target !== state.project.subject ? "指向其他主体" : "转引、否定、澄清或观点"));
        continue;
      }
      if (claim.stance !== "assertion") { pending("主张语境未确认"); continue; }
      const rule = state.rules.get(row.canonical_rule_id);
      if (!rule || rule.dimension !== row.dimension || !hasText(rule.version) || row.rule_version !== rule.version ||
          !inTime(rule.available_at, state.prediction) || !finite(rule.points) || rule.points < 0) {
        pending("计分规则未发布、缺失或版本不匹配"); continue;
      }
      if (!hasText(row.reason) || !["verified","excluded"].includes(row.review)) { pending("缺少核验结论或理由"); continue; }
      if (row.review === "verified") {
        const ref = row.evidence;
        const asset = state.assets.get(ref?.asset_id);
        if (!eligibleSource(asset, state.cutoff) || !hasText(ref?.version) || ref.version !== asset.version ||
            !hasText(ref.quote) || !asset.text.includes(ref.quote)) {
          pending("支持材料缺失、迟到或引用不符"); continue;
        }
      }
      const previous = state.ledger.get(key);
      if (previous && previous.review !== row.review) {
        previous.review = "conflict";
        previous.分数 = null;
        previous.理由 = "两路结论冲突，暂停计分";
        pending("两路对同一主张规则的采纳结论冲突"); continue;
      }
      const points = row.review === "verified" ? rule.points : 0;
      if (!previous) state.ledger.set(key, {主张: claim.id, 维度: row.dimension, 规则: rule.id, review: row.review, 分数: points, 理由: row.reason});
      else state.duplicateCount++;
      note((previous ? "与已有规则去重" : row.review === "verified" ? "采纳" : "排除") + " · " + row.reason);
    }
    return lines.length ? lines.join("；") : "本次已返回空候选清单";
  }

  function chooseGrade(score, grading) {
    if (!Array.isArray(grading.thresholds) || !grading.thresholds.length) return null;
    const rows = grading.thresholds.slice();
    if (rows.some(row => !isObject(row) || !hasText(row.grade) || !finite(row.min) || row.min < 0)) return null;
    if (new Set(rows.map(row => row.grade)).size !== rows.length || new Set(rows.map(row => row.min)).size !== rows.length) return null;
    rows.sort((a,b) => b.min - a.min);
    if (rows[rows.length - 1].min !== 0) return null;
    return rows.find(row => score >= row.min)?.grade ?? null;
  }

  function calibrate(payload, grade, prediction) {
    const cal = payload.calibration;
    if (![7,30].includes(payload.window_days)) return {reason:"需要明确选择 7 日或 30 日观察窗"};
    if (!isObject(cal) || !hasText(cal.version) || !inTime(cal.published_at, prediction) || !Array.isArray(cal.rows)) {
      return {reason:"预测时缺少已发布的参数快照"};
    }
    const match = cal.rows.filter(row => isObject(row) && row.platform === payload.content.platform &&
      row.grade === grade && row.window_days === payload.window_days);
    const exact = hasText(payload.scenario) ? match.filter(row => row.scenario === payload.scenario) : [];
    const rows = exact.length ? exact : match.filter(row => row.scenario === null);
    if (rows.length !== 1) return {reason: rows.length ? "同一分组存在重复参数行" : "没有匹配平台、档位与观察窗的参数行"};
    const row = rows[0];
    if (!Number.isSafeInteger(row.n) || row.n <= 0 || !Number.isSafeInteger(row.k) || row.k < 0 || row.k > row.n ||
        !finite(row.base) || row.base < 0 || row.base > 1 || !finite(row.m) || row.m < 0) {
      return {reason:"无有效成熟样本或 k、n、base、m 不完整",row};
    }
    const probability = 100 * ((row.k + row.m * row.base) / (row.n + row.m));
    return {row, probability: Math.round(probability * 100) / 100,
      layer: exact.length ? "平台 × 内容档 × 场景" : "平台 × 内容档"};
  }

  function evaluate(payload) {
    if (!isObject(payload) || payload.schema !== "judge-demo/v1") throw Error("请选择 schema 为 judge-demo/v1 的单条 JSON 对象");
    const {project, task, content, snapshot, grading} = payload;
    if (![project,task,content,snapshot].every(isObject)) throw Error("导入数据需要 project、task、content 和 snapshot 对象");
    if (![project.id,project.name,project.subject,content.platform,content.title,snapshot.id].every(hasText)) {
      throw Error("需要项目 ID、名称、保护主体、内容标题、发布平台及快照 ID");
    }
    const prediction = timestamp(payload.prediction_at);
    const cutoff = timestamp(snapshot.evidence_cutoff_at);
    const state = {claims:primaryKey(Array.isArray(payload.claims) ? payload.claims : [],"主张"),
      assets:primaryKey(Array.isArray(snapshot.assets) ? snapshot.assets : [],"材料"),
      rules:primaryKey(Array.isArray(grading?.rules) ? grading.rules : [],"规则"),
      project,content,cutoff,prediction,ledger:new Map(),assetCharacters:new Map(),pending:new Set(),duplicateCount:0};
    if (!Number.isFinite(prediction) || !Number.isFinite(cutoff) || cutoff > prediction) state.pending.add("冻结或预测时间缺失、顺序错误");
    if (payload.first_submitted_at != null && !(prediction <= timestamp(payload.first_submitted_at))) state.pending.add("预测晚于首次提交或提交时间不可解析");
    if (!Array.from(state.assets.values()).some(a => eligibleSource(a,cutoff))) state.pending.add("没有可用的投前材料");
    if (!state.claims.size) state.pending.add("缺少共享主张清单");
    for (const claim of state.claims.values()) {
      if (!hasText(claim.version) || !inTime(claim.available_at,prediction)) state.pending.add("主张版本缺失或预测时尚不可用");
      const issue = checkAnchor(claim,state);
      if (issue) state.pending.add(issue);
    }
    if (!isObject(grading) || !hasText(grading.version) || !inTime(grading.published_at,prediction)) state.pending.add("计分版本尚未发布或未提供");
    const inspect = (name, candidates) => {
      if (Array.isArray(candidates)) return inspectBranch(name,candidates,state);
      state.pending.add(name + "缺少候选核验结果");
      return "未返回该路候选清单";
    };
    const general = inspect("通用线", payload.general_candidates);
    const special = inspect("专项线", payload.special_candidates);
    const score = Array.from(state.ledger.values()).filter(row => row.review === "verified").reduce((sum, row) => sum + row.分数, 0);
    let grade = null;
    if (!state.pending.size) {
      grade = chooseGrade(score,grading);
      if (!grade) state.pending.add("缺少覆盖零分起点的有效定档阈值");
    }
    const outcome = grade ? calibrate(payload,grade,prediction) : {reason:Array.from(state.pending).join("；")};
    const probability = outcome.probability ?? null;
    const row = outcome.row;
    const merge = "采纳 " + [...state.ledger.values()].filter(r => r.review === "verified").length + " 个唯一计分键，重复 " +
      state.duplicateCount + " 次。" + (state.pending.size ? "待核：" + [...state.pending].join("；") : "总分 " + score + "，内容档为" + grade + "。");
    return {
      id:"LOCAL-" + snapshot.id, project:project.name, subject:project.subject,
      platform:content.platform, title:content.title, url:hasText(content.url) ? content.url : "",
      kind:"本地计算", summary:probability === null ? "未估计。" + outcome.reason : "按导入的冻结材料、规则和已发布参数计算。",
      grade:grade ?? "待核", probability, interval:null,
      sample:probability === null ? outcome.reason : outcome.layer + "，" + payload.window_days + " 日，k/n = " + row.k + "/" + row.n,
      action:state.pending.size ? "补证或待核" : score > 0 ? "待人工核验" : "仅关注",
      general,special,merge,modelSeconds:null,
      groups:[
        group("项目与处置", project),group("分析任务",task),group("原文与来源",content),
        group("冻结材料",snapshot),group("共享主张",{claims:payload.claims}),
        group("计分审计",{规则版本:grading?.version,核验阈值:grading?.thresholds,采纳与排除:[...state.ledger.values()],待核:[...state.pending],合计分数:grade ? score : null}),
        group("概率校准",{预测时间:payload.prediction_at,观察窗:payload.window_days,参数版本:payload.calibration?.version,
          发布时间:payload.calibration?.published_at,匹配行:row,采用层级:outcome.layer,概率公式:"100 × (k + m × base) / (n + m)",
          区间:"导入契约未提供经验证区间",结果:probability === null ? outcome.reason : probability + "%"}),
      ]
    };
  }
  window.PredictAdapter = Object.freeze({evaluate});
})();
