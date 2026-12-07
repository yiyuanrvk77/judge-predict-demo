# 研判请求、回包和校准对账

## 请求

「研判请求预览」按以下字段生成可复制的 JSON。[请求样例](src/request-example.json)

| 字段 | 口径 |
| --- | --- |
| `url`、`title`、`content`、`author`、`platform_hint` | 原帖、正文和来源。接收 `body` 作为 `content` 的别名，同时给出且内容不一致时提示冲突 |
| `published_at`、`stats` | 发布时间使用带 `+08:00` 的 ISO 格式。统计数据可随请求传入 |
| `subject_id`、`project_id` | 主体和项目使用稳定 ID。主体显示名保留作背景提示 |
| `background_info`、`reference_files[]` | 随请求传入的补充资料 |
| `options` | `mode` 为 fast / standard / deep，`response_level` 为 auto / t0 / t1 / t2，`gate` 为 auto / skip / force。另接收 `event_lookup`、`web_search`、`credibility_down`、`credibility_up` |

提交侧负责装配知识快照 `data`。内容稳定 ID `news_uuid` 用于平台关联，URL 用于定位原帖。请求白名单对应上表。历史离线快照 `judge-demo/v1` 仍可独立试算。

## 回包

事件 `judge_smart.completed`，`payload_version` 为 `1.0`，当前 `version` 为 `1.0.0`。服务生成的 `judgement_id` 形如 `js-` 加 12 位十六进制数，重跑沿用同一提交的 ID。执行器返回 `persisted:false` 和 `persist_backend:"callback"`，平台消费回调后落库。

结论读取 `judgement.system`。内容档为高、中、低有、低无、无。最终档为无、低、中、高，`final_grade_v25` 是对应措辞。分开展示内容档、平台分、最终档及证据分级。可以复制原始回包，其中保留 `judgement` 的四组、`legacy12`、`features`、`callback` 和外层版本信息。

正常结果显示点值及区间。证据不足时点值和区间均为 `null`，界面显示「证据不足」和「区间未出」。T0 可只返回宽区间，页面显示「未出点值」及其宽区间。[两条虚构回包](src/service-example.json)

## 校准复算

参数键为 `platform_id × content_grade × violation_type × prompt_version`。后两段可用空串通配。复算逐层查精确键、平台 × 内容档、全平台 × 内容档、人工档位基线。人工基线在 `gradeBaselines` 单独输入。同一层中同时命中同等具体的参数行时，输出配置歧义供核查。

有 `calibrated_rate` 时以该值起算，否则计算 `(k + m × base_rate) / (n + m)`。可信度修正后钳在 0.02 至 0.95。Wilson 95% 区间以修正后的最终点值和有效样本数 `n + m` 计算。回包区间核验可以独立检查这两个输入所对应的区间，点值复核还需要当次实际命中的冻结参数行。

## 冻结样本验收

1. 对齐内容档、平台分和最终档。
2. 对齐实际命中的四段键、退化层及参数引用。
3. 用冻结参数行复算点值与区间，同时核对原回包保留的数值。
4. 用证据不足和 T0 回包确认点值是否可用、区间的显示及动作依据。

首轮联调适用只读回包或独立测试环境。线上采集、研判、回调消费和处置提交分别验证。7 日与 30 日分窗沿用独立评审流程。
