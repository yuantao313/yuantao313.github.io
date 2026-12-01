---
sidebar_position: 1
title: CATLASS Python 整合 catccos
---

> 本文是跨仓设计方案：把 catccos 的通信扩展 `tla_dist` 从"fork 式融合"改成可插拔插件，并作为独立的 `ascend-catccos` 包发布。

## 背景

涉及两个仓库：

- 上游 **catlass**（`gitcode.com/cann/catlass`），在 catccos 中以子模块 `3rdparty/catlass` 引入；Python 前端位于 `python/tla_dsl`，正式名称 **CATLASS Python**，发布包名 `ascend-catlass`。它提供 TLA 算子前端、MLIR 编译管线、运行时 JIT 与发布打包。
- 下游 **catccos**（`atomgit.com/cann/catccos`），通信扩展位于 `python/tla_dist_dsl`，对外入口 `catccos.tla_dist`。它提供 `tla_dist` MLIR 方言、通信 lowering、SHMEM 设备 bitcode，以及编译器/启动适配与 SHMEM 主机侧生命周期管理。

`python/tla_dist_dsl` 目前以"fork 式融合"的方式复用上游 CATLASS Python：

- 构建期用 `add_subdirectory` 把上游整个 MLIR 工程编进 catccos 自己的 CMake 工程，等于重编了一份 MLIR/LLVM。
- 运行期用 monkey-patch 替换上游 `catlass.execution` 的 5 个私有函数。
- 编译期靠子进程交换 MLIR 文本，规避双 MLIR 镜像冲突。
- import 期用 `_PinnedCatlassFinder` 劫持 `catlass` 解析到源码树。
- 设备 bitcode 在 CMake 期编译并链接，与上游运行时 JIT 模式不一致。

这些做法依赖上游私有实现细节或直接复制其代码，因此上游任何重构都会静默失效，产物也无法作为独立包分发。

## 目标

- 把 `tla_dist` 改造成契约式插件，构建独立 wheel 包 `ascend-catccos`。
- 唯一 import 入口为 `catccos.tla_dist`。
- 上游接受"最小放开"改造：安装内部头、导出共享库、开放管线扩展点、提供稳定 ABI 版本。
- 编译 Pass 改成动态库形式，dist 通过共享库直接调用上游非 dist 的 pass function。
- 设备 bitcode 迁移到上游的 JIT 模式。
- 两个项目绿色协同：上游独立演进，dist 作为插件跟随。

## 已确认的技术选型

- **Pass 动态库边界**：上游导出 pass provider 共享库，dist 动态链接它。
- **bitcode**：全 JIT。dist 的 `shmem.cpp` 也作为 stub 进 wheel，运行时用用户 ccec 编译并缓存。
- **上游改造范围**：安装内部头、导出共享库、开放 pipeline 命名 stage 列表、提供稳定 ABI 版本。
- **dist 入口**：仅 `catccos.tla_dist`。

## 核心技术约束

- **MLIR 单镜像**：MLIR 的 `TypeID` / `PassRegistry` / `DialectRegistry` 基于进程全局态或 C++ RTTI，dist 的 pass 与上游 pass 必须共享同一份 MLIR 运行时。上游 bridge 已通过 `DT_NEEDED` 共享一份镜像——`CatlassAggregateCAPI` 聚合 `.so` 里已 whole-archive 了 `TlaPasses` / `TlaCompilePipeline`。因此方案是：把这份已有聚合 `.so` 提升为对外 provider，让 `TlaCompile` 与 dist 也动态链它，进程内只有一份镜像。
- **dist pass 使用上游 C++ 内部 API**：dist 的 pass 直接依赖一批上游 C++ 内部符号（`::tla::TensorDescriptor`、`descriptorFromTensorDescOp`、`getOrCreateRuntimeCall`、`getTlaIndexTreeLeaves`、`castMemrefToType`、`getDynamicStridedMemrefType`、`getOrMaterializeDescriptorBaseMemref`、`LayoutTag`，以及 `hacc::*` / `hivm::*` / `memref::*` 等）和内部头。C 边界传不了 `TensorDescriptor` 这类 C++ 类型，所以共享库直接导出这些 C++ 符号，上游安装这些内部头。
- **`PassesInternal.h` 是 `lib/` 私有头**：dist 的管线还 include 了上游 `lib/Passes/PassesInternal.h`（非 `include/` 树），该头声明了 5 个未出现在 `include/Passes.h` 的工厂：`createTlaVectorRegionSimdPass` / `createTlaVectorRegionSimtPass` / `createTlaUnalignUregPass` / `createTlaLowerMutexToStdPass` / `createTlaLowerAVEToRegbaseIntrinsPass`。"最小放开"把这 5 个工厂正式并入 `include/Passes.h`，并安装 `PassesInternal.h`。
- **上游 install 现状缺口**：上游只安装 bc stubs、catlass 头与 `_tla_type_bridge_native*.so`，尚未安装 MLIR C++ 内部头与编译器共享库。
- **上游 bitcode 已是 JIT**：bc stubs 进 wheel，`import catlass` 时 `bc_compile.py` 的 `autobuild_on_import()` 用用户 ccec 编译并缓存；模板名固定为 `meta_op.{core}{suffix}.{arch}.bc`。
- **包名需统一**：dist 当前声明的上游依赖名与上游实际发布名（`ascend-catlass`）不一致，重构时统一到实际发布名。

