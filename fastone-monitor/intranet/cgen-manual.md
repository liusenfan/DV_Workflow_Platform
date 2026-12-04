# Bach Core CGen 使用手册

本手册依据 Fastone 上 CGen 的现有实现整理，归档于工作台数据库。不是既有设计文档的复制，也不将配置解析通过等同于仿真通过。

整理日期：2026-12-03。DV 提交：`e852d25fd2e3d5c37d38cd54ce415c14e9521def`。

核心解析器：`st/pre_sim/generator/scene_generator/scene_flow.py`，SHA-256 `4f650ac6b2e031bcdaac122297383c5a3801c2e6aa443c93617a008df67a85b7`。本版本整理时该文件无未提交改动。W5 实际创建时使用当前个人工作区的解析器，并另存其校验版本。

## 1. 从场景到仿真

Scene 描述任务、Program、TS 配置和 Router 输入。CGen 解析配置，生成程序与初始化数据，运行参考模型，发布并执行对应 DV 的 RTL 仿真。

`cgen run` 用于生成及对应的参考模型流程，不代表已完成 RTL 仿真。`cgen sim` 是单 Case 生成、发布及 RTL 仿真入口；`cgen sim_batch` 是批次入口。运行成功与否必须看实际执行阶段和终态证据，不能仅看 Slurm COMPLETED。

```bash
cgen list
cgen show ts_credit_first_use
cgen run ts_credit_first_use
cgen sim ts_credit_first_use
cgen sim_batch smoke
```

仓库原文入口：`st/pre_sim/test/README.md`，`st/pre_sim/test/SCENE_CFG.md`。命令实现：`st/pre_sim/generator/script/test_cli.py`。批次及注册配置：`st/pre_sim/test/cgen.cfg`。

## 2. 目录、定义与 Program

```text
st/pre_sim/test/<domain>/<目录>/
  scene.lst       Scene 与 Subscene 定义
  api_task.lst    可复用 Task 定义
  program/       汇编 Program
  seq/           Native Sequence
  output/        CGen 输出，不是源配置
```

常规 CLI 通过 `cgen.cfg` 的 registry 发现 Scene。W5 使用工作台已有的按文件限定单 Case 入口，无需修改共享 registry；它只运行当前选中 `scene.lst` 中的这个场景。

Program 可以使用目录限定引用，如 `ts/base/ts_min_datain.S`。CGen 在指定工作区的 program 目录中解析文件，找不到或歧义时会报错。Program 链、独立 DataIn Program、场景共享初始化及参数覆盖由当前 CGen 解析器处理。

## 3. 基础场景配置

```ini
- scene        = w5_credit_example
  description  = 单用户 DataIn 与西向 DataOut
  scene_cfg    = execution_mode=full, scene_mode=normal, credit_en=1, max_usr_num=16, task_num=2
  task.0       = unit=dte, task_type=dte_datain, start_pc=auto, pid=1, vcid=0, program=ts/base/ts_min_datain.S
  task.1       = unit=dte, task_type=dte_dataout, start_pc=auto, pid=10, vcid=0, directions=W, program=ts/base/ts_min_dataout.S
  usr_msg_cfg  = usr_num=1, msg_num=1, err_msg_num=0, usr_interleave_en=0, single_usr_datain_out_of_order_en=0
  usr_base_msg = pid=1, reissue=0, payload_size=256B, header=auto, payload=auto
```

`execution_mode` 支持 `full`、`fast_boot`、`rvcore_only`、`rvcore_dsa`、`dsa`。它决定生成和发布的执行路径，不能把只含 RVCore 的模式理解为全核 DSA 验证。

`scene_mode` 支持 `normal`、`cfg`、`self_start`、`weights_mode`。不同模式需要匹配输入消息与任务定义；选中模式不会自动补出所需的汇编操作。

`credit_en` 支持 `0`、`1`、`auto`。`max_usr_num` 支持 `1..16` 和 `auto`，对应 TS Stream 容量。实际用户数与最大 Stream 容量独立。

`task_num` 支持 0..64 或 CGen 定义的 random；W5 的显式 Task 编排会按任务行数自动生成该值。

`scene_init` 指向共享初始化 `.S`，可包含 `.sv_ctx` 和 `.seg`，不占用 TID；可执行任务指令应放在 Task Program。

`cmem_split`、`cmem_size` 可按当前工程需要配置。字段解析通过不代替后续内存布局与数据生成检查。

## 4. Task、PID 和方向

Task 的执行单元是 `dte`、`mu` 或 `vu`，定义一个 `program` 或 `seq` 后端。常用字段是 `start_pc`、`pid`、`vcid`、`task_type`、`directions`、`recv_unit`、`path_id_mutable`、`paired_dataout_tid`。

DTE 类型包含 `dte_normal`、`dte_datain`、`dte_datain_broadcast_issue`、`dte_datain_p2p_reissue`、`dte_dataout`、`dte_dataout_reissue`、`dte_dataout_reduce`。配对 TID 只适用于解析器允许的 DataIn 类型，不能任意加到所有任务。

PID 与 VCID 支持显式值或 auto，范围由解析器校验。`directions` 支持 `auto`、`NONE`、`E`、`W`、`N`、`S`、`NS` 及竖线组合，例如 `N|S|W|E`。

