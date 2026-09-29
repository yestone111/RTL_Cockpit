对，就这么定：**SpecLens 作为 RTLCockpit 的一个“增强开关”模块接入，不是核心依赖。**

下面把这部分补成 **RTLCockpit v1.1 增补：增强模块开关设计**，可以直接并入之前的设计指导文档。

---

## 1. 定位

| 层级                | 内容                                    | 是否默认加载 |
| ----------------- | ------------------------------------- | ------ |
| **RTLCockpit 核心** | Monaco、框图、时钟树、进度条、工期倒推、吐槽专区           | 是      |
| **增强模块**          | SpecLens（spec → RTL）、Token Stats、后续其他 | 否，按需开启 |

增强模块可以**注册在 DSH 里**，但通过开关控制是否真正执行。关闭时不是卸载，而是**拦截执行并返回提示**，这样开关切换零延迟、无需重启。

---

## 2. 状态模型

每个增强模块有独立开关：

```typescript
interface EnhancementState {
  speclens: boolean
  tokenStats: boolean
  // 后续可扩展
}
```

- 默认全部 `false`。
- 按 **workspace 持久化**，不同项目可以有不同的增强组合。
- 状态以**插件返回的 `active` 字段为准**，UI 不自己维护一份。
- 切换方式三种等价：
  - UI 点击指示灯
  - 命令 `speclens on` / `speclens off`
  - 语音唤醒

---

## 3. 加载方式：同一 patch，内部开关拦截

推荐统一 patch 加载，插件内部读 `config.enabled` 决定是否生效：

```yaml
# rtlcockpit-patch.yml
- insert:
    - id: rtlcockpit
      name: '@your-scope/dsh-rtlcockpit'
      config:
        deepseekEndpoint: '...'
        defaultSimBackend: 'icarus'

    - id: rtlcockpit-speclens
      name: '@your-scope/dsh-rtlcockpit-speclens'
      config:
        enabled: false
        glmEndpoint: 'http://<公司推理机地址>/v1'
        glmModel: 'glm-5.3'
        questaPath: 'C:/questa_sim/win64'
        maxSimCycles: 10000

    - id: dsh-token-stats
      name: 'dsh-token-stats'
      config:
        enabled: true
```

用 `dsh --dump-config` 确认三个条目都在。看不到 `rtlcockpit-speclens` 时，先查路径和 YAML 缩进。

**为什么用“加载但拦截”而不是“按需加载”：**

- DSH 热重载可能不稳定，动态注册/注销工具风险高。
- 工具始终在列表里，模型能看到，但调用被拒并返回明确提示。
- `on` / `off` 只翻转布尔值，瞬时生效。

---

## 4. 工具命名空间与边界

平台只暴露少量顶层工具：

| 工具                  | 职责                 |
| ------------------- | ------------------ |
| `rtlcockpit_run`    | 平台主入口              |
| `rtlcockpit_status` | 返回各增强模块的 active 状态 |
| `speclens_run`      | SpecLens 唯一顶层入口    |

SpecLens 的子工具（`sim_runner`、`driver_generator`、`trace_clusterer`、`verilog_generator` 等）**不注册为全局工具**，作为 `speclens_run` 内部普通函数或私有工具。

这符合 SpecLens 的**确定性编排原则**：Stage 循环由普通代码控制，模型只调一次 `speclens_run`。

**接口边界强制不能丢**：

- `winner_selector` / `constraint_deriver` 输入里绝不能出现 Verilog 代码。
- 熵计算和聚类保持纯函数，不交给 LLM。

---

## 5. UI：增强开关区

在 RTLCockpit 状态栏增加一组指示灯：

```text
┌─────────────────────────────────────┐
│  🟢 RTLCockpit   ⚫ SpecLens   🟢 TokenStats   🎤  │
│  已开启          已关闭         已开启              │
└─────────────────────────────────────┘
```

- 🟢 绿色常亮 + 微弱呼吸光晕 = 已开启。
- ⚫ 灰色熄灭 = 已关闭。
- 点击切换，200ms 渐变过渡，不闪烁、不弹跳。
- 悬停 tooltip 显示当前状态和背景模型。
- 状态从 `rtlcockpit_status` 同步，不自己维护。

---

## 6. 数据打通

SpecLens 的输出喂给 RTLCockpit 核心模块：

| SpecLens 输出     | RTLCockpit 消费方 |
| --------------- | -------------- |
| 生成的 Verilog     | 模块层次索引 → 框图    |
| 仿真 trace / 覆盖率  | 仿真进度条          |
| 约束接受/拒绝记录       | 工期倒推的速率校准      |
| Stage 迭代次数、失败历史 | 吐槽专区连贯记忆       |
| pass@1、约束接受率    | 工程健康度指标        |

吐槽专区特别受益：

> “这个约束本 AI 提了三次才被接受，老板你是不是在刁难我 (╯°□°）╯︵ ┻━┻”

Token Stats 也可以接进来：

> “本 AI 今天烧了老板 200 万 token，鸡腿呢？”

---

## 7. 模型与仿真后端

平台做统一抽象，增强模块不各自造轮子：

| 能力  | 平台核心               | SpecLens 增强  |
| --- | ------------------ | ------------ |
| LLM | DeepSeek           | GLM 5.3      |
| 仿真  | Icarus / Verilator | QuestaSim 优先 |

统一接口：

```typescript
interface SimBackend {
  run(driver: string, dut: string, options): Promise<SimResult>
}
```

- `IcarusBackend`
- `VerilatorBackend`
- `QuestaBackend`

SpecLens 调用平台的仿真服务，进度条直接消费同一份数据。

---

## 8. 验收标准

- 关闭 SpecLens 时，调用 `speclens_run` 返回提示，不执行仿真、不调 GLM。
- 开启后，Stage I → II → III 正常跑通。
- 重启 DSH / 工作台后，增强开关状态按 workspace 恢复。
- Token Stats 可独立开关，不影响 SpecLens。
- 所有增强模块的状态以插件返回的 `active` 字段为准。
- `dsh --dump-config` 能看到 `rtlcockpit`、`rtlcockpit-speclens`、`dsh-token-stats`。

---

## 9. 下一步

1. 把这份增补并入《RTLCockpit 设计指导文档》，版本标为 **v1.1**。
2. 先实现增强开关骨架：`rtlcockpit_status`、UI 指示灯、状态持久化。
3. SpecLens 先以“关闭但可见”的方式加载，确认拦截逻辑正常。
4. 再接 SpecLens 的 Stage I 冒烟测试。
5. Token Stats 作为第二个增强模块验证扩展性。

这样 RTLCockpit 核心保持干净，SpecLens 和 Token Stats 都是可插拔的增强开关，后续加 VCS、Vivado、多用户吐槽互动也走同一套机制。
