---
sidebar_position: 1
title: tla_dist 插件化重构：ascend-catccos 独立包
---

# tla_dist 插件化重构：ascend-catccos 独立包

> 本文是一份跨仓重构设计方案：把 CATCCOS 的 `tla_dist` 从"fork 式融合"上游 Catlass DSL，改造为可插拔的契约式插件，并构建独立的 `ascend-catccos` 包。

## 背景

`python/tla_dist_dsl` 目前是**"fork 式融合"**上游 `catlass` DSL，而非可插拔扩展：

- **构建期**用 `add_subdirectory` 把上游整个 MLIR 工程编进 CATCCOS 自己的 CMake 工程，导致重编了一份 MLIR/LLVM。
- **运行期**用 monkey-patch 替换上游 `catlass.execution` 的 5 个私有函数。
- **编译期**靠子进程交换 MLIR 文本，规避双 MLIR 镜像冲突。
- **import 期**用 `_PinnedCatlassFinder` 劫持 `catlass` 解析到源码树。
- **device bitcode** 在 CMake 期编译并链接，与上游运行时 JIT 模式不一致。

每一处"依赖 tla_dsl"几乎都依赖上游私有实现细节或复制其代码，因此上游任何重构都会静默 break，且无法作为独立包分发。

**目标**：把 tla_dist 改成"契约式插件"，构建独立 wheel 包 `ascend-catccos`，**唯一 import 入口为 `catccos.tla_dist`**（不提供 `catlass.tla.dist` 别名，因此无需命名空间合并）；上游接受"最小放开"改造；编译 Pass 改成动态库形式（dist 通过共享库直接调用上游非-dist 的 pass function）；device bitcode 迁移到上游的 JIT 模式。两项目"绿色协同"——上游可独立演进，dist 作为插件跟随。

## 已确认的技术选型

1. **Pass 动态库边界 = 方案 A**：上游导出 pass provider 共享库，dist 动态链接它。**不是**上游 dlopen dist 插件，也不是双向对称。
2. **bitcode = 全 JIT**：dist 的 `shmem.cpp` 也作为 stub 进 wheel，运行时用用户 ccec 编译 + 缓存。
3. **上游改造 = 最小放开**：安装内部头 + 导出共享库 + **pipeline 命名 stage 列表** + 稳定 ABI 版本，不引入完整插件注册表。
4. **dist 入口 = 仅 `catccos.tla_dist`**：不提供 `catlass.tla.dist` 别名。

## 核心技术约束

- **MLIR 单镜像**：MLIR 的 `TypeID` / `PassRegistry` / `DialectRegistry` 基于进程全局态或 C++ RTTI。dist 的 pass 与上游 pass 必须共享同一份 MLIR 运行时。上游 bridge 已通过 `DT_NEEDED` **`CatlassAggregateCAPI`** 共享一份镜像，而该聚合 `.so` 里已 whole-archive 了 `TlaPasses` / `TlaCompilePipeline` / NPUIR `.a`。**若 dist 再静态链一份 MLIR，进程内会出现两份镜像而崩溃**。因此方案是：把这份已有聚合 `.so` 提升为对外 provider，让 `TlaCompile` 与 dist 也动态链它。
- **dist pass 用上游 C++ 内部 API**：dist 的 pass 直接依赖一批上游 C++ 内部符号（`::tla::TensorDescriptor`、`descriptorFromTensorDescOp`、`getOrCreateRuntimeCall`、`getTlaIndexTreeLeaves`、`castMemrefToType`、`getDynamicStridedMemrefType`、`getOrMaterializeDescriptorBaseMemref`、`LayoutTag`，以及 `hacc::*` / `hivm::*` / `memref::*` 等）和内部头。**纯 C ABI 不可行**（C 边界传不了 `TensorDescriptor`）——共享库必须导出这些 C++ 符号，上游必须安装这些内部头。
- **`PassesInternal.h` 是 `lib/` 私有头**：dist 的管线还 include 了上游 `lib/Passes/PassesInternal.h`（非 `include/` 树），该头声明了 5 个**未**出现在 `include/Passes.h` 的工厂（`createTlaVectorRegionSimdPass/SimtPass`、`createTlaUnalignUregPass`、`createTlaLowerMutexToStdPass`、`createTlaLowerAVEToRegbaseIntrinsPass`）。"最小放开"必须把这 5 个工厂正式并入 `include/Passes.h` 并安装 `PassesInternal.h`。
- **上游 install 现状缺口**：上游只安装 bc stubs + catlass 头 + `_tla_type_bridge_native*.so`，**不安装 MLIR C++ 内部头，也不安装编译器共享库**。
- **上游 bitcode 已是 JIT**：bc stubs 进 wheel，`import catlass` 时 `bc_compile.py` 的 `autobuild_on_import()` 用用户 ccec 编译并缓存；模板名硬编码 `meta_op.{core}{suffix}.{arch}.bc`。
- **NPUIR 仅静态 `.a`**：AscendNPU-IR 不提供共享库。但它的 `.a` 已烘焙进上游聚合 `.so`，dist 只需 `DT_NEEDED` 它，NPUIR 全程静态零改动。
- **包名不一致需统一**：上游 `pyproject.toml` 的 project name 是 `ascend-catlass`，而 dist 依赖的是 `ascend-catlass-dsl`，重构时须统一。

