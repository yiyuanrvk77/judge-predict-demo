/* Offline request shaping. These functions do not call the service. */
(() => {
  "use strict";

  const keys = [
    "url", "title", "content", "author", "platform_hint", "published_at", "stats",
    "subject_id", "project_id", "background_info", "reference_files", "options"
  ];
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

  function normalize(input) {
    let source = input;
    if (typeof input === "string") {
      try { source = JSON.parse(input); }
      catch { throw Error("请求 JSON 格式有误，请检查引号、括号与逗号。"); }
    }
    if (!isObject(source)) throw Error("研判请求应为一个 JSON 对象。");
    onlyKeys(source, [...keys, "body"], "");
    if (!Object.keys(source).length) throw Error("请求为空，请至少填写一项请求字段。");
    if (Object.hasOwn(source,"body")) {
      textValue(source.body,"body");
      if (Object.hasOwn(source,"content") && source.content !== source.body)
        throw Error("content 与 body 的正文不一致，请明确保留哪一份。");
    }
    const result = {};
    for (const key of keys) {
      const fromAlias = key === "content" && !Object.hasOwn(source,"content") && Object.hasOwn(source,"body");
      if (!fromAlias && !Object.hasOwn(source,key)) continue;
      const value = fromAlias ? source.body : source[key];
      if (key === "published_at") {
        result[key] = localTimestamp(value);
      } else if (key === "options") {
        if (!isObject(value)) throw Error("options 应为 JSON 对象。");
        onlyKeys(value,optionKeys,"options.");
        for (const [name, allowed] of Object.entries(enums)) {
          if (Object.hasOwn(value,name) && !allowed.includes(value[name]))
            throw Error("options." + name + " 可选值为 " + allowed.join("、") + "。");
        }
        result[key] = copyJSON(value,key);
      } else if (key === "subject_id" || key === "project_id") {
        if (!((typeof value === "string" && value.trim()) || Number.isSafeInteger(value)))
          throw Error(key + " 需要可用的稳定 ID。");
        result[key] = value;
      } else if (key === "stats" || key === "reference_files" || key === "background_info") {
        if (key === "stats" && !isObject(value)) throw Error("stats 应为 JSON 对象。");
        if (key === "reference_files" && !Array.isArray(value)) throw Error("reference_files 应为 JSON 数组。");
        result[key] = copyJSON(value,key);
      } else {
        result[key] = textValue(value,key);
      }
    }
    return result;
  }

  window.OnlineRequest = Object.freeze({normalize, stringify: input => JSON.stringify(normalize(input), null, 2)});
})();
