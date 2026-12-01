---
sidebar_position: 1
title: CATLASS Python 整合 catccos
---

> 本文从 catccos 当前依赖 CATLASS Python 的哪些能力出发，说明要把两者解耦成"上游 + 插件"需要做什么。

## 背景

涉及两个仓库：

- 上游 **catlass**（`gitcode.com/cann/catlass`），在 catccos 中以子模块 `3rdparty/catlass` 引入；Python 前端位于 `python/tla_dsl`，正式名称 **CATLASS Python**，发布包名 `ascend-catlass`。它提供算子前端、MLIR 编译管线、运行时 JIT 与发布打包。
- 下游 **catccos**（`atomgit.com/cann/catccos`），通信扩展位于 `python/tla_dist_dsl`，对外入口 `catccos.tla_dist`。它提供 `tla_dist` MLIR 方言、通信 lowering、SHMEM 设备代码与 SHMEM 主机运行时。

## 现状：为什么耦合

catccos 以"fork 式融合"的方式复用上游 CATLASS Python：

- 构建期把上游整个 MLIR 工程编进 catccos 自己的 CMake 工程，等于重编了一份 MLIR/LLVM。
- 运行期用 monkey-patch 替换上游编译器的私有函数。
- 编译期靠子进程交换 MLIR 文本，规避双 MLIR 镜像冲突。
- import 期劫持 `catlass` 的模块解析。
- 设备 bitcode 在 CMake 期预链进上游模板。

这些做法依赖上游私有实现细节或直接复制其代码，上游任何重构都会静默失效，产物也无法作为独立包分发。

## catccos 做了什么

把 catccos 的能力逐项列出，每一项都对应一处与上游的耦合：

- **通信算子前端**：`shmem_ptr` / `remote_copy` / `quiet` / `barrier_all`。建在上游 `core_api` / `runtime` 的私有 helper 上；`CopyParams` 继承上游 `CopyParams`；`catccos.tla_dist` 整体重导出 `catlass.tla` 的算子前端。
- **通信 lowering**：4 个 dist pass，负责通信自动同步校验、SHMEM 指针转换、通信 flag 预留与通信操作降级。
- **复用上游编译管线**：复制上游管线主体并在其中重排一个 pass，调用上游约 20 个 pass 工厂，include 上游内部头。
- **设备 bitcode**：`shmem.cpp` 在 CMake 期用 ccec 编译，再 `llvm-link` 预链进上游模板。
- **运行时 metadata**：自带一份 kernel ABI 与 runtime metadata 的生成实现。
- **构建**：用 `add_subdirectory` 复用上游 MLIR 工程。
- **打包与入口**：独立 wheel，import 期劫持 `catlass` 解析到源码树。

## 解耦方案

一条贯穿全部方案的约束：**进程内只能有一份 MLIR 运行时**（MLIR 的类型注册与 pass 注册依赖进程全局态）。上游的 Python bridge 已经通过 `DT_NEEDED` 加载一份聚合共享库，其中已包含 TLA 的 pass 与 MLIR。因此解耦的落点是**复用这份已有的聚合共享库**，而非新建镜像。下面逐项说明。

### 1. 通信算子前端：注册式扩展点

- **要解耦的**：dist 对上游 `core_api` / `runtime` 私有 helper 的依赖，以及 import 期对上游函数的替换。
- **怎么做**：上游提供注册式的扩展点。dist 在 import 时注册自己的通信算子与编译钩子，上游在对应调用点"先问插件、无插件走默认"。注册一次、无窗口期，不再需要"进入 / 退出"式的成对替换。

### 2. 通信 lowering：动态链接上游编译库

- **要解耦的**：dist 的 pass 直接编进上游工程、直接引用上游源码树。
- **怎么做**：上游把已有的聚合共享库提升为对外编译库——安装内部头、用 version script 限定导出面、生成 CMake config。dist 的 pass 编译成独立共享库，通过 `find_package` 找到并动态链接上游编译库，不再 `add_subdirectory`。两者共享同一份 MLIR 镜像。

### 3. 复用上游管线：命名 stage 列表

- **要解耦的**：dist 复制上游管线主体，且必须重排其中一个 pass——通信 flag 的预留声明是"无结果使用"的死 op，会被后续 pass 的死代码消除清掉，因此 flag 预留必须与 flag 降级一起前移。
- **怎么做**：上游把管线拆成**命名 stage 列表**：上游拥有 stage 集合与默认顺序，dist 用同一批 stage 重新编排，并为 dist 独有的 stage 注册自己的实现。上游默认顺序逐字节不变。

### 4. 编译路径：子进程 → 进程内