## 目标架构

```mermaid
flowchart TD
  subgraph Upstream["ascend-catlass（上游）"]
    AGG["libCatlassAggregateCAPI.so<br/>TLA passes + MLIR + NPUIR（单镜像 provider）"]
    HDR["catlass/include/**（内部头 + tblgen 生成头）"]
    BRIDGE["_tla_type_bridge_native.so"]
    TLC["TlaCompile"]
  end
  subgraph Dist["ascend-catccos（插件）"]
    PASSES["tla_dist_passes.so"]
    PY["catccos.tla_dist"]
  end
  BRIDGE -->|DT_NEEDED| AGG
  TLC -->|DT_NEEDED| AGG
  PASSES -->|DT_NEEDED| AGG
  PY --> PASSES
  PY --> BRIDGE
  HDR -.->|编译期 include| PASSES
```

## 一、上游改造清单（最小放开）

### 1.1 复用已有的聚合共享镜像（核心）

**关键认识**：TLA 不拥有 MLIR。上游已有 `libCatlassAggregateCAPI.so`，它 `--whole-archive` 了 `TlaPasses` + `TlaCompilePipeline`，并把 NPUIR 的 `.a` 也链了进去——**它本身就是"TLA 连同其所需 MLIR 的共享镜像"**，而且已经在 wheel 内（`_tla_type_bridge_native` 通过 `DT_NEEDED` 加载它，install 到 `catlass/_mlir/_mlir_libs/`）。因此：

- **NPUIR 无需提供共享库**：NPUIR 的静态 `.a` 已烘焙进这个 `.so`。
- **不新建 provider 目标**，只把已有聚合 `.so` "提升"为对外 provider：使 `TlaCompile` 与 dist 都动态链它，进程内只有一份镜像。
- **导出面 = TLA + 它拉进来的 MLIR 子集**（不是"纯 TLA"）：dist 的 pass 源码直接构造 `mlir::Type`、用 `PatternRewriter`、调 `memref::*`，故 MLIR C++ 符号也必须可见。
- 具体动作（全在上游、不碰 NPUIR）：确认 `.dynsym` 含所需符号（Release 的 `-s` 不得剥掉）；用 version script 限定导出面；`SOVERSION` 由上游版本派生，RPATH = `$ORIGIN`；install 到 `catlass/lib/` 并生成 `CatlassTlaDslConfig.cmake`（namespace `Tla::`）；改造 `TlaCompile` 动态链它。
- **第一道门禁**：`nm -D --defined-only <so> | grep -E 'createTlaLowerFuncPass|_ZN4mlir'` 必须命中。

### 1.2 安装内部头 + 生成头（放开接口）

