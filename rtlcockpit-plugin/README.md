# RTLCockpit（DSH 插件）

面向 RTL 工程师的**可视化协同编程驾驶舱**，以 DeepSeek Harness 插件形式运行。

## 功能

- Verilog / SystemVerilog / VHDL 三语言编辑器（Monaco）
- 模块实例化框图（D3：矩形 = 子模块，平行四边形 = 模块内纯逻辑）
- 时钟域 / 复位域三级确定性分析
- 模块详情：功能描述、时钟域、复杂度、内部逻辑、信号清单
- AI Vibe Coding 对话，代码修改带红绿 diff 预览与同意/不同意审核
- 一键仿真实跑（Icarus / Verilator / QuestaSim）
- 代码进度、工期倒排、人格化吐槽弹幕

## 模型策略

RTLCockpit **不保存任何模型端点或 API Key**，始终通过 `dsh --profile rtl`
调用 DSH 当前配置的模型。首次使用需准备一次性 profile：

```bash
dsh --profile rtl --from-default-profile headless
dsh plugin --profile rtl add @volcengine/ark-plan-api   # 按实际 provider 替换
```

## 安装到 DSH profile

```bash
dsh plugin --profile web add <本目录绝对路径>
```

安装后重启 / 刷新 DSH Web，界面右下角出现 🧭 启动按钮。

## 仿真器（可选）

- Ubuntu：`sudo apt install iverilog`
- 无 sudo 时可用 `apt download iverilog` 解包到 `~/.local/iverilog/usr`
- 无仿真器不影响编辑、框图与 AI 功能。
