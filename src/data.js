// All seven fixtures were written for this public demo.
(() => {
  "use strict";
  const cases = [
    {
      title: "活动截止时间相差两天", subject: "星桥商店", kind: "历史研判",
      quote: "星桥商店本次活动于2026年12月1日结束。", evidence: "星桥商店本次活动截至2026年12月3日。",
      general: "作者直接断言活动在 1 日结束。句中确切表述与所附条款相差两天。",
      special: "演示项目和本次活动匹配，专项条款也指向同一个截止日期。",
      merge: "两路引用同一主张与活动日期规则，合计 2 分，定为中档。",
      probability: 40, grade: "中", action: "人工核对活动条款", sample: "虚构 7 日样本 k/n = 9/20，m = 10，base = 0.30。"
    },
    {
      title: "延期消息属于读者提问", subject: "云棠书房", kind: "历史研判",
      quote: "读者问：“云棠书房的共读会要延期了吗？”", evidence: "帖子只记录读者的问题。",
      general: "原句有疑问标记，发言人是读者，作者没有声称活动已经延期。",
      special: "共读会专题匹配，缺少可核对的具体延期日期。",
      merge: "两路线索均回到同一个问句，排除事实断言计分。", grade: "无", action: "仅关注"
    },
    {
      title: "排队经历的实际指向", subject: "松屿剧社", kind: "历史研判",
      quote: "我去松屿剧社看戏，批评的是那位插队的观众。", evidence: "上下文将行为人限定为观众。",
      general: "剧社是地点，插队行为的指向是观众。", special: "演出服务专项关注剧社承诺，原句没有提及该类承诺。",
      merge: "保留原句和第三方指向，本例给出仅关注的建议。", grade: "无", action: "仅关注"
    },
    {
      title: "活动价格缺少原始条款", subject: "星桥商店", kind: "历史研判",
      quote: "星桥商店这次的赠品要另外付费。", evidence: "只有评论截图，未提供赠品价格条款。",
      general: "评论含有可以核实的价格主张，支持材料不足。", special: "需要活动期间、适用商品和赠品条款版本。",
      merge: "原句候选保留待核，材料补齐后可重新核验。", grade: "待核", action: "补活动条款"
    },
    {
      title: "海报截图尚待补采", subject: "云棠书房", kind: "采集失败",
      quote: "原文缺失", evidence: "合成任务只有链接，正文与图片均缺失。",
      general: "原始材料缺失，未提取主张。", special: "专题核验依赖的海报未取得。",
      merge: "入口记录为待补采，下游没有计分项。", grade: "未定档", action: "待补原文"
    },
    {
      title: "视频字幕待核发言人", subject: "松屿剧社", kind: "采集任务",
      quote: "字幕片段：“下周加演一场。”", evidence: "合成字幕保留了 4–6 秒的位置，缺少发言人标注。",
      general: "语音转写可定位，发言人待核。", special: "加演计划需要对应正式公告与节目单。",
      merge: "采集任务保留字幕和位置，尚无冻结的研判结果。", grade: "未定档", action: "核对发言人"
    },
    {
      title: "观察窗到期前的状态记录", subject: "云棠书房", kind: "处置记录",
      quote: "共读会报名入口已更新。", evidence: "仅有第 3 天页面快照，缺少第 7 天的有效监测。",
      general: "留存文字和采集时间，可供后续对账。", special: "观察窗与材料完整度独立核验。",
      merge: "第 3 天观测仅作过程记录，7 日校准仍待到期。", grade: "未定档", action: "等待观察窗到期"
    }
  ];

  window.PredictData = {cases: cases.map((c, i) => {
    const id = "EX-" + String(i + 1).padStart(3, "0");
    const project = c.subject + "（虚构项目）";
    const groups = [
      {name: "示例材料", fields: [["样例编号", id], ["项目", project], ["原句", c.quote], ["核验材料", c.evidence]]},
      {name: "核验明细", fields: [["通用线", c.general], ["专项线", c.special], ["汇合结论", c.merge]]},
      {name: "估计口径", fields: [["概率依据", c.sample || "本例缺少匹配的校准样本。"], ["数据来源", "公开演示用虚构材料"]]}
    ];
    return {...c, id, project, url: "https://example.org/fixtures/" + id,
      platform: "演示社区", probability: c.probability ?? null, interval: null,
      sample: c.sample || "本例无概率估计", summary: "虚构案例。" + c.merge, modelSeconds: null, groups};
  })};
})();