安装到 `catlass/include/`：

- `include/**`（`Passes.h`、`Passes/*.h`、`Dialect/Tla/IR/*.h`、`Tools/CompilePipeline.h` 等）。
- **`lib/Passes/PassesInternal.h`**（dist 已 include 的私有头）。
- **补齐 `include/Passes.h`**：把 `PassesInternal.h` 中 dist 需要的 5 个工厂正式声明进去。
- **tblgen 生成头**：`tblgen/tla/*.h.inc` → `catlass/include/tblgen/tla/`（内部头依赖它们，这是当前最易被忽略的缺口）。
- 用独立 install component（如 `catlass_dev_headers`）承载，避免污染运行期 wheel。

### 1.3 Pipeline 复用：命名 stage 列表（不是纯插入锚点）

原设想的"纯插入锚点"**不足以表达 dist 的真实管线**。dist 并非只"插入" pass——它**重排**了一个上游 pass：上游把 `createTlaLowerFlagBarrierToHivmPass` 放在 `lower-block-idx` 之后，dist 却把它提前到 `PrepareCommFlags` 之后、`lower-scalar-access` 之前。纯插入无法表达"移动"，故改用**命名 stage 列表**：上游拥有 stage 集合与默认顺序，dist 用同一批 stage 重新编排。

```cpp
namespace tla {

// 命名 stage：上游默认顺序的构建块，dist 可复用/重排
enum class TlaPipelineStage {
  ValidateComm,     // dist 专用（上游默认 no-op 占位）
  LowerFunc, InsertAutoMutex, LowerExternCall,
  LowerShmemPtr,    // dist 专用（上游 no-op）
  LowerPtr, SplitMixedFunc, UnalignUreg, LowerTensorDesc,
  PrepareCommFlags, // dist 专用（上游 no-op）
  FlagBarrierToHivm,
  LowerComm,        // dist 专用（上游 no-op）
  LowerScalarAccess, VectorRegionSimt, VectorRegionSimd, CubeRegion,
  FinalizeMemref, LowerDebugPrint, LowerScalarOps, LowerBlockIdx,
  MutexToStd, PrologueEpilogue, LowerProfiling, CSE,
  CombineAVE, HIVMDecompose, HIVMToStandard, HIVMAVEToStandard, ExpandStridedMetadata,
  AVEToRegbaseIntrins, ConvertSCFToCF,
};

// 把一个 stage 的 pass（含 nest/options）追加到 pm；dist 复用上游实现
void addTlaPipelineStage(mlir::OpPassManager& pm, TlaPipelineStage stage);

// dist 为"plugin-only stage"注册其 pass 体（上游对这些 stage 无实现）
using TlaStageHandler = std::function<void(mlir::OpPassManager&)>;
void registerTlaPipelineStageHandler(TlaPipelineStage stage, TlaStageHandler handler);
void clearTlaPipelineStageHandlers();

// dist 注册"有序 stage 序列"以整体替换默认管线（空则用默认）
void registerTlaPipelineOverride(std::vector<TlaPipelineStage> stages);
void clearTlaPipelineOverride();

} // namespace tla
```

- `buildTlaPipeline` 默认：按现有顺序遍历 `defaultTlaPipelineStages()`（不含 dist-only stage），**行为与今天逐字节一致**。
- `addTlaPipelineStage` 对 dist-only stage 分派到已注册的 `TlaStageHandler`（未注册则 no-op）。
- dist 启动时做两件事：① 为 dist-only stage 注册 handler 提供自身 pass 体；② `registerTlaPipelineOverride({...完整序列...})`。随后 `buildTlaDistPipeline` = 注册 → 交给上游 `buildTlaPipeline`，**不再复制 25 行上游主体**。

### 1.4 ABI 版本门禁（最小，非 C ABI 搬运）

用户诉求是"dist 通过动态库**直接调用非 dist 的 pass function**"——即 dist 在 C++ 层**直接调用**上游 `::tla::createTlaXxxPass()` 等，**不是**走一层 C ABI/JSON 编组。单镜像 provider 已使这种直接 C++ 调用安全且最省，故只新增一个极小的 ABI 门禁符号：

