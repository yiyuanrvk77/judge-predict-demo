# 研判请求、回包和校准对账

## 请求

「研判请求预览」支持同步快照 `/api/v1/tasks/judge-snapshot` 与异步终判 `/api/v1/tasks/flows`。快照入口使用带 `input` 的请求，可用 `submit:false` 只取快照。终判入口使用 `strategy_id`、`biz_key`、`payload_version`、`payload` 的外层结构，正文放在 `payload.input`。[请求样例](src/request-example.json)

| 字段 | 口径 |
| --- | --- |
| `input.url`、`input.title`、`input.content`、`input.author`、`input.platform_hint` | 原帖、正文和来源。线上 `input` 优先使用 `content`，缺失时读取 `body` |
| `input.published_at`、`input.stats` | 发布时间转换为带 `+08:00` 的 ISO 格式。统计数据可随请求传入 |
| `subject_id`、`project_id` | 主体和项目使用稳定 ID。主体 ID 使用字符串，显示名可随背景信息传入 |
| `background_info`、`reference_files` | 随请求传入的补充资料。引用文件使用数组 |
| `options` | `mode` 为 fast / standard / deep，`response_level` 为 auto / t0 / t1 / t2，`gate` 为 auto / skip / force。`event_lookup` 为布尔值，可信度修正参数须为大于 0 且不超过 2 的数值 |
| `data`、`biz_key`、`priority`、`callback_url`、`submit` | 可保留已有请求中的提交侧数据与调度字段 |

提交侧负责装配知识快照 `data`。内容稳定 ID `news_uuid` 用于平台关联，URL 用于定位原帖。请求白名单对应上表。历史离线快照 `judge-demo/v1` 仍可独立试算。

## 回包

支持任务详情、持久化产物和独立回调。任务详情可按 `result.flow.result.judgement` 定位持久化产物。该产物带 `version`、`persisted` 和 `persist_backend`。回调带 `payload_version` 与嵌套的 `judgement`，事件为 `judge_smart.completed`。服务生成的 `judgement_id` 形如 `js-` 加 24 位十六进制数。重跑沿用同一提交的 ID。旧 12 位混合样例仍可在本地回放。

结论读取 `judgement.system`。内容档为高、中、低有、低无、无。最终档为无、低、中、高，`final_grade_v25` 是对应措辞。平台分可为 `null`，页面显示「未配置」，最终档按服务结果展示。若在服务侧执行档位映射，未配置的平台分按 3 使用。复制原始回包时保留传入的完整结构。

正常结果显示点值及区间。证据不足时点值和区间均为 `null`。D 级产物中的「无」是占位，页面显示「未判档」，原值保留在原始回包。T0 同步快照的预测位于 `data.snapshot.prediction`，和预处理结果一起回放。区间为 `t0_distribution` 提供的历史档位全距，下限可为 0。[合成回包](src/service-example.json)

## 校准复算

参数键为 `platform_id × content_grade × violation_type × prompt_version`。后两段可用空串通配。复算逐层查精确键、平台 × 内容档、全平台 × 内容档、人工档位基线。默认基线为高 0.70、中 0.50、低有 0.30、低无 0.10。同一层中同时命中同等具体的参数行时，输出配置歧义供核查。

有 `calibrated_rate` 时以该值起算，否则计算 `(k + m × base_rate) / (n + m)`。可信度倍率生效时才将修正后点值钳在 0.02 至 0.95。Wilson 95% 区间用最终点值和有效样本数 `n + m`，其 `interval.k` 为 `k + round(m × base_rate)`。人工基线的 `n=0` 仍按先验权重出区间。回包区间可单独核验，点值复核还需要当次命中的冻结参数行。

冻结参数文件使用 `row_as_hit` 复算。现表同键行只用于核对参数变化。参数回流覆盖后，历史回放仍以当次命中行、参数版本和调整记录为准。

## 冻结样本验收

1. 对齐内容档、平台分和最终档。
2. 对齐实际命中的四段键、退化层及参数引用。
3. 用冻结参数行复算点值与区间，同时核对原回包保留的数值。
4. 用证据不足和 T0 回包确认点值是否可用、区间的显示及动作依据。

首轮联调适用只读回包或独立测试环境。线上采集、研判、回调消费和处置提交分别验证。7 日与 30 日分窗沿用独立评审流程。