- **要解耦的**：monkey-patch 替换上游 lowering 函数、靠子进程交换 MLIR 文本。
- **怎么做**：单镜像后，上游的进程内 bridge 可直接跑 dist 注册的 stage。dist 不再替换 lowering 函数，子进程编译器降级为调试与回退路径。原先为子进程边界而存在的三个 patch（lowering 替换、bridge 路径重定向、HIVMC 输入 stamp）随之消失。

### 5. 设备 bitcode：贡献 stub，而非预链模板

- **要解耦的**：dist 在 CMake 期编译并预链模板，导致上游的缓存键认不出这批产物。
- **怎么做**：上游已有"声明内联设备源码、把编译产物 append 进链接列表、并把源码身份纳入缓存键"的机制。把它从"用户声明"泛化到"插件贡献"：dist 按 core-type 贡献 shmem stub，由上游在 JIT 时编译并链接，缓存身份由源码内容决定。dist 不再自带模板解析与缓存逻辑，模板保持纯净。

### 6. 运行时 metadata：复用上游实现

- **要解耦的**：dist 自带一份 kernel ABI / runtime metadata 生成实现。
- **怎么做**：dist 删除副本，复用上游同镜像内的实现。Python 侧的数据模型保持不变。

### 7. 打包与入口：独立可分发的包

- **要解耦的**：import 期劫持 `catlass` 解析、依赖源码树布局。
- **怎么做**：唯一 import 入口为 `catccos.tla_dist`；删除模块解析劫持；统一上游依赖包名；声明依赖上游 wheel，不重复打包上游产物。

## 目标架构

```mermaid
flowchart TD
  subgraph Upstream["ascend-catlass（上游）"]
    AGG["聚合共享库<br/>TLA passes + MLIR（单镜像 provider）"]
    HDR["catlass/include/**（内部头 + 生成头）"]
    BRIDGE["Python bridge"]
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

## 端到端用户体验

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

这里的 `catlass.tla` 是算子前端，`catccos.tla_dist` 提供 `shmem_ptr` / `remote_copy` / `quiet` / `barrier_all` 通信操作与 `compile`、SHMEM 主机侧运行时。`tla_dist.compile` 在进程内调用上游 lowering，自动跑 dist 管线并选用含 shmem 的设备模板；执行用 `block_num` 指定 AIC 数量。

## 实施步骤

| 阶段 | 内容 | 验证 |
| --- | --- | --- |
| **Phase 0** 上游最小放开（独立 PR） | 提升聚合共享库为对外编译库；装内部头 + 生成头；命名 stage 扩展点 + ABI 版本符号；插件注册与 bitcode provider | 上游自测全绿；`/proc/self/maps` 只有一份 provider；`import catlass` 后 lowering 正常 |
| **Phase 1** dist 构建切换 | 删 `add_subdirectory` 改 `find_package`；pass 库改共享库；pipeline 改命名 stage | 构建通过；dist lit 全绿，MLIR 文本与改造前逐字节比对 |
| **Phase 2** Python 扩展点 + 进程内 lowering | dist 注册插件，删 monkey-patch；主路径进程内 | `pytest` 通过；dist kernel 端到端编译产物一致；无跨镜像崩溃 |
| **Phase 3** 全 JIT bitcode | shmem stub 进 wheel，注册 bitcode provider | 清缓存后 import 触发 JIT，产出含 shmem 符号的模板 |
| **Phase 4** 单入口打包 + 清理 | wheel 单入口、删模块解析劫持、统一包名 | 干净 venv 安装后 `import catccos.tla_dist` 可用；本文示例可运行 |
| **Phase 5** 绿色协同守护（CI） | 自动 bump 上游 commit → 重跑 dist 构建/测试 | 捕获 ABI / stage 顺序漂移 |

**落地节奏**：上游 PR 先行（Phase 0 可独立验证合并），dist 随后按 provider 契约切换。**交付物含上游接口契约文档**：导出符号面、命名 stage 集合与默认顺序、ABI 版本符号、插件与 bitcode provider 注册接口，以及"stage 或 ABI 变更需同步 dist"的契约条款。

## 上游改动面

改动集中在扩展点与 install 规则，全部复用已有目标（provider 就是已有的聚合共享库，MLIR Python CAPI 生成逻辑与 AscendNPU-IR 均按原样使用）。

新增文件：

- 插件注册模块（Python 扩展点）。
- 管线 stage 扩展头（命名 stage 列表与 dist 独有 stage 的实现钩子）。
- ABI 版本符号头。
- CMake config 与导出面限定文件。

改动既有文件：

- `include/Passes.h`：补齐原本只存在于私有头的 pass 工厂声明。
- 管线构建主体：改为遍历命名 stage 列表，默认顺序与原硬编码一致。
- CMake install 规则：新增内部头与共享库的安装。
- `execution.py`：5 个调用点改为先问插件，未注册插件时走原有实现。
- `bc_compile.py`：返回前过一遍 provider 链，无 provider 时返回原值。
