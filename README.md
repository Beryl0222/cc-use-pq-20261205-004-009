# 口述史证据工作台

从受访者转写中识别机构、行动、年代和立场，供档案编辑处理冲突及签发可核对的事件年表。使用 Node.js 22。初次开发可运行 `npm ci`，再运行 `npm run build`。 `npm test` 执行仿真测试，`npm run acceptance` 从真实命令行预演给定合成语料的编发。

## 输入约定

示例在 `fixtures/harbor.json`。访问标识为 `public` 或 `internal`。同一受访者或同源录音组里的重复材料会合并计算，访谈提问不会成为证词。转写的引文按 UTF-16 位置记录，起点包含，终点不包含。实体词表同时可匹配全半角差异、大小写及字素规范化，不会恢复资料中没有的实体。

时间可用 YYYY年、四位逐字的中文年份、两年之间的区间和前后一年。年份不能晚于该访谈采集时间。仅按有限事件词表和明确的同句实体抽取，出现同名实体及无法辨认的年份时进入待办。每个实体和事件类型共用一个事件项，多次不同年份发生时会呈现矛盾，需要编辑区分。未经印证的叙述不会自动进入时间线，重叠年代属于同一时间段，不指定其先后。

## 编辑和交付

查看 `node dist/cli.js --help`。 `analyze` 返回事件、引文和待核对项，包含内部材料，应交给资料管理员。 `coverage` 和 `worklist` 供管理员找到未识别证词。 `search`、`dossier`、`concordance` 默认公开语料范围，可在本地编辑场景显式选内部。 `provenance` 默认内部，用于查看可能同源的证词。近似文字仅供比对，来源独立性由受访者及访谈组决定。

`search` 与 `query` 是同一个统一检索：请求仍为 `{query,audience,from,to,offset,limit}`，另可带 `conclusionOffset`、`conclusionLimit` 和 `journal`（编辑工作区目录，也可作为命令行第三参数）。返回同时给出两部分：`quotes`（与顶层 `items` 同一分页）是可定位的原话，每条带 UTF-16 `start/end`、`claimIds`、`eventIds`、`kind`（`adopted`、`supporting`、`opposing`、`context`、`text`）、`access` 和取自当前语料的 `corpusVersion`；`conclusions` 是事件结论，按“已采信决定 → 有效审读 → 独立印证 → 争议 → 已过期 → 已撤回 → 未证实”的层级排序，文本相关分只在同级内起作用，因此旧别名或拆名命中的低质量证词不会排到最终采信记录之前。每条结论带 `group`（`active`、`withdrawn`、`stale`、`disputed`、`unconfirmed`）、`disposition`、当前 `decision` 与 `decisionState`、当前 `corpusVersion`、决定代次收据记录的 `decidedCorpusVersion`、完整 `trail`、采信依据 `adopted`、`supporting`、与采信结论相关的 `opposing` 相反说法，以及仅由可见证词算出的 `associations`（独立见证组、同源/同报道关联候选）。顶层 `groups` 明确列出已撤回、仍有效、已过期的结论编号和只有文字匹配的 `textOnly` 原话。公开范围下，内部访谈不进入原话排名、事件投影、见证聚类或关联候选；引用原话时以 `corpusVersion` 与 `access` 标明它当时所在的语料快照和证据范围。

新稿更正年代或别名后，旧决定会因事件版本变化变为 `stale`，但收据仍保存决定当时的语料指纹（`receipt.input`）。用 `trace CORPUS.json JOURNAL [EVENT_ID]` 可拿任一保存的语料快照复核某事件的旧依据：不传事件返回全部有历史的事件；返回 `corpusMatchesDecisionSnapshot`、`decisionState`、`basis.date` 与完整引文（含受访人/录音组代号，供内部追查）。对更正后的新语料追踪会报告版本不一致，改用决定时的旧语料文件即可复原当时采信的年份与引文。

创建空的编辑工作目录后，用 `decision` 录入修订 JSON。外层是 `request`、`expected`、`operation`，首次代次为 null，随后使用 `status` 回传的 generation。设置动作传 `action: "set"` 和 `choice`，决定包含 event、version、action（approve、hold 或 reject）、editor、note、selected。批准选择属于当前事件的原话，其他动作使用空数组。撤回决定用 withdraw 动作并附 event 和 editor。相同的请求可原样重试。

用 `fingerprint` 得到语料摘要，`revise` 接受 base 和 updates。支持范围更新（access）、更正原文（replace_text）和别名变更（alias），返回新语料。每次更正按原文位置和原值提交，可用 `compare` 查看事件和编辑决定的变化。新语料应另存为新文件。

`preview` 和 `issue` 接受包含 audience、kind（complete 或 eligible）及可选 subjects 的编发请求。只有达到独立印证门槛或有有效人工决定的事件可以编发。公开版以公开证词独立判定，不允许私有引文。完备编发遇到待处理项时失败，按可用项目编发时列出略过原因。包包含 Markdown 年表、结构化事件、引文索引和摘要清单。它只包含所用引文。接收方用 `verify` 核对文件、引文和年表，可选传入另行收到的清单摘要。接收校验不用于追溯来源的公开授权变更。

在支持硬链接、同步和原子重命名的本地 Linux 文件系统上运行。交付的父目录须存在。如果曾非正常停止，先确认没有正在处理的发行，再检查输出目录及它同名的锁文件。
