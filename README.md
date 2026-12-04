# 通信台架离线更新台账

试制班组可以核查一份合成配置的签名、为台架排定小范围试启、复核现场回证，再决定是否扩面。材料均为无实际用途的合成字节和摘要。所有命令在受信工作站执行，名册里的操作人代号由工作站管理，数据库与独立归档由本地账号权限保护。台账只记录合成台架的办理决定，不连接或控制设备。

## 运行

使用 Node.js 22.23.4，项目只使用 Node 自带的 SQLite 与密码组件。

    node cli/bench.mjs --help
    npm run acceptance
    npm run acceptance:reports
    npm test
    npm run build

命令指定本地 SQLite 文件。数据文件是 UTF-8 JSON，文件参数用一个短横线时从标准输入读取。时间应使用包含毫秒的 UTC 文本。成功返回 JSON 到标准输出。拒绝办理时在标准错误输出 JSON，并用退出码 1。独立检查发现状态异常时用退出码 2。

## 从收录到扩面

1. 管理员用 init 建立名册，包括台架族安全阈值、班组并行上限与人员职责。用 register-key 登记签名用途、台架族、公钥和有效窗口。供应、检验和台架签名采用独立凭据。现场管理员用 enroll-station 登记台架。
2. 管理员用 accept-release 同时提交供应方签名清单和另一把密钥签过的独立检验证。清单列出每个条目的名称、字节数和摘要。证据签名使用规范 JSON，并绑定文档用途与版本。可参考 examples/fixture.mjs 里的合成来件。
3. 维护人员用 submit-plan 指定目标台架、试点、通过条件以及窗口。独立批准人用 approve-plan 确认系统返回的确定范围指纹。未通过扩面审核时，只有批准的试点可预装。stage 对照清单检查实际条目，并预留非当前槽位。activate 将本次试启和原预装绑定。
4. 现场人用 observe 提交三种带签名的回证。分别记录配置归属与隔离、时延和丢失率。回证按各自现场时间收录且绑定本次启动标识。到达截止时刻须停止收录。全部通过后，独立批准人用 confirm 确认并提高版本下限。达到试点条件后用 expand-plan 办理扩面。
5. 观测失败会取消当次试启。扩面后发生观测失败，工作单停止接受后续作业，其他尚未完成的预装或试启回到安全状态。班组也可使用 stop-trial、cancel-plan 和 sweep 收尾。超时仍占用的现场位置在 sweep 实际处理后释放。

## 分项检验报告与组合核准

隔离、格式与启动质量在实际合成测试中由不同单位承担。除第 2 节的整份检验证（`accept-release`，一把检验密钥签全三项）外，台账支持多份各自签名的分项报告，由规则引擎判断哪几份共同支持当前清单。端到端样例见 `examples/inspection-acceptance.mjs`（`npm run acceptance:reports`），覆盖两族范围、双项资质、回避冲突、撤回、重新签发与旧工作单依据保留。