```c
#define CATLASS_TLA_COMPILER_ABI_VERSION 1u
// 返回 provider 的 ABI 版本；dist 加载后比对，不符即报错退出。
extern "C" unsigned catlass_tla_compiler_abi_version(void);
```

- dist 启动时读取该符号，与自身编译期常量比对；不符**快速失败**，避免跨版本静默错链。
- C++ 内部符号同镜像直接调用，无编组。
- 导出面用 version script 限定：`catlass_tla_compiler_abi_version`、`_ZN3tla*`、`_ZN5mlir*`、`_ZN4hivm*`、`_ZN8hivmave*`、`_ZN4hacc*`，`local: *` 兜底。

### 1.5 bitcode provider 钩子（供 dist 注入 shmem stub）

在 `bc_compile.py` 增加插件注册表：

```python
_BC_PROVIDERS: list[BCProvider] = []   # BCProvider: extra_stubs()->list[Path],
                                        #             link_into(kind, base_bc)->Path|None,
                                        #             cache_identity()->str

def register_bc_provider(provider: BCProvider) -> None: ...
```

- `get_bc_paths()` 与 `_resolve_hivm_template_bitcode` 的**最终返回**改为：先让各 provider 对 base 模板做 `link_into`（dist 用 `llvm-link base shmem.aiv.c310.bc`），无 provider 时行为不变。
- `compute_cache_key()` 纳入 `provider.cache_identity()`，保证 dist stub 变更使缓存失效。

### 1.6 Python 扩展点（替换 monkey-patch）

新增上游模块 `catlass/plugins.py`：

```python
@dataclass(frozen=True)
class TlaCompilerPlugin:                     # 全部字段可选，None = 沿用上游默认
    name: str
    lower: Callable[..., Any] | None = None                    # 对应 _run_tla_lowering_to_mlir
    bridge_extension: Callable[[], Path | None] | None = None  # 对应 resolve_bridge_extension_path
    resolve_bitcode: Callable[..., str] | None = None          # 对应 _resolve_hivm_template_bitcode
    stamp_hivmc_input: Callable[..., tuple[Path, str | None]] | None = None  # 对应 _create_stamped_hivmc_input
    cache_key_extra: Callable[[dict], None] | None = None      # 对应 _cache_key

def register_tla_compiler_plugin(plugin: TlaCompilerPlugin) -> None: ...
def active_tla_compiler_plugin() -> TlaCompilerPlugin | None: ...
```

- `execution.py` 的 5 个调用点改为"先问 active plugin，返回 `None` 则走默认"。
- `catlass.tla.PASSES`（现返回 `()`）改为返回 active plugin 注册的 pass 名。
- **dist 不再 patch**，改为在 `catccos/__init__` import 时 `register_tla_compiler_plugin(_CatccosPlugin())`。

## 二、dist 改造清单

### 2.1 构建：`add_subdirectory` → `find_package`

- 删除 `add_subdirectory(upstream)`。
- 上游新增 `CatlassTlaDslConfig.cmake`（install 时生成），导出导入目标 `Tla::Compiler`（→ 聚合 `.so`）+ `TLA_COMPILER_INCLUDE_DIRS`。
- dist 顶层：`find_package(CatlassTlaDsl CONFIG REQUIRED)`，用 `Tla::Compiler` 替换所有 `TlaPasses` / `TlaCompilePipeline` 引用。
- 删除对 AscendNPU-IR / upstream tblgen 的重复解析（改由 config 提供 `MLIR_DIR` / `LLVM_DIR`）。

### 2.2 dist pass 库

