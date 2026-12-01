---
sidebar_position: 1
title: CATLASS Python 整合 catccos
---

> 本文说明 catccos 当前依赖 CATLASS Python 的哪些能力，以及要把两者解耦成"上游 + 插件"需要做什么。

## 背景

- 上游 **catlass**（[gitcode.com/cann/catlass](https://gitcode.com/cann/catlass)），在 catccos 中以子模块 `3rdparty/catlass` 引入；Python 前端位于 `python/tla_dsl`，发布包名 `ascend-catlass`。它提供算子前端、MLIR 编译管线、运行时 JIT 与发布打包。
- 下游 **catccos**（[atomgit.com/cann/catccos](https://atomgit.com/cann/catccos)），通信扩展位于 `python/tla_dist_dsl`，对外入口 `catccos.tla_dist`。它提供 `tla_dist` MLIR 方言、通信 lowering、SHMEM 设备代码与 SHMEM 主机运行时。

## 用户痛点

当前这种融合方式，使用与维护两侧都付出代价，且会持续恶化：

- **装不上、分不发**：依赖源码树布局且必须与 catlass 版本严格配对，无法作为独立包分发。
- **包太大**：wheel 内打包了一份 MLIR/LLVM，体积与构建时间都显著增加。
- **静默失效**：上游内部重构会让 catccos 崩溃或产出错误结果，而非报出版本不匹配。
- **调试割裂**：编译跨进程交换 MLIR 文本，用户看到的 IR 与编译器实际处理的不是同一份。
- **重复开发**：同类逻辑两边各维护一份，缺陷要修两处、行为逐渐漂移；每加一项通信能力就多复制一段代码或多打一个 patch。

## 现状

catccos 以"fork 式融合"的方式复用上游：

- 构建期把上游整个 MLIR 工程编进 catccos 自己的 CMake 工程，等于重编了一份 MLIR/LLVM。
- 运行期用 monkey-patch 替换上游编译器的私有函数。
- 编译期靠子进程交换 MLIR 文本，规避双 MLIR 镜像冲突。
- import 期劫持 `catlass` 的模块解析。
- 设备 bitcode 在 CMake 期预链进上游模板。

这些做法依赖上游私有实现细节或直接复制其代码，因此上面每一条痛点都难以单独消除。

## 目标

改进 CATLASS Python 与 catccos 两个项目，让 catccos 以插件的形式扩展 CATLASS Python：

- 上游提供稳定的插件接口，catccos 以插件形态接入，获得与内置能力一致的开发体验。
- 两个产品的边界清晰：CATLASS Python 负责算子前端、编译与启动、打包；catccos 负责通信算子、通信 lowering、SHMEM 设备代码与主机运行时。
- 消除重复开发与 patch 打桩：不再复制上游代码、不再替换上游私有函数。
- 两个项目独立演进：上游按自己的节奏重构，catccos 作为插件跟随。

## catccos 做了什么

把 catccos 的能力逐项列出，每一项都对应一处与上游的耦合：

- **通信算子前端**：`shmem_ptr` / `remote_copy` / `quiet` / `barrier_all`。建在上游 `core_api` / `runtime` 的私有 helper 上；`CopyParams` 继承上游 `CopyParams`；`catccos.tla_dist` 整体重导出上游的算子前端。
- **通信 lowering**：4 个 dist pass，负责通信自动同步校验、SHMEM 指针转换、通信 flag 预留与通信操作降级。
- **复用上游编译管线**：复制上游管线主体并在其中重排一个 pass，调用上游约 20 个 pass 工厂，include 上游内部头。
- **设备 bitcode**：`shmem.cpp` 在 CMake 期用 ccec 编译，再预链进上游模板。
- **自带实现**：kernel ABI 与运行时 metadata 的生成各有一份副本。
- **构建**：用 `add_subdirectory` 复用上游 MLIR 工程。
- **打包与入口**：独立 wheel，自带编译入口，import 期劫持 `catlass` 解析到源码树。

## 解耦方案

一条贯穿全部方案的约束：**进程内只能有一份 MLIR 运行时**（MLIR 的类型注册与 pass 注册依赖进程全局态）。上游的 Python bridge 已经通过 `DT_NEEDED` 加载一份聚合共享库，其中已包含 TLA 的 pass 与 MLIR。因此解耦的落点是**复用这份已有的聚合共享库**，而非新建镜像。下面逐项说明。

### 1. 通信算子前端：注册式扩展点

- **要解耦的**：dist 对上游 `core_api` / `runtime` 私有 helper 的依赖，以及 import 期对上游函数的替换。
- **怎么做**：上游提供注册式的扩展点。dist 在 import 时注册自己的通信算子与编译钩子，上游在对应调用点"先问插件、无插件走默认"。注册一次、无窗口期，不再需要"进入 / 退出"式的成对替换。

### 2. 通信 lowering：动态链接上游编译库

- **要解耦的**：dist 的 pass 直接编进上游工程、直接引用上游源码树。
- **怎么做**：上游把已有的聚合共享库提升为对外编译库——安装内部头、用 version script 限定导出面、生成 CMake config。dist 的 pass 编译成独立共享库，通过 `find_package(CatlassTlaDsl CONFIG)` 找到并动态链接上游编译库，不再 `add_subdirectory`。两者共享同一份 MLIR 镜像。
- **CMake 找库**：按标准 `find_package(CONFIG)` 实践，上游 install 时导出 import 目标与头文件目录；`SOVERSION` 由上游版本派生；`RPATH` 用 `$ORIGIN`，保证两个 wheel 安装后共享同一份 provider 而不需要用户配置环境变量。
- **Python 版本**：provider 是普通 C++ 共享库，不绑定 CPython ABI，因此跨 Python 版本可复用；与解释器版本绑定的是 Python 层（catlass 自身及其 bridge 扩展）。也就是构建 3.13 的 dist 需要 3.13 的 catlass 提供 Python 层，但 C++ provider 只有一份。该结论需在构建矩阵中验证。

### 3. 复用上游管线：按 op 选择 stage 序列

- **要解耦的**：dist 复制上游管线主体，且必须重排其中一个 pass——通信 flag 的预留声明是"无结果使用"的死 op，会被后续 pass 的死代码消除清掉，因此 flag 预留必须与 flag 降级一起前移。
- **怎么做**：上游把管线拆成**命名 stage 列表**：上游拥有 stage 集合与默认顺序，dist 用同一批 stage 重新编排，并为 dist 独有的 stage 注册自己的实现。上游默认顺序逐字节不变。
- **选择方式**：由 IR 派生。编译时检查 lowered module 中是否含某插件所声明方言的 op，含则用该插件的 stage 序列，否则用上游默认序列。插件在注册时声明自己拥有的方言。
- **为什么不用全局开关**：全局 override 会让 `import catccos` 改变**所有** kernel 的编译路径，包括不含 dist op 的纯计算 kernel。按 op 选择保证这类 kernel 走的就是上游原管线，产物与不 import catccos 时一致，缓存键也天然正确。
- **可选覆盖**：编译选项提供 `auto`（默认）/ `upstream` / 插件名三种取值，作为调试与 CI 的逃生口——例如二分定位问题、或在 CI 中取上游基线。日常使用不需要设置。

### 4. 编译入口：统一到 `tla.compile`

- **要解耦的**：dist 自带 `tla_dist.compile`，与上游编译入口并存。
- **怎么做**：编译与启动统一由上游 `tla.compile` 承担。`import catccos.tla_dist` 完成插件注册后，`tla.compile` 即可编译含通信算子的 kernel——管线选择、模板选择、缓存都走同一套逻辑。`tla_dist` 不再提供编译入口，只提供通信算子与 SHMEM 主机运行时。
- **边界**：写 kernel 用 `catlass.tla` 的算子前端加上 `tla_dist` 的通信算子；编译与启动一律用 `tla.compile` / `compiled(*args, block_num=...)`。

### 5. 设备 bitcode：扩展 bitcode 源码的机制

- **要解耦的**：dist 自带模板解析与缓存逻辑，并在 CMake 期预链模板，导致上游的缓存键认不出这批产物。
- **怎么做**：上游已有"声明内联设备源码、把编译产物并入链接列表、并把源码身份纳入缓存键"的机制。把它从"用户声明"泛化到"插件贡献"：dist 按 core-type 贡献 shmem 源码，由上游在 JIT 时编译并链接，缓存身份由源码内容决定。dist 不再自带模板解析与缓存逻辑。

### 6. 打包与入口：独立可分发的包

- **要解耦的**：import 期劫持 `catlass` 解析、依赖源码树布局。
- **怎么做**：唯一 import 入口为 `catccos.tla_dist`；删除模块解析劫持；统一上游依赖包名；声明依赖上游 wheel，不重复打包上游产物。

## 目标架构

**构建阶段**：上游产出聚合共享库与开发件，catccos 构建时通过 CMake config 找到并链接它，两者共享同一份 MLIR。

```mermaid
flowchart TB
  subgraph U["ascend-catlass（上游）"]
    U1["TLA passes + MLIR 静态库"] --> U2["聚合共享库<br/>libCatlassAggregateCAPI.so"]
    U2 --> U3["安装内部头 + tblgen 生成头"]
    U2 --> U4["生成 CatlassTlaDslConfig.cmake"]
    U3 --> U4
  end
  subgraph D["ascend-catccos（插件）"]
    D1["dist pass 源码"] --> D3["tla_dist_passes.so"]
    D2["find_package(CatlassTlaDsl)"] --> D3
  end
  U2 -->|"DT_NEEDED：共享同一份 MLIR"| D3
  U4 -.->|"导出 TLA::Compiler 与头文件目录"| D2
```

**算子编译阶段**：`tla.compile` 是唯一入口，按 kernel 中的 op 分两条路线——纯 `tla` 算子走上游默认管线，含 `tla_dist` 通信算子时走插件管线。两条路线在设备模板处汇合，共用同一套 JIT 编译与缓存。

```mermaid
flowchart TB
  IMP["import catccos.tla_dist<br/>注册插件：方言 / stage 序列 / bitcode 源码"] --> S
  K["tla.compile(kernel, *args)"] --> S["lowering：扫描 IR 中的 op"]
  S --> Q{"含已注册插件的方言 op？"}

  Q -->|"否（纯 tla）"| A1
  Q -->|"是（tla_dist）"| B1

  subgraph RA["tla 路线"]
    A1["上游默认 stage 序列"] --> A2["上游设备模板"] --> A3["JIT 编译并缓存"]
  end

  subgraph RB["tla_dist 路线"]
    B1["插件 stage 序列<br/>（含插件独有的 stage）"] --> B2["上游设备模板<br/>+ 插件贡献的 bitcode 源码"] --> B3["JIT 编译并缓存"]
  end

  A3 --> L["compiled(*args, block_num=N) 启动"]
  B3 --> L
```

两条路线的差别只在 lowering 与设备模板：纯 `tla` 用上游默认序列与上游模板，`tla_dist` 用插件序列并在模板中并入 shmem 设备代码。之后的 JIT 编译、缓存与启动完全共用。

## 端到端用户体验

按可选依赖安装：

```bash
pip install "ascend-catlass[catccos]"
```

`catccos` extra 会一并安装 `ascend-catccos`。写一个读对端对称内存的算子，编译并执行：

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
            tla.from_dlpack(dst, layout_tag=tla.arch.RowMajor),
            tla.from_dlpack(src, layout_tag=tla.arch.RowMajor),
            tla.Int32(1 - rank),
        )
        compiled = tla.compile(read_peer, *args)
        shmem.barrier_all()
        compiled(*args, block_num=1)
        torch.npu.synchronize()
        print(f"rank {rank}: {dst[0, 0].item()}")   # rank 0 读到 101.0，rank 1 读到 1.0


if __name__ == "__main__":
    main()
```

```bash
ASCEND_RT_VISIBLE_DEVICES=0,1 torchrun --standalone --nproc-per-node=2 read_peer.py
```

`catlass.tla` 提供算子前端与统一的编译、启动入口；`catccos.tla_dist` 提供 `shmem_ptr` / `remote_copy` / `quiet` / `barrier_all` 通信算子，以及 `distributed` 下的 SHMEM 主机运行时。`import catccos.tla_dist` 即完成插件注册，`tla.compile` 自动识别 kernel 中的通信算子并选用相应管线与设备模板。

## 落地方式

上游先行：上游的插件接口改动可独立验证、独立合并。catccos 随后按接口契约切换构建、编译入口与打包。

交付物含上游接口契约文档：导出符号面、命名 stage 集合与默认顺序、ABI 版本符号、插件与 bitcode provider 注册接口，以及"stage 或 ABI 变更需同步 catccos"的契约条款。

## 上游改动面

上游改动遵循一条原则：**不注册任何插件时，上游的行为与今天逐字节一致**。改动集中在扩展点与 install 规则，且复用已有构建目标——provider 就是上游已有的聚合共享库，不新建编译目标，MLIR Python CAPI 生成逻辑与 AscendNPU-IR 均按原样使用。

### 1. 编译库：把已有聚合共享库提升为对外 provider

- **现状**：聚合共享库 `libCatlassAggregateCAPI.so` 已 whole-archive 了 TLA 的 pass 与 MLIR，且已在 wheel 内（Python bridge 通过 `DT_NEEDED` 加载它）。
- **改动**：确认导出符号可见（Release 的 strip 不得剥掉）；用 version script 限定导出面；`SOVERSION` 由上游版本派生；install 到 `catlass/lib/` 并生成 CMake config；让上游工具也改为动态链接它。
- **破坏性**：无。该共享库本就存在，只是从"内部使用"变为"对外导出"。

### 2. 头文件：安装内部头与生成头

- **现状**：上游只安装 bc stub、catlass 头与 Python bridge，不安装 MLIR C++ 内部头与 tblgen 生成头。
- **改动**：install `include/**`、私有头 `lib/Passes/PassesInternal.h`、tblgen 生成头；把原本只存在于私有头的 5 个 pass 工厂正式并入 `include/Passes.h`。
- **破坏性**：无。纯新增 install 规则，用独立 install component 承载，不污染运行期 wheel。

### 3. 管线：命名 stage 列表

- **现状**：管线顺序硬编码在 `buildTlaPipeline` 中。
- **改动**：抽出命名 stage 集合与默认顺序，提供"按 stage 序列编排"与"注册插件独有 stage 实现"的接口；`buildTlaPipeline` 改为遍历默认 stage 列表。
- **破坏性**：无。默认 stage 列表与原硬编码顺序逐条一致。

### 4. 管线选择：按 op 派生 + 可选覆盖

- **改动**：编译时检查 lowered module 是否含某插件声明方言的 op，决定用插件序列还是默认序列；编译选项提供 `auto` / `upstream` / 插件名三种取值。
- **破坏性**：无。未注册插件时恒为默认序列；该选择进入缓存键，避免同一份 IR 对应不同管线而撞键。

### 5. ABI 版本符号

- **改动**：新增一个 `extern "C"` 版本函数；上游变更导出面或内部头时递增。
- **破坏性**：无。纯新增符号。

### 6. Python 扩展点

- **现状**：`execution.py` 中 5 处直接调用内部实现（lowering、bridge 路径、模板 bitcode、HIVMC 输入 stamp、缓存键）。
- **改动**：改为"先问已注册插件、无插件走默认"；`catlass.tla.PASSES` 返回插件注册的 pass 名。
- **破坏性**：无。未注册插件时走原有实现，调用点语义不变。

### 7. bitcode 源码扩展

- **现状**：上游已有"声明内联设备源码 → 编译产物并入链接列表 → 源码身份纳入缓存键"的机制，但只服务于用户显式声明。
- **改动**：把该机制泛化到插件贡献——插件按 core-type 贡献设备源码，上游在 JIT 时编译链接，缓存身份由源码内容决定。
- **破坏性**：无。无插件贡献时返回原值。

### 改动清单

新增：

- 插件注册模块（Python 扩展点）。
- 管线 stage 扩展头（命名 stage 列表与插件独有 stage 的实现钩子）。
- ABI 版本符号头。
- CMake config 与导出面限定文件。

改动既有文件：

- `include/Passes.h`：补齐原本只存在于私有头的 pass 工厂声明。
- 管线构建主体：改为遍历命名 stage 列表，默认顺序与原硬编码一致。
- CMake install 规则：新增内部头与共享库的安装。
- `execution.py`：5 个调用点改为先问插件，未注册插件时走原有实现。
- `bc_compile.py`：返回前过一遍 provider 链，无 provider 时返回原值。