1. 管理员用 `register-rule`（请求号即规则代号）登记已核准检验规则：`families` 逐项给出该族要求覆盖的 `items`（`isolation`、`format`、`startup` 的子集）与 `conflicts` 回避对（如 `[['isolation','startup'],['format','startup']]`）。规则只描述覆盖与回避关系，不替代签名核验。
2. 管理员用 `grant-inspection`（请求号即核准代号）为独立检验方的 `inspector` 密钥核准 `items`（可含两项）、`families`（可跨多个台架族）、`person`（检测人代号，绑定后报告署名必须一致）、`party`（单位）与 `starts/ends` 有效窗口；窗口与密钥窗口同样最长 180 天。`withdraw-grant` 可撤回核准。
3. 管理员用 `register-manifest` 只收录供应方签名的确切清单（与 `accept-release` 的清单部分同构），版本以 `mode:'itemized'` 登记，尚无检验结论，不能被工作单引用。
4. 检验单位用自己的密钥对分项报告签名，管理员以 `submit-report` 收录 `{kind:'submit-report', report: 信封}`。报告正文必须含：报告代号 `id`、确切清单 `manifest` 与摘要 `digest`、规程 `protocol:{id,version}`、签署时间 `signedAt`、检测人 `inspector`、`items:[{check,passed,detail|record|metrics}]` 与备注。服务端核对签名域 `inspector`、密钥与核准窗口、核准项/族、清单摘要绑定、族阈值、报告编号去重，以及检验密钥与供应方密钥指纹不同。
5. 审核/批准人用查询 `evaluate-inspection`（参数 `{release, rule?, reports?}`）取得确定性核算：必需项覆盖、每个回避对是否由不同签名来源（密钥与检测人均不同）见证、规范组合 `chosen` 与绑定全部报告正文的 `fingerprint`。未齐项返回 `coverage_missing`，覆盖齐全但回避不满足返回 `recusal_conflict`。
6. 具备 `controller` 职责且属于该族班组的独立批准人用 `certify-release` 提交 `{kind:'certify-release', release, fingerprint, note, rule?, reports?}`；人员须独立于清单收录管理员和组合中的检测来源，指纹不符拒绝。签发后版本才 `eligible`，`submit-plan`/`approve-plan`/`stage`/`activate` 的既有门禁全部生效。每次签发记入 `release.certifications` 历史。
7. 管理员用 `withdraw-report` 撤回关键报告（`withdraw-grant` 撤回核准）。若当前签发组合依赖该材料，原签发标记 `invalidated` 并清空当前依据；随后复用既有影响核算：冻结引用该版本的工作单，预装台架取消候选、试启台架回退到可信旧槽位，无槽位则阻塞。回答给出 `invalidated` 与 `alternative`（剩余材料是否已能组成合规组合），`preview-impact` 的 `target` 新增 `report`、`grant` 可先行演练。
8. 存在另一组合格材料时，独立批准人再次 `evaluate-inspection` 并 `certify-release` 即完成重新签发（回答 `reissued:true`）。已冻结旧工作单的 `approval`/`freeze` 与旧签发记录不改写；旧台架槽位的 `slot-custody`、`trial-proof` 与 `as-of` 历史档案仍可复验原批准依据。新工作单可凭新签发另行立项办理。
9. 审计查询新增 `inspection-dossier`（完整档案：供应方与全部报告的签名复验、核准摘要、核算结果、签发历史、当前可用性；`release-evidence` 对分项版本自动转此视图）、`inspection-rules`、`inspection-grants`、`inspection-reports`（支持 `release/key/grant/withdrawn` 过滤与分页）。常用别名视图 `report-dossier`、`evaluate`、`inspector-grants`、`report-list`、`reports` 与办理别名 `register-inspection-rule`、`register-inspector`、`register-release`、`accept-report`、`approve-release`、`reissue-release`、`withdraw-inspection`、`withdraw-qualification` 路由到同一套规则。`audit`/`inspect`/`rebuild` 与归档恢复覆盖新集合。

## 隔离与证据

- 管理员能用 withdraw-key 撤回签名资格，或用 quarantine-release 隔离版本。preview-impact 可先查看对工作单和启动槽位的影响。签名资格自然到期时，窗口内已合法收录的供应与检验证继续提供历史签名依据。主动撤信会影响先前签发的相关版本。
- 已确认的旧槽位可作为合格的恢复位置。没有可信槽位时将台架标为阻塞。recover-factory 以独立凭据记载工厂恢复，仍保留原先已确认的版本下限。台架签名资格失效后可由批准人按 rebind-station 办理换钥。
- 批准人使用 isolate-station 暂停单台台架办理更新。另一名批准人使用 clear-station 解除暂停，需要带当前设备签名、暂停记录和可信槽位的现场凭据。
- 查询文档包含 view 与 args。可查询 station、plan、plans、eligibility、pool-load、station-isolations、release-evidence、inspection-dossier、evaluate-inspection、inspection-rules、inspection-grants、inspection-reports、slot-custody、trial-proof 与 preview-impact。带分页的结果用 after 与 limit 读取。审计人员通过 release-evidence、inspection-dossier、trial-proof 和 slot-custody 分别核对收录签名、分项组合与签发历史、现场回证以及槽位的原批准来路。历史上确实收到的证据得到保留，现时可用性单独核查。
- audit 会核对原流水及派生状态，rebuild 可依据原流水修复派生状态，inspect 检查业务关联。独立保存 audit 返回的 seq 和 hash，作为 export / restore 的可信检查点。as-of 可按较早流水位置查询当时的状态。相同人员以原请求号与原材料重试会得到原办理结果。