- `TlaDistPasses` 由 STATIC 改 **SHARED**（`OUTPUT_NAME tla_dist_passes`，RPATH `$ORIGIN`），链接 `Tla::Compiler`；include 私有目录指向 `TLA_COMPILER_INCLUDE_DIRS`。
- `buildTlaDistPipeline` 改为**构造有序 stage 序列 → `registerTlaPipelineOverride(...)` → 交给上游 `buildTlaPipeline`**；删除复制来的上游 25 行主体。
- dist pass 库**不含任何静态 MLIR**，全部符号来自 provider——保证单镜像。

### 2.3 编译路径：子进程 → 进程内

- 主路径改为**进程内**调用 provider（单镜像后，上游 `lower_to_mlir` capsule bridge 可直接跑 dist 注入的 stage）；`lower_tlair_to_mlir_cli` 降级为**回退路径**。
- `TlaDistCompile` 可执行文件保留（供 lit/调试/回退），但 Python 默认走进程内。
- **实现机制**：dist 的 4 个 pass 编入 `tla_dist_passes.so`，经 `register_tla_compiler_plugin` + `registerTlaPipelineOverride` 让上游 `lower_to_mlir` 在**同一进程、同一镜像**内跑 dist 管线。

### 2.4 Python：patch → 注册扩展

`compiler.py` 的 `_catccos_execution_hooks()` 删除；改为模块 import 时 `register_tla_compiler_plugin(_CatccosPlugin())`，方法体即原 5 个闭包。`CompileCallable` 保留，但不再包 `with _catccos_execution_hooks()`。

### 2.5 Pass 动态库 ABI：只有一层（C++ 同镜像直接调用）

dist 在 C++ 层**直接调用** provider 导出的上游符号，**无 C ABI 编组**：

| 内容 | 机制 | 稳定性 |
| --- | --- | --- |
| `::tla::createTlaXxxPass()` 工厂、`TensorDescriptor` / `decodeTensorTypeInfo` / `getOrCreateRuntimeCall` / `castValueToI64` / `castMemrefToType` 等、`hivm*` / `hacc*` / `memref::*` | 单一 provider 镜像 + 安装内部头 + version script | 仅同镜像 + 同编译器 ABI |
| `catlass_tla_compiler_abi_version()` | `extern "C"` 版本常量 | 版本门禁；不符即拒 |

**metadata 归属**：运行时 metadata（kernel_abi / runtime_metadata / icache cores / ub_* 数值）由**上游** `TypeBridge.cpp` 产出；dist 侧现有副本删除，改为复用上游同镜像内的实现。

## 三、单入口打包（`catccos.tla_dist`）

`ascend-catccos` wheel 只安装一个 import 根（**不再提供 `catlass.tla.dist`**）：

| 安装路径 | 用途 |
| --- | --- |
| `catccos/tla_dist/…` | **唯一 import 入口** `catccos.tla_dist`，实现代码只存一份 |
| `catlass/include/**`、`catlass/lib/<provider>.so` | 由**上游** wheel 提供（dist 不重复打包，声明依赖 `ascend-catlass`） |

去掉别名后，**无需命名空间合并、无需改上游 `catlass/tla/__init__.py`、无需 `sys.modules` 技巧**——打包大幅简化。同时删除 `_PinnedCatlassFinder`（安装态 `catlass` 来自上游 wheel，finder 在 wheel 场景失效）。

## 四、JIT bitcode 迁移（全 JIT）

- **stub 进 wheel**：`shmem.cpp` 及依赖头随 wheel 安装到 `catccos/tla_dist/csrc/mlir/bc/`；删除 CMake 期 `llvm-link` 规则与 `build_base_bitcode.py` 调用。
- **dist bc 模块**：新增 `catccos/tla_dist/bc_compile.py`，复用上游 `compile_stub` / `link_bc` / `_resolve_toolchain` / `_cache_lock`；定义 `ShmemBCProvider`（`link_into` 用 `llvm-link` 把 shmem 变体链入 base 模板）。
- import 时 `register_bc_provider(ShmemBCProvider())`，上游 `autobuild_on_import()` 即自动编译 dist stub——**与上游同一把锁、同一缓存目录、同一缓存键算法**。
- **RDMA 耦合**：pass 侧 `TLA_DIST_ENABLE_RDMA` 是 C++ 编译期宏，bitcode 侧改为**运行时**。须把 RDMA 使能下沉为运行时配置，使 pass 与 bitcode 判定一致。

