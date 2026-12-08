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
      const pending = (code,reason) => {
        state.blockers.push({claim_id:row.claim_id??null,branch:name,code,reason});
        state.pending.add(reason);
        note("待核：" + reason);
      };
      if (name === "专项线") {
        if (!hasText(row.project_id)) { pending("RULE_UNAVAILABLE","专项缺项目标识"); continue; }
        if (row.project_id !== state.project.id) { note("项目不适用"); continue; }
        if (row.topic_id != null && row.topic_id !== state.content.topic_id) {
          if (!hasText(state.content.topic_id)) pending("RULE_UNAVAILABLE","内容缺专题标识");
          else note("专题不适用");
          continue;
        }
      }
      if (!claim || !hasText(row.dimension) || !hasText(row.canonical_rule_id)) { pending("RULE_UNAVAILABLE","候选规则或所引主张缺失"); continue; }
      if (row.claim_version !== claim.version || !inTime(row.available_at,state.prediction)) {
        pending("ANCHOR_UNVERIFIED","分支核验迟到、缺时间或引用了不同的主张版本"); continue;
      }
      const issue = checkAnchor(claim, state);
      if (issue) { pending("ANCHOR_UNVERIFIED",issue); continue; }
      if (!hasText(claim.target)) { pending("TARGET_UNVERIFIED","原句的实际指向待核"); continue; }
      if (!hasText(claim.speaker) || !hasText(claim.stance)) { pending("QUOTE_CONTEXT_UNVERIFIED","发言归属或语境缺失"); continue; }
      if (claim.target !== state.project.subject || ["quotation","negated","clarification","opinion","question"].includes(claim.stance)) {
        note("排除：" + (claim.target !== state.project.subject ? "指向其他主体" : "转引、否定、澄清或观点"));
        continue;
      }
      if (claim.stance !== "assertion") { pending("QUOTE_CONTEXT_UNVERIFIED","主张语境未确认"); continue; }
      const rule = state.rules.get(row.canonical_rule_id);
      if (!rule || rule.dimension !== row.dimension || !hasText(rule.version) || row.rule_version !== rule.version ||
          !inTime(rule.available_at, state.prediction) || !finite(rule.points) || rule.points < 0) {
        pending("RULE_UNAVAILABLE","计分规则未发布、缺失或版本不匹配"); continue;
      }
      if (!hasText(row.reason) || !["verified","excluded"].includes(row.review)) { pending("FACT_PENDING","缺少核验结论或理由"); continue; }
      if (row.review === "verified") {
        const ref = row.evidence;
        const asset = state.assets.get(ref?.asset_id);
        if (!eligibleSource(asset, state.cutoff) || !hasText(ref?.version) || ref.version !== asset.version ||
            !hasText(ref.quote) || !asset.text.includes(ref.quote)) {
          pending("COUNTEREVIDENCE_MISSING","支持材料缺失、迟到或引用不符"); continue;
        }
      }
      const previous = state.ledger.get(key);
      if (previous && previous.review !== row.review) {
        previous.review = "conflict";
        previous.分数 = null;
        previous.理由 = "两路结论冲突，暂停计分";
        pending("FACT_PENDING","两路对同一主张规则的采纳结论冲突"); continue;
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

  const legacyGrades = ["无","低","中","高","极高"];

  function validateMapping(table, scale, label) {
    if (!isObject(table) || !hasText(table.version) || table.content_grade_version !== scale.version ||
        !Array.isArray(table.rows)) throw Error(label + "缺版本、四档版本不匹配或缺少映射行");
    for (const row of table.rows) {
      if (!isObject(row) || !scale.ids.includes(row.content_grade)) throw Error(label + "含四档字典以外的标识");
    }
  }

  function serviceGrades(p, notes) {
    const scale = p.content_grade_scale;
    if (!isObject(scale) || !hasText(scale.version) || !Array.isArray(scale.ids) || scale.ids.length !== 4 ||
        !scale.ids.every(hasText) || new Set(scale.ids).size !== 4) throw Error("需要有版本的四档字典，包含四个不同的档位标识");
    const legacy = p.legacy_grade ?? null;
    let content = p.content_grade ?? null;
    if (legacy !== null && !legacyGrades.includes(legacy)) throw Error("演示五档值无效");
    if (content !== null && !scale.ids.includes(content)) throw Error("服务内容档不在对应版本的四档字典内");
    if (p.legacy_mapping != null) {
      validateMapping(p.legacy_mapping, scale, "五档对照表");
      const rows = p.legacy_mapping.rows;
      const lookup = new Map(rows.map(row => [row.legacy_grade, row.content_grade]));
      if (rows.length !== 5 || !legacyGrades.every(id => lookup.has(id))) throw Error("五档对照表必须完整、唯一地覆盖五个演示档位");
      if (legacy !== null) {
        const mapped = lookup.get(legacy);
        if (content !== null && content !== mapped) throw Error("五档映射与服务返回的四档冲突");
        content = mapped;
      }
    }
    if (content === null) notes.push(legacy === null ? "服务未提供内容档" : "演示五档待提供版本化对照表");
    const score = p.platform_score ?? null;
    if (score !== null && !finite(score)) throw Error("平台分须为有限数值");
    let display = null;
    const table = p.platform_mapping;
    if (table != null) {
      validateMapping(table, scale, "平台分映射表");
      const lookup = new Map();
      for (const row of table.rows) {
        if (!hasText(row.platform) || !finite(row.platform_score) || !hasText(row.display_grade)) throw Error("平台分映射行缺少平台、分值或展示档");
        const key = JSON.stringify([row.platform, row.content_grade, row.platform_score]);
        if (lookup.has(key)) throw Error("平台分映射表存在重复键");
        lookup.set(key, row.display_grade);
      }
      display = lookup.get(JSON.stringify([p.platform, content, score])) ?? null;
    }
    if (p.display_grade != null && (!hasText(p.display_grade) || (display !== null && display !== p.display_grade))) {
      throw Error("上游展示档格式无效或与平台分映射冲突");
    }
    if (display === null) notes.push(score === null ? "平台分未提供，展示档待映射" : "展示档待匹配平台、四档与分值的映射行");
    return {demoGrade:legacy, contentGrade:content, platformScore:score, displayGrade:display,
      gradingVersion:scale.version, legacyMappingVersion:p.legacy_mapping?.version ?? null, mappingVersion:table?.version ?? null};
  }

  // This proposed import format carries a service's already-calibrated point and interval.
  function adaptServiceResult(p) {
    if (!isObject(p) || p.schema !== "judge-service-result/v1") throw Error("需要 judge-service-result/v1 服务结果对象");
    if (![p.id,p.title,p.subject,p.platform].every(hasText)) throw Error("服务结果缺少记录 ID、标题、主体或平台");
    if (p.illustrative != null && typeof p.illustrative !== "boolean") throw Error("示例标记须为布尔值");
    const notes = [];
    const grades = serviceGrades(p, notes);
    const cal = p.calibration;
    if (cal != null && !isObject(cal)) throw Error("服务校准结果须为对象");
    const probability = cal?.probability_pct ?? null;
    const interval = cal?.wilson_interval_pct ?? null;
    const percent = value => finite(value) && value >= 0 && value <= 100;
    if (probability !== null && !percent(probability)) throw Error("服务概率必须为 0 至 100 的百分数");
    if (interval !== null && (!Array.isArray(interval) || interval.length !== 2 ||
        !interval.every(percent) || interval[0] > interval[1])) throw Error("Wilson 区间应为从低到高的两个百分数");
    const days = cal?.window_days ?? null;
    if (days !== null && ![7,30].includes(days)) throw Error("观察窗须为 7、30 或未分窗的 null");
    if (cal?.scenario != null && !hasText(cal.scenario)) throw Error("场景须为标识文本或 null");
    if (cal?.version != null && !hasText(cal.version)) throw Error("校准参数版本须为文本");
    if (cal?.fallback_level != null && !hasText(cal.fallback_level) && !Number.isSafeInteger(cal.fallback_level)) throw Error("退化层须为服务提供的整数或标识");
    if (probability === null) notes.push("服务未返回下架概率");
    if (interval === null) notes.push("服务未返回 Wilson 区间");
    if (cal && (!hasText(cal.version) || cal.fallback_level == null || cal.confidence_adjustment == null)) notes.push("校准审计字段待补齐");
    const windowLabel = days !== null ? days + " 日" : cal && Object.hasOwn(cal, "window_days") ? "旧键未分窗" : "观察窗未提供";
    const summary = [p.illustrative ? "虚构服务回包示例" : "导入的服务结果", ...notes].join("。") + "。";
    return {
      id:p.id, title:p.title, subject:p.subject, project:hasText(p.project) ? p.project : "", platform:p.platform,
      kind:"服务结果回放", serviceResult:true, illustrative:p.illustrative === true, url:"",
      ...grades, grade:grades.contentGrade ?? "待映射", windowDays:days, windowLabel, scenario:cal?.scenario ?? null,
      probability, interval, calibration:cal ?? null, action:hasText(p.action) ? p.action : "未提供",
      modelSeconds:null, summary, sample:[windowLabel, cal?.scenario, cal?.version].filter(Boolean).join(" · "),
      groups:[group("四档与展示映射",{演示原档:grades.demoGrade,服务内容档:grades.contentGrade,
        平台分:grades.platformScore,展示档:grades.displayGrade,四档字典:p.content_grade_scale,
        五档对照版本:grades.legacyMappingVersion,平台映射版本:grades.mappingVersion}),
        group("服务校准回包",cal ?? {}), group("对接状态",{说明:summary})]
    };
  }

  function serviceEnvelopeOf(input) {
    if (!isObject(input)) return null;
    if (Object.hasOwn(input,"code") && isObject(input.data?.snapshot)) return input.data.snapshot;
    const taskResult = input.result?.flow?.result;
    const direct = obj => isObject(obj) && isObject(obj.judgement) &&
      (Object.hasOwn(obj,"judgement_id") || Object.hasOwn(obj,"payload_version") || Object.hasOwn(obj,"persist_backend"));
    if (direct(input)) return input;
    if (direct(taskResult)) return taskResult;
    if (direct(taskResult?.judgement)) return taskResult.judgement;
    if (direct(input.callback)) return input.callback;
    return null;
  }

  function validatePersistEnvelope(payload) {
    const hasPersist = ["version","persisted","persist_backend"].some(key => Object.hasOwn(payload,key));
    const hasCallback = Object.hasOwn(payload,"payload_version");
    if ((!hasPersist && !hasCallback) || (hasCallback && payload.payload_version !== "1.0") ||
        (hasPersist && payload.version !== "1.0.0")) throw Error("不支持的研判产物或回调版本");
    if (hasPersist && (payload.persisted !== false || payload.persist_backend !== "callback")) {
      throw Error("该版本需要回调模式的 persist 产物");
    }
    if ((hasCallback || Object.hasOwn(payload,"event")) && payload.event !== "judge_smart.completed") {
      throw Error("不支持的研判事件");
    }
    const shape = hasPersist ? (hasCallback ? "legacy_hybrid" : "persist") : "callback";
    const id = payload.judgement_id;
    const currentID = typeof id === "string" && /^js-[a-f0-9]{24}$/.test(id);
    const legacyID = shape === "legacy_hybrid" && typeof id === "string" && /^js-[a-f0-9]{12}$/.test(id);
    if (!hasText(payload.task_ref) || (!currentID && !legacyID)) throw Error("回包缺少有效的 judgement_id 或 task_ref");
    if (![payload.judgement.jev, payload.judgement.detail, payload.judgement.ext, payload.judgement.system].every(isObject)) {
      throw Error("judgement 需包含 jev、detail、ext 和 system 对象");
    }
    for (const key of ["legacy12","features","callback"]) {
      if (Object.hasOwn(payload,key) && !isObject(payload[key])) throw Error(key + " 应为对象");
    }
    if (payload.callback) {
      for (const key of ["event", "task_ref", "judgement_id", "payload_version"]) {
        if (Object.hasOwn(payload,key) && Object.hasOwn(payload.callback,key) && payload.callback[key] !== payload[key]) {
          throw Error("callback 与外层 " + key + " 不一致");
        }
      }
    }
    return shape;
  }

  function validatePersistSystem(s) {
    for (const key of ["insufficient", "t0", "wide", "review_flag"]) {
      if (typeof s[key] !== "boolean") throw Error("system." + key + " 需要布尔值");
    }
    const unavailableGrade = value => (s.insufficient || s.t0) && (value === "" || value === null);
    if (!["高","中","低有","低无","无"].includes(s.content_grade) && !unavailableGrade(s.content_grade)) {
      throw Error("system.content_grade 超出服务内容档枚举");
    }
    if (!["无","低","中","高"].includes(s.final_grade) && !unavailableGrade(s.final_grade)) {
      throw Error("system.final_grade 超出服务最终档枚举");
    }
    if (!["A","B","C","D"].includes(s.evidence_level) || !["specified","auto","none"].includes(s.subject_state)) {
      throw Error("system 的证据等级或主体状态无效");
    }
    const validPlatformScore = s.platform_score === null || (finite(s.platform_score) && s.platform_score >= 1 && s.platform_score <= 10);
    if (!hasText(s.platform_id) || !validPlatformScore ||
        typeof s.target_subject !== "string" ||
        ![s.action,s.risk,s.lookup].every(isObject) || !hasText(s.action.code) || !hasText(s.action.text)) {
      throw Error("system 缺少平台、主体、动作、风险或参数命中记录");
    }
    const ratio = v => finite(v) && v >= 0 && v <= 1;
    if (s.predicted_rate !== null && !ratio(s.predicted_rate)) throw Error("system.predicted_rate 需为 0–1 数值或 null");
    if (s.interval !== null && (!isObject(s.interval) || !ratio(s.interval.low) || !ratio(s.interval.high) ||
        s.interval.low > s.interval.high)) throw Error("system.interval 需为 0–1 的区间或 null");
    if (s.insufficient && (s.predicted_rate !== null || s.interval !== null)) throw Error("证据不足的回包要求点值和区间均为 null");
    if (s.t0 && s.predicted_rate !== null) throw Error("T0 回包的点值应为 null");
  }

  function adaptPersistResult(input) {
    const payload = serviceEnvelopeOf(input);
    if (!payload) throw Error("请选择持久化产物、研判回调或包含它们的任务详情");
    if (payload === input.data?.snapshot) return adaptSyncSnapshot(input);
    const persistShape = validatePersistEnvelope(payload);
    const {system:s, detail} = payload.judgement;
    validatePersistSystem(s);
    // Change units for UI values only. Keep the full service payload for replay/export.
    const percent = ratio => Number((ratio * 100).toPrecision(15));
    const gradePlaceholder = s.insufficient && s.evidence_level === "D";
    const content = gradePlaceholder ? null : s.content_grade || null;
    const final = gradePlaceholder ? null : s.final_grade || null;
    const windowLabel = "观察窗未提供";
    return {
      id:payload.judgement_id, taskRef:payload.task_ref, title:detail["事件标题"] || "研判回包 " + payload.task_ref,
      subject:s.target_subject, project:"", platform:s.platform_id, kind:"服务结果回放",
      serviceResult:true, persistResult:true, persistShape, illustrative:payload.illustrative === true || input.illustrative === true, url:"",
      demoGrade:null, grade:content, contentGrade:content, finalGrade:final, displayGrade:final,
      gradePlaceholder, finalGradeV25:gradePlaceholder ? null : s.final_grade_v25, platformScore:s.platform_score, evidenceLevel:s.evidence_level,
      subjectState:s.subject_state, reviewFlag:s.review_flag, wide:s.wide, t0:s.t0, insufficient:s.insufficient,
      probability:s.predicted_rate === null ? null : percent(s.predicted_rate),
      interval:s.interval === null ? null : [percent(s.interval.low),percent(s.interval.high)],
      windowDays:null, windowLabel, scenario:null, risk:s.risk, lookup:s.lookup, action:s.action.text,
      calibration:s, system:s, legal:payload.judgement.legal ?? null, rawEnvelope:input, serviceEnvelope:payload, modelSeconds:null, sample:s.lookup.param_ref || "",
      summary:[s.action.reason,s.disclaimer].filter(hasText).join(" "),
      groups:[group("服务判定 · system",s), group("基础研判 · jev",payload.judgement.jev),
        group("研判明细 · detail",detail), group("附加信息 · ext",payload.judgement.ext),
        ...[["法规服务 · legal",payload.judgement.legal],["装配快照",payload.assembly_snapshot],
          ["兼容字段 · legacy12",payload.legacy12],["运行特征 · features",payload.features],["回调 · callback",payload.callback]]
          .filter(([,value]) => isObject(value)).map(([name,value]) => group(name,value))]
    };
  }

  function adaptSyncSnapshot(input) {
    const {snapshot, dag, response_level} = input.data;
    const {prediction, preprocess} = snapshot;
    if (input.code !== 0 || response_level !== "t0" || snapshot.level !== "t0" || dag?.submitted !== false ||
        !isObject(prediction) || !isObject(preprocess)) throw Error("需要有效的同步 T0 快照及未提交的 DAG 记录");
    if (prediction.t0 !== true || prediction.wide !== true || prediction.predicted_rate !== null ||
        prediction.lookup?.level !== "t0_distribution") throw Error("同步 T0 需要空点值和平台历史分布宽区间");
    const interval = prediction.interval;
    const validRatio = value => finite(value) && value >= 0 && value <= 1;
    if (!isObject(interval) || interval.method !== "t0_distribution" || !validRatio(interval.low) ||
        !validRatio(interval.high) || interval.high < interval.low || !Number.isSafeInteger(interval.n) || interval.n < 0) {
      throw Error("同步 T0 的分布区间或历史样本数无效");
    }
    const provisionalRate = preprocess.provisional_rate ?? null;
    const subject = preprocess.target_subject_name || preprocess.target_subject || "";
    return {
      id:null, taskRef:null, title:"T0 平台历史分布快照", kind:"同步快照", project:"", subject, platform:preprocess.platform_id,
      serviceResult:true, persistResult:false, persistShape:"sync_snapshot", snapshotResult:true, illustrative:input.illustrative === true, url:"",
      rawEnvelope:input, serviceEnvelope:snapshot, system:prediction, calibration:prediction, legal:snapshot.legal ?? null, snapshot, dag, preprocess, provisionalRate,
      distributionN:interval.n, distributionGrades:provisionalRate?.grades ?? null, elapsedMs:snapshot.elapsed_ms ?? null,
      demoGrade:null, grade:null, contentGrade:null, finalGrade:null, finalGradeV25:null, displayGrade:null, gradePlaceholder:false,
      platformScore:preprocess.platform_score ?? null, subjectState:preprocess.subject_state ?? null,
      evidenceLevel:preprocess.evidence_level ?? preprocess.evidence?.level ?? null, reviewFlag:preprocess.review_flag ?? null,
      wide:true, t0:true, insufficient:false, probability:null, interval:[interval.low,interval.high].map(v => Number((100*v).toPrecision(15))),
      lookup:prediction.lookup, risk:prediction.risk ?? null, action:prediction.action?.text ?? "未提供", summary:prediction.disclaimer ?? snapshot.disclaimer ?? "",
      sample:"平台历史分布", windowDays:null, windowLabel:"观察窗未提供", modelSeconds:null,
      groups:[group("平台分布预测 · prediction",prediction),group("预处理 · preprocess",preprocess),group("DAG 状态",dag),
        ...(isObject(snapshot.legal) ? [group("法规服务 · legal",snapshot.legal)] : [])]
    };
  }

  function evaluate(payload) {
    if (payload?.schema === "judge-service-result/v1") return adaptServiceResult(payload);
    if (payload?.schema !== "judge-demo/v1" && serviceEnvelopeOf(payload)) return adaptPersistResult(payload);
    if (!isObject(payload) || payload.schema !== "judge-demo/v1") throw Error("请选择单条 persist 回包、judge-demo/v1 快照或旧服务结果");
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
      project,content,cutoff,prediction,ledger:new Map(),assetCharacters:new Map(),pending:new Set(),blockers:[],duplicateCount:0};
    if (!Number.isFinite(prediction) || !Number.isFinite(cutoff) || cutoff > prediction) state.pending.add("冻结或预测时间缺失、顺序错误");
    if (payload.first_submitted_at != null && !(prediction <= timestamp(payload.first_submitted_at))) state.pending.add("预测晚于首次提交或提交时间不可解析");
    if (!Array.from(state.assets.values()).some(a => eligibleSource(a,cutoff))) state.pending.add("没有可用的投前材料");
    if (!state.claims.size) state.pending.add("缺少共享主张清单");
    for (const claim of state.claims.values()) {
      if (!hasText(claim.version) || !inTime(claim.available_at,prediction)) state.pending.add("主张版本缺失或预测时尚不可用");
      const issue = checkAnchor(claim,state);
      if (issue) {
        state.pending.add(issue);
        state.blockers.push({claim_id:claim.id,branch:null,code:"ANCHOR_UNVERIFIED",reason:issue});
      }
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
      general,special,merge,modelSeconds:null,scoreLedger:[...state.ledger.values()],scoreBlockers:state.blockers,
      groups:[
        group("项目与处置", project),group("分析任务",task),group("原文与来源",content),
        group("冻结材料",snapshot),group("共享主张",{claims:payload.claims}),
        group("计分审计",{规则版本:grading?.version,核验阈值:grading?.thresholds,采纳与排除:[...state.ledger.values()],待核:[...state.pending],阻断码:state.blockers,合计分数:grade ? score : null}),
        group("概率校准",{预测时间:payload.prediction_at,观察窗:payload.window_days,参数版本:payload.calibration?.version,
          发布时间:payload.calibration?.published_at,匹配行:row,采用层级:outcome.layer,概率公式:"100 × (k + m × base) / (n + m)",
          区间:"导入契约未提供经验证区间",结果:probability === null ? outcome.reason : probability + "%"}),
      ]
    };
  }
  window.PredictAdapter = Object.freeze({evaluate, adaptServiceResult, adaptPersistResult,
    isServiceEnvelope:input => serviceEnvelopeOf(input) !== null});
})();
