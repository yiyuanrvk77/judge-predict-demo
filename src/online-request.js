/* Offline request shaping. These functions do not call the service. */
(() => {
  "use strict";

  const inputKeys = ["url", "title", "content", "author", "platform_hint", "published_at", "stats"];
  const sharedKeys = ["subject_id", "project_id", "background_info", "reference_files", "options"];
  const transportKeys = ["biz_key","priority","callback_url","submit"];
  const envelopeKeys = [...sharedKeys, "data", "payload_version", ...transportKeys];
  const strategies = ["lettergen","mailout","judge-reputation","judge-smart","judge-smart-entryb","judge-smart-entryb-resume"];
  const enums = {
    mode: ["fast", "standard", "deep"],
    response_level: ["auto", "t0", "t1", "t2"],
    gate: ["auto", "skip", "force"]
  };
  const optionKeys = [...Object.keys(enums), "event_lookup", "web_search", "credibility_down", "credibility_up"];
  const isObject = value => Object.prototype.toString.call(value) === "[object Object]";

  function onlyKeys(object, allowed, prefix) {
    for (const key of Object.keys(object)) {
      if (!allowed.includes(key)) throw Error(prefix + key + " 不在研判请求字段清单内。");
    }
  }

  function textValue(value, path) {
    if (typeof value !== "string") throw Error(path + " 应为字符串。");
    return value;
  }

  // Retain fingerprints, nested metadata and unknown option value shapes without
  // guessing their meanings. A caller editing the form cannot mutate the preview.
  function copyJSON(value, path, parents = new Set()) {
    if (value === null || ["string","boolean"].includes(typeof value) || Number.isFinite(value)) return value;
    if (!isObject(value) && !Array.isArray(value)) throw Error(path + " 包含无法写入 JSON 的值。");
    if (parents.has(value)) throw Error(path + " 包含循环引用。");
    parents.add(value);
    let copy;
    if (Array.isArray(value)) {
      copy = [];
      for (let i = 0; i < value.length; i++) copy.push(copyJSON(value[i], path + "[" + i + "]", parents));
    } else {
      copy = Object.fromEntries(Object.entries(value).map(([key, child]) => [key, copyJSON(child, path + "." + key, parents)]));
    }
    parents.delete(value);
    return copy;
  }

  function localTimestamp(value) {
    if (typeof value !== "string") throw Error("published_at 应为含时区的 ISO 时间字符串。");
    const parts = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.exec(value);
    if (!parts) throw Error("published_at 需要包含日期、时间和时区，例如 2026-12-03T09:30:00+08:00。");
    const [, date, hour, minute, second = "00", fraction = "", zone] = parts;
    const day = new Date(date + "T00:00:00Z");
    if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0,10) !== date ||
        Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59 ||
        (zone !== "Z" && (Number(zone.slice(1,3)) > 23 || Number(zone.slice(4,6)) > 59))) {
      throw Error("published_at 包含无效的日期、时间或时区。");
    }
    // Normalize the second, then restore the original fractional precision.
    const utc = Date.parse(date + "T" + hour + ":" + minute + ":" + second + zone);
    if (!Number.isFinite(utc)) throw Error("published_at 无法解析。");
    const local = new Date(utc + 8 * 3600000).toISOString();
    if (local.startsWith("+") || local.startsWith("-")) throw Error("published_at 转换后超过四位年份范围。");
    return local.slice(0,19) + fraction + "+08:00";
  }

  function equalJSON(left, right) {
    if (left === right) return true;
    if (!left || !right || typeof left !== "object" || typeof right !== "object" ||
        Array.isArray(left) !== Array.isArray(right)) return false;
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length &&
      keys.every(key => Object.hasOwn(right,key) && equalJSON(left[key], right[key]));
  }

  function hasValue(value) {
    return typeof value !== "string" || value.trim().length > 0;
  }

  function normalizeInput(source, notes) {
    const nested = Object.hasOwn(source,"input") ? source.input : {};
    if (!isObject(nested)) throw Error("input 应为 JSON 对象。");
    onlyKeys(nested, [...inputKeys,"body",...sharedKeys], "input.");
    if (!Object.hasOwn(source,"input") && typeof source.body==="string" && typeof source.content==="string" &&
        source.body.trim() && source.content.trim() && source.body!==source.content)
      throw Error("旧版扁平输入的 content 与 body 不一致，请确认要保留的正文。");
    const input = {};
    const origin = {};
    // Within each layer content is primary, with body as a fallback. Apply
    // the outer layer last so the effective request matches online precedence.
    for (const [fields,prefix] of [[nested,"input."],[source,""]]) {
      for (const name of ["body",...inputKeys]) {
        if (!Object.hasOwn(fields,name)) continue;
        const key = name === "body" ? "content" : name;
        const location = prefix + name;
        let value = fields[name];
        if (key === "stats") {
          if (!isObject(value)) throw Error(location + " 应为 JSON 对象。");
          value = copyJSON(value,location);
        } else if (key === "published_at") {
          value = localTimestamp(value);
        } else {
          value = textValue(value,location);
        }
        if (Object.hasOwn(input,key) && !equalJSON(input[key],value)) {
          if (!hasValue(value) && hasValue(input[key])) continue;
          notes.push(origin[key]+" 与 "+location+" 并存，本次采用 "+location+"。");
        }
        input[key] = value;
        origin[key] = location;
      }
    }
    return input;
  }

  function normalizeOptions(value) {
    if (!isObject(value)) throw Error("options 应为 JSON 对象。");
    onlyKeys(value,optionKeys,"options.");
    for (const [name, allowed] of Object.entries(enums)) {
      if (Object.hasOwn(value,name) && !allowed.includes(value[name]))
        throw Error("options." + name + " 可选值为 " + allowed.join("、") + "。");
    }
    for (const name of ["event_lookup","web_search"])
      if (Object.hasOwn(value,name) && typeof value[name] !== "boolean")
        throw Error("options."+name+" 应为布尔值 true 或 false。");
    for (const name of ["credibility_down","credibility_up"]) {
      if (!Object.hasOwn(value,name)) continue;
      const n = value[name];
      if (!Number.isFinite(n) || n <= 0 || n > 2) throw Error("options." + name + " 应为 (0, 2] 范围内的数字。");
    }
    return copyJSON(value,"options");
  }

  function checkCallback(value) {
    textValue(value,"callback_url");
    if (!value) return;
    let url;
    try { url = new URL(value); } catch { throw Error("callback_url 应为完整的 HTTP(S) 地址。"); }
    const host=url.hostname.toLowerCase().replace(/\.$/,"");
    const privateHost=/^(?:localhost|.*\.localhost|.*\.local)$/.test(host) ||
      /^(?:0|10|127)\.|^169\.254\.|^192\.168\.|^172\.(?:1[6-9]|2\d|3[01])\./.test(host) ||
      /^\[(?:::1?\]|f[cd]|fe[89ab])/i.test(host);
    if (!["https:","http:"].includes(url.protocol) || url.username || url.password || privateHost)
      throw Error("callback_url 不合法，回调地址应使用可公开访问的 HTTP(S) 地址。");
  }

  function validateTransport(fields, requireBiz, notes) {
    if (requireBiz || Object.hasOwn(fields,"biz_key")) {
      const key = fields.biz_key;
      if (typeof key !== "string" || (requireBiz && !key.trim()) || Array.from(key).length > 128)
        throw Error("biz_key "+(requireBiz ? "必填，" : "")+"应为不超过 128 字符的字符串。");
    }
    if (Object.hasOwn(fields,"priority") && !["high","mid","low"].includes(fields.priority))
      throw Error("priority 仅支持 high、mid、low。");
    if (Object.hasOwn(fields,"callback_url")) {
      checkCallback(fields.callback_url);
      if (fields.callback_url) notes.push("回调地址的可达性和主机白名单由服务端核验。");
    }
  }

  function businessRequest(source, endpoint, notes) {
    onlyKeys(source, ["input",...envelopeKeys,...inputKeys,"body"], "");
    const input=normalizeInput(source,notes);
    const result=Object.hasOwn(source,"input") || Object.keys(input).length ? {input} : {};
    for (const key of envelopeKeys) {
      const top=Object.hasOwn(source,key);
      const fallback=sharedKeys.includes(key) && source.input && Object.hasOwn(source.input,key);
      if (!top && !fallback) continue;
      if (top && fallback && !equalJSON(source[key],source.input[key])) notes.push(key+" 顶层值优先于 input."+key+"。");
      const value=top ? source[key] : source.input[key];
      if (endpoint==="flows" && transportKeys.includes(key)) {
        result[key]=copyJSON(value,key);
        notes.push("payload."+key+" 在异步业务体内不生效。");
        continue;
      }
      if (["subject_id","project_id","background_info"].includes(key)) textValue(value,key);
      if (key==="reference_files" && (!Array.isArray(value) || value.some(file=>typeof file!=="string")))
        throw Error("reference_files 应为字符串数组。");
      if (key==="submit" && typeof value!=="boolean") throw Error("submit 应为布尔值。");
      if (key==="data" && !isObject(value)) throw Error("data 应为知识快照对象。");
      if (key==="payload_version" && value!=="1.0") throw Error("payload_version 当前只支持 1.0。");
      result[key] = key === "options" ? normalizeOptions(value) : copyJSON(value,key);
    }
    if (endpoint==="snapshot") {
      validateTransport(result,false,notes);
      if (!input.title?.trim() && !input.content?.trim()) notes.push("快照缺标题和正文，可走证据不足分支（D 级）。");
      if (result.options?.response_level==="t2") notes.push("t2 枚举合法，快照服务在计划阶段返回 501。");
    }
    if (endpoint==="flows" && !isObject(result.data?.kernel))
      notes.push("提交信封可通过结构校验；缺少 data.kernel，DAG 在 assemble 阶段会报 PAYLOAD_INVALID。");
    if (!result.data) notes.push("缺少知识快照 data，平台、主体、规则或概率参数可能退化。");
    return result;
  }

  function flowRequest(source,notes) {
    onlyKeys(source,["strategy_id","biz_key","priority","payload_version","payload","callback_url"],"");
    if (!strategies.includes(source.strategy_id)) throw Error("strategy_id 缺失或不在 flow 提交白名单。");
    validateTransport({biz_key:source.biz_key},true,notes);
    if (source.payload_version!=="1.0") throw Error("payload_version 必填，当前只支持 1.0。");
    if (!isObject(source.payload)) throw Error("payload 必须是 JSON 对象。");
    if (Object.hasOwn(source.payload,"payload_version") && source.payload.payload_version!==source.payload_version)
      throw Error("payload.payload_version 与顶层 payload_version 不一致。");
    const result=copyJSON(source,"flows");
    if (source.strategy_id==="judge-smart") result.payload=businessRequest(source.payload,"flows",notes);
    else notes.push("此策略属于其他合法 flow 策略，本页只核验提交流程的外层字段。");
    validateTransport(source,true,notes);
    return result;
  }

  function preview(value, endpoint="auto") {
    let source=value;
    if (typeof value==="string") {
      try {source=JSON.parse(value);} catch {throw Error("请求 JSON 格式有误，请检查引号、括号与逗号。");}
    }
    if (!isObject(source)) throw Error("研判请求应为一个 JSON 对象。");
    if (endpoint==="auto") endpoint=Object.hasOwn(source,"strategy_id") || Object.hasOwn(source,"payload") ? "flows" : "snapshot";
    if (!["snapshot","flows"].includes(endpoint)) throw Error("请选择快照或异步 flow 入口。");
    const notes=[];
    const request=endpoint==="snapshot" ? businessRequest(source,endpoint,notes) : flowRequest(source,notes);
    return {endpoint,request,notes};
  }
  const normalize=(value,endpoint)=>preview(value,endpoint).request;
  window.OnlineRequest = Object.freeze({preview,normalize,stringify:(value,endpoint)=>JSON.stringify(normalize(value,endpoint),null,2)});
})();
