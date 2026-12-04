# 个人环境配置与执行端管理

入口：版本与配置 `#/config` → 个人配置。个人配置不保存作业运行快照；运行时版本、种子、最终仿真参数仍在作业详情。

## 账号与权限

- 工作台登录身份、Linux 执行身份、GitHub Bug 仓库身份分别管理。环境配置、诊断记录按工作台 owner + Linux UID 隔离。
- 首次配对沿用短时配对码、本人 login-1 终端验证、网页确认流程。Linux 身份来自 Unix socket 的内核 peer credentials，不接受网页自报用户名。
- 网页更新必须匹配登录人的当前绑定 UID；管理员也不能借此接口更新其他成员执行端。解除绑定后旧网页不能继续操作。
- Bug GitHub 令牌复用现有加密存储，不向管理员返回令牌。DV/RTL 只读检查使用本人 Fastone Git 凭据，不复用 Bug 令牌。

## 工作区与预检

- DV 路径、分区、CPU 默认参数复用 `environment_defaults`；`~` 由个人执行端展开。RTL 仍是 DV 同级 `ai_core_50p_temp`，不是新增任意 RTL 路径能力。
- `environment_checks` 缓存最近检查结果，按 owner、UID、输入工作区唯一存储。打开页面只读缓存；显式点击才做远端 Git 与工具检查。
- 检查 CGen、bach_dv/rvcore_dv cfg、关联 RTL、个人 HOME 所在文件系统剩余空间、Slurm 可访问分区、PATH 工具与许可证配置。
- Slurm 分区探测复用 `sbatch --test-only`；不提交实际作业。工具不在 agent PATH、许可证未加载，只显示待确认；不会执行项目环境脚本或占用许可证。
- Git 兼容 Fastone 1.8，只读取 HEAD/状态/远端 refs。不会 pull、fetch、checkout 或写项目配置。远端失败不阻塞本地 Case 目录；错误分类不泄漏 URL 凭据或原始 stderr。SSH 主机指纹必须已验证。
- 刷新 Case 目录调用已有后台同步及统一数据存储，不另建执行结果来源，不覆盖历史。

## 一键更新

- 网关发布白名单程序至管理员拥有的只读 `agent-<hash>` 目录；manifest 记录完整文件摘要，原子切换 `fastone-bind` 链接。
- 每位成员以自己的 Linux UID 运行常驻 `environment_manager.py`。启动命令安装的是管理服务，agent 子进程使用对应不可变版本。普通成员无需 sudo，也不共享服务账号。
- 管理服务仅接收本人及网关 UID 的 Unix socket 请求；网页仍逐次检查绑定。更新目标必须是管理员当前发布的版本，不能传任意路径/命令。
- 更新先暂停接收写请求，等待已有写请求结束（最多 180 秒），随后只切换个人 agent。校验新版本健康失败则启动旧版本。Slurm 作业和无关进程不属于被停止对象。
- 管理服务每 5 秒检查 agent 是否退出，自动恢复。旧版本保留用于回退，不自动删除。
- 管理服务本身是稳定的引导程序，不随 agent 子进程切换热替换。若未来更改管理协议，需要明确安排引导程序迁移；不能把 agent 已更新误认为旧 manager 已升级。
- 尚未配置开机自启；login-1 重启或管理服务本身退出后，需要本人执行重连命令。旧 agent 首次接入也需执行一次 `fastone-bind --reconnect --upgrade`。
- 旧 agent 没有排空接口；首次迁移应避开网页提交正在处理的时间。新 agent 的后续升级支持请求排空。不要向 manager 管理的 agent 反复手动发送终止信号来部署：它会被恢复，应使用管理 socket 的 update/restart。

## 验收范围

- 隔离发布目录与个人 HOME 下测试升级、重复请求、错误目标、UID/peer 拒绝、失败回退、文件篡改、请求排空和子进程恢复。
- 实际网关数据库副本中，以普通 member 角色登录，通过 HTTP 完成真实隔离 agent 切换；另一个未绑定成员不能访问其诊断/升级权限。测试环境禁止 sbatch/srun/scancel/cgen。
- Chrome 使用实际 UI 脚本和隔离 API 验证暗亮模式、宽窄布局、个人身份、输入草稿、更新按钮及旧版/未绑定状态。
- 不运行真实回归，不更改 DV/RTL 项目代码。许可证和 DUT 可运行性不属于这次预检的实跑结论。