## 分阶段实施与验证

| 阶段 | 内容 | 验证 |
| --- | --- | --- |
| **Phase 0** 上游最小放开（独立 PR） | 提升聚合 `.so` 为 provider；装内部头 + 生成头；命名 stage 扩展点 + ABI 门禁；`register_bc_provider` + `plugins.py` | `check-tla-lit` + `pytest` 全绿；`/proc/self/maps` 只有一份 provider；`import catlass` 后 lowering 正常 |
| **Phase 1** dist 构建切换 | 删 `add_subdirectory` 改 `find_package`；pass 库改 SHARED；pipeline 改命名 stage | `build.sh` 通过；dist lit 全绿，MLIR 文本与改造前逐字节比对 |
| **Phase 2** Python 扩展点 + 进程内 lowering | dist 注册 plugin，删 monkey-patch；主路径进程内 | `pytest tests/`；dist kernel 端到端编译产物一致；无跨镜像崩溃 |
| **Phase 3** 全 JIT bitcode | shmem stub 进 wheel，`ShmemBCProvider` 注册 | `bc_compile --clean` 后 `import catlass` 触发 JIT，产出含 shmem 符号的模板 |
| **Phase 4** 单入口打包 + 清理 | wheel 单入口、删 `_PinnedCatlassFinder`、统一包名 | 干净 venv 安装后 `import catccos.tla_dist` 可用；端到端示例可运行 |
| **Phase 5** 绿色协同守护（CI） | 自动 bump 上游 commit → 重跑 dist 构建/测试 | 捕获 ABI / stage 顺序漂移 |

**落地节奏**：上游 PR 先行（Phase 0 可独立验证合并），dist 随后按 provider 契约切换。**交付物含上游接口契约文档**（导出符号面、命名 stage 集合与默认顺序、ABI 门禁、插件/BC provider 注册接口、"stage 或 ABI 变更需同步 dist"的契约条款）。

## 风险与开放问题

- **R1 · NPUIR 仅静态（已澄清，非阻塞）**：NPUIR 不提供共享库，但其 `.a` 已烘焙进聚合 `.so`，dist 只需 `DT_NEEDED`。真正的前置门禁是**符号可见性**：确认聚合 `.so` 的 `.dynsym` 含所需符号（Release `-s` 不得剥掉）。
- **R2 · RDMA 编译期/运行期分裂**：pass 侧编译期宏 vs bitcode 侧运行期，需上游就"运行时配置"表态。
- **R3 · C++ 内部 API 稳定性契约**："同镜像 + 同头"本身脆弱；ABI 门禁须带头文件 hash / provider 版本，版本不符快速失败。
- **R4 · version script 通配**：`_ZN5mlir*` 等 glob 可能跨 MLIR 版本过度/不足导出，需钉版本并测试。
- **R5 · provider `.so` 加载顺序/RPATH**：两 wheel 安装时必须共享同一份 provider（`$ORIGIN` RPATH），dist 不重复打包。
- **R6 · 静态全局初始化顺序**：多个 `dlopen` 消费方下 MLIR registry 的静态初始化顺序需实测。
- **R7 · 上游接受度（门禁）**：上游须接受"装内部头 + 命名 stage 扩展点 + 插件注册表 + provider 共享库"这一整套。
- **R8 · 生成头 ABI**：上游改 `.td` 会改 C++ 类型布局 → dist 必须同版本重编。
- **R9 · stage 列表完整性**：上游**新增** stage 时 dist 序列会漏掉它（编译不报错，静默少跑一个 pass）。缓解：CI 在 bump 上游后逐字节比对 dist 产物。
- **R10 · 上游演进节奏**：命名 stage 集合与 ABI 版本一旦被 dist 依赖即成契约，上游需记录"stage/ABI 变更需同步 dist"。