启用 credit 时，CGen 按实际使用的 PID 构造 Router Table。同一 PID 的显式 VCID 必须一致；多个任务对同一 PID 指定方向时合并方向位。N、S 是不同物理方向，但共享 NS credit 资源池。

`recv_unit` 必须匹配执行模式。`rvcore_only` 要求 core，`dsa` 要求 dsa。Task 的 `credit_en` 已弃用，应配置 `scene_cfg.credit_en`。

独立 DataIn 使用 `datain_task`，可在 W5 高级字段中加入，例如：

```ini
datain_task = unit=dte, start_pc=auto, pid=1, program=ts/base/ts_min_datain.S
```

独立 DataIn 的用途和 Program 必须与场景模式匹配。场景校验会检查任务依赖、P2P 配对和模式约束。

## 5. Router 用户消息

`usr_msg_cfg` 定义 `usr_num`、`msg_num`、`err_msg_num`、`usr_interleave_en`、`single_usr_datain_out_of_order_en`、`msg_flit_arb`、`flit_delay_mode`。`usr_base_msg` 定义公共 PID、reissue、payload_size、header、payload 等。

Flit 仲裁支持 `auto`、`packet_atomic`、`round_robin`、`vc_greedy`、`random`；Flit 延迟支持 `range`、`zero`、`short`、`long`、`mixed`。消息还可显式配置 UID、trigger_ch、trigger_gid、p2p_skip 以及 launch/trigger/packet_delay_cycles。W5 提供这些选项，并由 CGen 检查范围。

`err_msg_num=0` 表示明确不生成错误包。省略或 auto 会按 seed 随机错误包数量，不能当作固定 0。W5 默认示例显式填 0。

可用 `usr_msg.0` 覆盖指定消息模板，用 `usr.0.msg.0` 覆盖指定用户的一条消息。编号和输入数量必须一致，创建时由 CGen 检查。

## 6. 参数与高级配置

`scene.params` 配置场景参数；`task.0.params`、`task.0.program.params` 等配置任务或 Program 参数。参数值和 Program 中声明的变量应对应。

```ini
scene.params = src_addr=0x84000000
task.0.params = payload_bytes=256
tb_event_cfg = debug_event=trace, trace_event=dte_done+mu_core_done
```

这些片段说明语法，不表示任意 Program 都声明了这些参数。实例约束和支持范围以选中的 Program 及解析器为准。

TB Trace、异常注入和处理要求实际平台支持相应事件；声明事件本身不会自动制造错误。带平台事件的场景发布到不支持的 DV 环境时可能在发布阶段失败。

CGen 另有 Subscene 继承、api_task 引用、Native Sequence、Program 内约束随机与数据初始化等能力。首版 W5 图形编辑器面向一个显式 Task / Program 基础场景，支持高级字段；不提供汇编编辑、Subscene 树编辑或 Native Sequence 文件上传。使用现有 Program 时，其逻辑不会被网页修改。

## 7. W5 操作与数据保存

在「版本与配置 → 环境配置」绑定本人 Fastone 账号。W5 从该账号的工作区读取候选 Program 和 CGen 能力，使用环境配置中的分区与核数。

选择执行模式、TS 场景模式、任务、Program 与输入消息，检查 `scene.lst` 预览，点击「校验并创建场景」。工作台调用真实 `load_scenes`、`resolve_concrete` 和 Router Table 构建逻辑做结构、依赖及方向/VCID 一致性检查，以校验 seed 1 固化本次校验。仿真生成时仍使用 CGen 的实际运行 seed，二者不可混淆。

创建结果包括配置 JSON、场景源码、解析器摘要、创建人和时间，存入工作台 SQLite 数据库。场景版本不可原地覆盖；「载入配置」修改后会生成新版本。

生成文件保存在本人工作区 `st/pre_sim/test/w5/u<Linux UID>/s<场景编号>/scene.lst`。这是新建场景源文件，不修改现有测试用例或 CGen 实现。

点击「启动此场景仿真」或列表中的「运行」，提交真实 Slurm 单 Case 作业。请求编号会保存，网络故障重试同一请求不会重复申请一笔作业。点击作业号进入已有作业详情，看实际阶段、日志、诊断和最终结果。

W5 每 10 秒刷新记录。Slurm 排队、CGen 解析成功、REF 通过和 DUT PASS 是不同状态。只有运行证据确认通过时才显示 PASS。任务与日志权限沿用工作台原有规则。

## 8. 排错

创建阶段失败：查看错误中的字段、Task 或 Program 路径。修正后重新创建版本；此时没有提交 RTL 仿真。

执行端未绑定或版本过旧：到环境配置绑定或重启个人执行端。工作台不会借用管理员身份代跑。

提交后排队：查看真实 Slurm 状态与排队原因。运行中失败：打开对应作业详情，查看 CGen、REF、编译或 DUT 阶段的首错与证据。没有 DUT 启动证据的失败不能归为 DUT 仿真失败。

源码被修改：重新运行前会重新生成并比对已保存的场景版本；排队期间文件改变，原有单 Case 运行器会拒绝使用不一致的定义。依赖 Program 和 RTL 的实际版本记录沿用作业快照与报告。