## 目标架构

```mermaid
flowchart TD
  subgraph Upstream["ascend-catlass（上游）"]
    AGG["libCatlassAggregateCAPI.so<br/>TLA passes + MLIR（单镜像 provider）"]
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

### 1.1 复用已有的聚合共享镜像

TLA 不拥有 MLIR。上游已有 `libCatlassAggregateCAPI.so`，它 `--whole-archive` 了 `TlaPasses` 与 `TlaCompilePipeline`，本身就是"TLA 连同其所需 MLIR 的共享镜像"，而且已经在 wheel 内（`_tla_type_bridge_native` 通过 `DT_NEEDED` 加载它，install 到 `catlass/_mlir/_mlir_libs/`）。因此：

- 只把已有聚合 `.so` 提升为对外 provider，使 `TlaCompile` 与 dist 都动态链它，进程内只有一份镜像。
- 导出面为 TLA 及其拉进来的 MLIR 子集：dist 的 pass 源码直接构造 `mlir::Type`、用 `PatternRewriter`、调 `memref::*`，故 MLIR C++ 符号也需可见。
- 具体动作（全在上游）：确认 `.dynsym` 含所需符号（Release 的 `-s` 不得剥掉）；用 version script 限定导出面；`SOVERSION` 由上游版本派生，RPATH 为 `$ORIGIN`；install 到 `catlass/lib/` 并生成 `CatlassTlaDslConfig.cmake`（namespace `Tla::`）；改造 `TlaCompile` 动态链它。
- 第一步验证命令：`nm -D --defined-only <so> | grep -E 'createTlaLowerFuncPass|_ZN4mlir'` 必须命中。

### 1.2 安装内部头 + 生成头

安装到 `catlass/include/`：

- `include/**`（`Passes.h`、`Passes/*.h`、`Dialect/Tla/IR/*.h`、`Tools/CompilePipeline.h` 等）。
- `lib/Passes/PassesInternal.h`（dist 已 include 的私有头）。
- 补齐 `include/Passes.h`：把 `PassesInternal.h` 中 dist 需要的 5 个工厂正式声明进去。
- tblgen 生成头：`tblgen/tla/*.h.inc` → `catlass/include/tblgen/tla/`（内部头依赖它们）。
- 用独立 install component（如 `catlass_dev_headers`）承载，避免污染运行期 wheel。

### 1.3 Pipeline 复用：命名 stage 列表

dist 的管线在复用上游 pass 的同时重排了一个上游 pass：上游把 `createTlaLowerFlagBarrierToHivmPass` 放在 `lower-block-idx` 之后，dist 把它提前到 `PrepareCommFlags` 之后、`lower-scalar-access` 之前（原因见 2.6）。因此上游开放的是命名 stage 列表：上游拥有 stage 集合与默认顺序，dist 用同一批 stage 重新编排。

```cpp
namespace tla {

// 命名 stage：上游默认顺序的构建块，dist 可复用/重排
enum class TlaPipelineStage {
  ValidateComm,     // dist 专用
  LowerFunc, InsertAutoMutex, LowerExternCall,
  LowerShmemPtr,    // dist 专用
  LowerPtr, SplitMixedFunc, UnalignUreg, LowerTensorDesc,
  PrepareCommFlags, // dist 专用
  FlagBarrierToHivm,
  LowerComm,        // dist 专用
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

// dist 注册有序 stage 序列以整体替换默认管线（空则用默认）
void registerTlaPipelineOverride(std::vector<TlaPipelineStage> stages);
void clearTlaPipelineOverride();

} // namespace tla
```

- `buildTlaPipeline` 默认按现有顺序遍历 `defaultTlaPipelineStages()`（不含 dist-only stage），默认行为与今天逐字节一致。
- `addTlaPipelineStage` 对 dist-only stage 分派到已注册的 `TlaStageHandler`。
- dist 启动时做两件事：为 dist-only stage 注册 handler 提供自身 pass 体；`registerTlaPipelineOverride({...完整序列...})`。随后 `buildTlaDistPipeline` = 注册 → 交给上游 `buildTlaPipeline`，不再复制上游主体。
- 上游新增 stage 后，dist 的序列同步补齐对应枚举项；CI 在每次 bump 上游 commit 后重跑 dist 构建与用例，捕获 stage 漂移。

**dist 的目标 stage 序列**：

`ValidateComm, LowerFunc, InsertAutoMutex, LowerExternCall, LowerShmemPtr, LowerPtr, SplitMixedFunc, UnalignUreg, LowerTensorDesc, PrepareCommFlags, FlagBarrierToHivm, LowerComm, LowerScalarAccess, VectorRegionSimt, VectorRegionSimd, CubeRegion, FinalizeMemref, LowerDebugPrint, LowerScalarOps, LowerBlockIdx, MutexToStd, PrologueEpilogue, LowerProfiling, CSE, CombineAVE, HIVMDecompose, HIVMToStandard, HIVMAVEToStandard, ExpandStridedMetadata, AVEToRegbaseIntrins, ConvertSCFToCF`

### 1.4 ABI 版本校验

dist 在 C++ 层直接调用上游 `::tla::createTlaXxxPass()`、`tla::tools::buildTlaCompilePassManagers` 等符号。为让跨版本错链可被发现，上游新增一个极小的版本符号：

```c
#define CATLASS_TLA_COMPILER_ABI_VERSION 1u
// 返回 provider 的 ABI 版本；dist 加载后比对，不符即报错退出。
extern "C" unsigned catlass_tla_compiler_abi_version(void);
```

- 上游变更导出面或内部头时递增该版本号；dist 启动时读取该符号并与自身编译期常量比对，不符立即报错。
- 导出面用 version script（`TlaProvider.map`）限定：`catlass_tla_compiler_abi_version`、`_ZN3tla*`、`_ZN5mlir*`、`_ZN4hivm*`、`_ZN8hivmave*`、`_ZN4hacc*`，`local: *` 兜底。通配项按上游固定的 MLIR 版本测试，避免过度导出。

### 1.5 bitcode provider 钩子

在 `bc_compile.py` 增加插件注册表：

```python
_BC_PROVIDERS: list[BCProvider] = []   # BCProvider: extra_stubs()->list[Path],
                                        #             link_into(kind, base_bc)->Path|None,
                                        #             cache_identity()->str

def register_bc_provider(provider: BCProvider) -> None: ...
```

- `get_bc_paths()` 与 `_resolve_hivm_template_bitcode` 的最终返回先让各 provider 对 base 模板做 `link_into`（dist 用 `llvm-link base shmem.aiv.c310.bc`），无 provider 时行为不变。
- `compute_cache_key()` 纳入 `provider.cache_identity()`，使 dist stub 变更即失效缓存。

### 1.6 Python 扩展点

新增上游模块 `catlass/plugins.py`：

```python
@dataclass(frozen=True)
class TlaCompilerPlugin:                     # 全部字段可选，None 表示沿用上游默认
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
- dist 改为在 `catccos/__init__` import 时 `register_tla_compiler_plugin(_CatccosPlugin())`。

### 1.7 对上游的改动面

新增文件：

- `catlass/plugins.py`：Python 插件注册表。
- `include/Tools/TlaPipelineExtension.h`：命名 stage 列表与 dist-only stage handler。
- `include/catlass-c/TlaCompiler.h`：`catlass_tla_compiler_abi_version`。
- `CatlassTlaDslConfig.cmake.in`、`TlaProvider.map`：导出目标与导出面限定。

改动既有文件：

- `include/Passes.h`：追加 5 个已有工厂的声明（原本只存在于 `lib/Passes/PassesInternal.h`）。
- `lib/Passes/PassRegistry.cpp`：`buildTlaPipeline` 主体改为遍历 `defaultTlaPipelineStages()`，默认序列与原硬编码顺序逐条一致。
- `csrc/mlir/CMakeLists.txt`：新增 install 规则；`TlaCompile` 改为动态链已有聚合 `.so`。
- `catlass/execution.py`：5 个调用点改为先问 plugin，未注册插件时走原有实现。
- `catlass/bc_compile.py`：返回前过一遍 provider 链，无 provider 时返回原值。

改动集中在扩展点与 install 规则，全部复用已有目标：provider 就是已有的 `libCatlassAggregateCAPI.so`，MLIR Python CAPI 生成逻辑与 AscendNPU-IR 均按原样使用。

## 二、dist 改造清单

### 2.1 构建：`add_subdirectory` → `find_package`

- 删除 `add_subdirectory(upstream)`。
- 上游新增 `CatlassTlaDslConfig.cmake`（install 时生成），导出导入目标 `Tla::Compiler`（即 1.1 的聚合 `.so`）与 `TLA_COMPILER_INCLUDE_DIRS`。
- dist 顶层：`find_package(CatlassTlaDsl CONFIG REQUIRED)`，用 `Tla::Compiler` 替换所有 `TlaPasses` / `TlaCompilePipeline` 引用。
- 删除对 AscendNPU-IR / upstream tblgen 的重复解析，改由 config 提供 `MLIR_DIR` / `LLVM_DIR`。

### 2.2 dist pass 库

- `TlaDistPasses` 由 STATIC 改 SHARED（`OUTPUT_NAME tla_dist_passes`，RPATH `$ORIGIN`），链接 `Tla::Compiler`；include 目录指向 `TLA_COMPILER_INCLUDE_DIRS`。
- `buildTlaDistPipeline` 改为构造有序 stage 序列 → `registerTlaPipelineOverride(...)` → 交给上游 `buildTlaPipeline`。
- dist pass 库不含任何静态 MLIR，全部符号来自 provider，保证单镜像。

### 2.3 编译路径：子进程 → 进程内

- 主路径改为进程内调用 provider：单镜像后，上游 `lower_to_mlir` capsule bridge 可直接跑 dist 注入的 stage。
- `lower_tlair_to_mlir_cli` 降级为回退路径，保留 CLI 与 `TLA_DIST_DSL_COMPILE` 环境变量。
- `TlaDistCompile` 可执行文件保留，供 lit/调试/回退使用。
- 实现机制：dist 的 4 个 pass 编入 `tla_dist_passes.so`，经 `register_tla_compiler_plugin` 与 `registerTlaPipelineOverride` 让上游 `lower_to_mlir` 在同一进程、同一镜像内跑 dist 管线。

### 2.4 Python：patch → 注册扩展

`compiler.py` 的 `_catccos_execution_hooks()` 删除；改为模块 import 时 `register_tla_compiler_plugin(_CatccosPlugin())`，方法体即原 5 个闭包。`CompileCallable` 保留，不再包 `with _catccos_execution_hooks()`。

### 2.5 dist 侧删除清单

改造后以下 catccos 代码不再保留，改为复用上游同镜像实现：

- `compiler.py` 的 `_catccos_execution_hooks()` 及其 5 个闭包：迁移为 plugin 实现，子进程边界随之消失。
- `catccos/__init__.py` 的 `_PinnedCatlassFinder` 与 `_bootstrap_source_tree()`：安装态 `catlass` 来自上游 wheel。
- `TlaDistCompilePipeline.cpp` 中复制自上游的 25 行管线主体。
- `compiler_bridge.py` 的 `build_kernel_abi` 与 `main.cpp` 的 `collectRuntimeMetadata`：运行时 metadata 统一由上游 `TypeBridge.cpp` 产出，`KernelRuntimeMetadata` 仍为 Python 侧数据模型。
- `compiler.py` 的 `_find_base_template` / `_resolve_base_bitcode` / `_bitcode_fingerprint`：迁入 `bc_compile.py`，走 provider 与上游 `get_bc_paths`；`TLA_DIST_DSL_BASE_BITCODE` 保留为显式覆盖入口。
- CMake 期 bitcode 规则与 `build_base_bitcode.py` 调用。

### 2.6 重排 `FlagBarrierToHivm` 的目的

dist 的通信 lowering 需要在设备 flag 分配前预留指定的 `event_id`：`PrepareCommFlags` 扫描 `tla_dist.remote_copy` / `tla_dist.quiet`，为每个 `(pipe pair, event_id)` 插入一个未被引用的 `tla.flag` 声明；随后 `TlaLowerFlagBarrierToHivm` 把全部显式 id 登记为已占用，自动 flag 分配因此跳过这些 id，这些预留声明在降级后被直接删除，不产生 set/wait 指令。

两个 pass 必须相邻且都在 `LowerComm` 之前（`LowerComm` 会消费 flag id）。同时 `PrepareCommFlags` 插入的 `tla.flag` 是"无结果使用"的死 op，而 `VectorRegionSimt` / `VectorRegionSimd` 等后续 pass 使用 `applyPatternsGreedily`，会折叠并删除这类死 op。因此 `PrepareCommFlags` 必须与 flag 降级一起前移到 vector/region 重写之前；若留在上游把 `FlagBarrierToHivm` 放在 `lower-block-idx` 之后的原位置，预留声明会在到达 flag pass 之前被中间的 greedy DCE 清掉，预留即失效。重排即为此，并在 `descriptor materialization` 之后、`vector lowering` 之前这一总约束内完成。

### 2.7 Pass 动态库 ABI

dist 在 C++ 层直接调用 provider 导出的上游符号，无 C ABI 编组：

| 内容 | 机制 | 稳定性 |
| --- | --- | --- |
| `::tla::createTlaXxxPass()` 工厂、`TensorDescriptor` / `decodeTensorTypeInfo` / `getOrCreateRuntimeCall` / `castValueToI64` / `castMemrefToType` 等、`hivm*` / `hacc*` / `memref::*` | 单一 provider 镜像 + 安装内部头 + version script | 同镜像 + 同编译器 ABI |
| `catlass_tla_compiler_abi_version()` | `extern "C"` 版本常量 | 版本不符即报错 |

## 三、单入口打包（`catccos.tla_dist`）

`ascend-catccos` wheel 只安装一个 import 根：

| 安装路径 | 用途 |
| --- | --- |
| `catccos/tla_dist/…` | 唯一 import 入口 `catccos.tla_dist`，实现代码只存一份 |
| `catlass/include/**`、`catlass/lib/<provider>.so` | 由上游 wheel 提供，dist 声明依赖 `ascend-catlass`，不重复打包 |

单入口后无需命名空间合并，也无需改上游 `catlass/tla/__init__.py` 或 `sys.modules`。`pyproject.toml` 的 `packages = ["catccos"]`，force-include 保留编译产物与 `bc/` / `bin/`；依赖名统一为 `ascend-catlass`。安装后校验 `catlass_tla_compiler_abi_version()` 与 dist 编译期常量一致。

## 四、JIT bitcode 迁移

- **stub 进 wheel**：`shmem.cpp` 及依赖头随 wheel 安装到 `catccos/tla_dist/csrc/mlir/bc/`；删除 CMake 期 `llvm-link` 规则与 `build_base_bitcode.py` 调用。
- **dist bc 模块**：新增 `catccos/tla_dist/bc_compile.py`，复用上游 `compile_stub` / `link_bc` / `_resolve_toolchain` / `_cache_lock`；定义 `ShmemBCProvider`，`link_into` 用 `llvm-link` 把 shmem 变体链入 base 模板。
- import 时 `register_bc_provider(ShmemBCProvider())`，上游 `autobuild_on_import()` 即自动编译 dist stub，与上游共用同一把锁、同一缓存目录、同一缓存键算法。
- **RDMA 使能下沉为运行时配置**：pass 侧现有的 `TLA_DIST_ENABLE_RDMA` 编译期宏改为 module attr / provider config，使 pass 与 bitcode 对 RDMA 的判定一致，避免两侧按不同开关生成不兼容产物。

## 五、端到端用户体验

安装两个 wheel 后即可用：

```bash
pip install ascend-catlass ascend-catccos
```

写一个读对端对称内存的算子，编译并执行：

```python
# read_peer.py
import os
import torch
import torch_npu
import torch.distributed as dist

from catlass import tla
from catccos import tla_dist


@tla.kernel
def read_peer(dst: tla.Tensor, src: tla.Tensor, peer: tla.Int32):
    with tla.vector():
        if tla.arch.block_idx() == 0 and tla.arch.sub_block_idx() == 0:
            remote = tla_dist.shmem_ptr(src.ptr + 1, peer)
            view = tla.make_tensor(
                remote,
                tla.make_layout(
                    tla.make_shape(1, 1), tla.make_stride(1, 1), layoutTag=tla.arch.RowMajor
                ),
            )
            dst[0, 0] = view[0, 0]


def main():
    dist.init_process_group("gloo")
    rank, world = dist.get_rank(), dist.get_world_size()
    local_rank = int(os.environ["LOCAL_RANK"])
    torch.npu.set_device(local_rank)

    tla_dist.distributed.configure_store_tls(False, "")
    uid = [tla_dist.distributed.get_unique_id() if rank == 0 else None]
    dist.broadcast_object_list(uid, src=0)

    with tla_dist.distributed.ShmemRuntime(
        uid=uid[0], rank=rank, world_size=world,
        heap_size=64 * 1024 * 1024, device_id=local_rank,
    ) as shmem:
        src = shmem.symmetric_tensor((1, 8), torch.float32)
        src.copy_(torch.arange(8, dtype=torch.float32) + 100 * rank)
        dst = torch.full_like(src, -1)

        args = (
            tla_dist.from_dlpack(dst, layout_tag=tla.arch.RowMajor),
            tla_dist.from_dlpack(src, layout_tag=tla.arch.RowMajor),
            tla.Int32(1 - rank),
        )
        artifact = tla_dist.compile(read_peer, *args, arch_scope="aiv.c310")
        shmem.barrier_all()
        artifact(*args, block_num=1)
        torch.npu.synchronize()
        print(f"rank {rank}: {dst[0, 0].item()}")   # rank 0 读到 101.0，rank 1 读到 1.0


if __name__ == "__main__":
    main()
```

```bash
ASCEND_RT_VISIBLE_DEVICES=0,1 torchrun --standalone --nproc-per-node=2 read_peer.py
```

这里的 `catlass.tla` 是算子前端，`catccos.tla_dist` 提供 `shmem_ptr` / `remote_copy` / `quiet` / `barrier_all` 通信操作与 `compile`、SHMEM 主机侧运行时。`tla_dist.compile` 在进程内调用上游 `lower_to_mlir`，自动跑 dist 管线并选用含 shmem 的设备模板；执行用 `block_num` 指定 AIC 数量。

## 分阶段实施与验证

| 阶段 | 内容 | 验证 |
| --- | --- | --- |
| **Phase 0** 上游最小放开（独立 PR） | 提升聚合 `.so` 为 provider；装内部头 + 生成头；命名 stage 扩展点 + ABI 版本符号；`register_bc_provider` + `plugins.py` | `check-tla-lit` + `pytest` 全绿；`/proc/self/maps` 只有一份 provider；`import catlass` 后 lowering 正常 |
| **Phase 1** dist 构建切换 | 删 `add_subdirectory` 改 `find_package`；pass 库改 SHARED；pipeline 改命名 stage | `build.sh` 通过；dist lit 全绿，MLIR 文本与改造前逐字节比对 |
| **Phase 2** Python 扩展点 + 进程内 lowering | dist 注册 plugin，删 monkey-patch；主路径进程内 | `pytest tests/`；dist kernel 端到端编译产物一致；无跨镜像崩溃 |
| **Phase 3** 全 JIT bitcode | shmem stub 进 wheel，`ShmemBCProvider` 注册 | `bc_compile --clean` 后 `import catlass` 触发 JIT，产出含 shmem 符号的模板 |
| **Phase 4** 单入口打包 + 清理 | wheel 单入口、删 `_PinnedCatlassFinder`、统一包名 | 干净 venv 安装后 `import catccos.tla_dist` 可用；第五节示例可运行 |
| **Phase 5** 绿色协同守护（CI） | 自动 bump 上游 commit → 重跑 dist 构建/测试 | 捕获 ABI / stage 顺序漂移 |

**落地节奏**：上游 PR 先行（Phase 0 可独立验证合并），dist 随后按 provider 契约切换。**交付物含上游接口契约文档**：导出符号面、命名 stage 集合与默认顺序、ABI 版本符号、插件/BC provider 注册接口，以及"stage 或 ABI 变更需同步 dist"的契约条款。
