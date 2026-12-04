# 架构与数据关联

浏览器 → `fastone-monitor/intranet/server.mjs`（HTTPS、鉴权、页面组合） → SQLite 查询桥 / 个人执行端。

基础前端位于 `base/ui`，网关在启动时叠加 `intranet` 中的 UI、CSS 与功能模块。因此仅复制某个 `app.js` 不构成完整应用。

账户身份与执行身份分开：工作台 username、Linux UID、GitHub Bug 写入身份各自管理。个人执行端由本人 UID 运行；网关到执行端使用 Unix socket 和内核 peer credentials。

## 唯一数据来源

- `execution_facts.py` 统一解释远端执行证据，生成结果版本。
- `task-data.mjs` / `execution_records` 是任务状态的统一读取来源。
- `case-store.mjs` 关联 Case 定义、具体执行实例、任务、来源文件及 seed；页面不独立计算 PASS/FAIL。
- `schedule_rounds` 记录计划到执行请求的关联，`schedule_storage` 仅记录文件归档与清理状态，不复制结果判定。
- 报告和运行历史读取以上关联，日志、报告权限保持原有边界。

## 定时回归存储

每套配置分别保留最新完成轮的完整仿真目录；下一轮运行期间，上一轮暂时保留。新轮结果稳定且归档成功后才清理旧轮。结果未完整确认、执行端不可用、手动保留或关联 Bug / 基线时不清理。

每轮保留结果、版本、seed、复现命令、失败分析和关键日志。清理只针对独立运行目录的白名单子目录，不覆盖用户项目工作区。归档后的结果仍由同一份 facts 提供。普通历史入口的 90 天期限不适用于已关联的定时回归结果。

更多说明：[数据模型](../fastone-monitor/intranet/DATA_MODEL.md)、[个人环境](../fastone-monitor/intranet/ENVIRONMENT.md)。
