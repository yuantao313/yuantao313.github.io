---
title: "由编译器语义变更而引起的ATB算子报错"
sidebar_position: 4
类型: "复盘"
状态: "已完成"
项目: "ATB"
日期: "2025-05-10"
---

| 类型 | 状态 | 项目 | 日期 |
| --- | --- | --- | --- |
| 复盘 | 已完成 | ATB | 2025-05-10 |

## 问题现象

ATB 的自定义算子在 **Atlas A2 系列产品**上全部报错，错误码为 507015。

## 问题原因（结论先行）

ccec 编译器将 `UB` 地址空间中 `nullptr` 的立即数表示从 `0` 修改为 `-1`（`0xFFFFFFFF`），而 ATB 算子中存在"用 `nullptr` 占位、经按值传递的指针形参在函数内赋真实地址"的写法--赋值只改了形参副本，调用方的占位指针物化后直接参与寻址，Tiling 数据被写到非法高地址，触发报错。

下面按"现象 -> 背景 -> 根因 -> 修复"的顺序展开分析。

## 问题分析

### 第一步：出错代码在哪里

多数 ATB 算子中都有类似这样的逻辑，用于将 `GM` 上的 Tiling 数据搬运到 `SB`：

```mermaid
graph LR
A[TilingGM]-->B[TilingUB]-->C[TilingSB]
```

以 `dynamic_quant` 算子为例，调用方的代码（`src/kernels/kernels/elewise/dynamic_quant/op_kernel/dynamic_quant.cpp`）是这样的：

```c++
AscendC::TPipe pipe;
__ubuf__ uint8_t *tilingdata_in_ub = nullptr;   // 问题源头：以 nullptr 占位
CopyGmTilingToUb(tilingdata_in_ub, p_tilingdata, sizeof(AsdOps::DynamicQuantTilingData), &pipe);
AscendC::PipeBarrier<PIPE_ALL>();
tilingdata->numCore = (*(__ubuf__ uint32_t *)(tilingdata_in_ub + 0));  // 解引用 tilingdata_in_ub
// ... 继续从 tilingdata_in_ub 读取各字段，并搬运到 SB
```

而被调用的 `CopyGmTilingToUb`（修复前，位于 `src/kernels/kernels/utils/kernel/kernel_utils.h`）是这样的：

```c++
// 注意：tilingInUb 是【按值传递】的指针形参
__aicore__ inline void CopyGmTilingToUb(__ubuf__ uint8_t *tilingInUb, const __gm__ uint8_t *tilingInGm,
                                        size_t tilingSize, AscendC::TPipe *pipe)
{
    uint32_t roundTilingSize = RoundUp(tilingSize, 32);
    AscendC::TBuf<AscendC::TPosition::VECCALC> tilingBuf;
    AscendC::GlobalTensor<uint8_t> tilingGm;

    tilingGm.SetGlobalBuffer((__gm__ uint8_t *)tilingInGm);
    pipe->InitBuffer(tilingBuf, roundTilingSize);

    AscendC::LocalTensor<uint8_t> tilingUb = tilingBuf.Get<uint8_t>();
    AscendC::DataCopy(tilingUb, tilingGm, roundTilingSize);

    tilingInUb = (__ubuf__ uint8_t *)tilingUb.GetPhyAddr();  // 只赋给了形参副本
}
```

问题出在指针语义上，需要先理解 CPU 与 NPU 在地址空间上的差异。

### 第二步：为什么 CPU 上"空指针 = 0"是安全的

传统 CPU 编程中只有 RAM 一个地址空间，可以大致对应 NPU 中的 GM。操作系统通过虚拟内存机制做地址转换：程序申请到的都是虚拟地址，由 OS 负责映射到真实物理内存。

由于从 0 开始的一小段虚拟地址空间被操作系统保留，用户程序实际拿到的地址总是很大的。由此形成两条约定：

1. 用户程序几乎不会真正使用 0 地址；
2. 因此可以用 0 表示"无效地址"，即空指针。

`nullptr` 约定为 `0`，正是建立在这套虚拟地址机制之上。

### 第三步：NPU 缓冲区为什么不适用这套约定

NPU 中 GM 具有与 RAM 类似的特性，但 UB、SB 等本地缓冲区不同：

- Buffer 访问对性能极其敏感；
- NPU 的 Scalar 单元计算速度较慢，无法承担地址转换的开销。

因此这些缓冲区**不做地址转换，指针即物理地址**。这意味着 `0` 在 UB/SB 上是一个完全合法、且经常被用到的地址--在 `0x00000000` 处读写就是实实在在操作物理地址 0。

结论：**在非 GM 缓冲区上，不能用 0 表示空指针。**

### 第四步：编译器变更如何引爆问题

然而在 CPU 习惯的影响下，上面调用方代码中的 `tilingdata_in_ub = nullptr` 正是依赖"空指针为 0"语义的写法，编译器也依赖这一布尔条件做判空优化。

于是某个版本的 ccec 编译器将 `UB` 地址空间中空指针的立即数编码改成了 `0xFFFFFFFF`，意图是让"空指针"变成一个明显非法的地址。

对于本文场景，这一变更的后果是：`CopyGmTilingToUb` 的形参 `tilingInUb` 是**按值传递**的，函数内 `GetPhyAddr()` 的返回值只赋给了形参副本，调用方的 `tilingdata_in_ub` 仍保持占位值不变。于是占位常量被物化为 `0xFFFFFFFF`，调用方紧接着的 `*(__ubuf__ uint32_t *)(tilingdata_in_ub + 0)` 拿着它直接参与寻址。而 UB 总共只有 192KB，向 `0xFFFFFFFF` 读写 Tiling 数据必然越界报错--这就是 507015 的直接来源。

## 修改方案

将 `tilingInUb` 从值传递改为引用传递，使函数内的赋值真正写回调用方：

```diff
--- a/src/kernels/kernels/utils/kernel/kernel_utils.h
+++ b/src/kernels/kernels/utils/kernel/kernel_utils.h
@@ -353,7 +353,7 @@
-__aicore__ inline void CopyGmTilingToUb(__ubuf__ uint8_t *tilingInUb, const __gm__ uint8_t *tilingInGm,
+__aicore__ inline void CopyGmTilingToUb(__ubuf__ uint8_t *&tilingInUb, const __gm__ uint8_t *tilingInGm,
                                         size_t tilingSize, AscendC::TPipe *pipe)

--- a/src/kernels/mixkernels/utils/common/kernel/kernel_utils.h
+++ b/src/kernels/mixkernels/utils/common/kernel/kernel_utils.h
@@ -251,7 +251,7 @@
-__aicore__ inline void CopyGmTilingToUb(__ubuf__ uint8_t *tilingInUb, const __gm__ uint8_t *tilingInGm,
+__aicore__ inline void CopyGmTilingToUb(__ubuf__ uint8_t *&tilingInUb, const __gm__ uint8_t *tilingInGm,
                                         size_t tilingSize, AscendC::TPipe *pipe)
```

这样调用方的 `tilingdata_in_ub` 会被覆盖为 `GetPhyAddr()` 返回的合法 UB 地址，后续寻址不再触碰物化出来的 `0xFFFFFFFF`。若用纯 C 表达，等价于二级指针 `__ubuf__ uint8_t **` 加调用处传 `&tilingdata_in_ub` 的写法。

完整改动见 commit [1e52db2](https://gitcode.com/cann/ascend-transformer-boost/commit/1e52db257f502d191b1c596d1fe8d194f650fbc2?ref=master)。

一个只值一个字符的修复，背后却是编译器语义、地址空间模型、调用约定三者的连锁反应--这也是它值得记录的原因。

## 小结

| 环境 | 地址机制 | 0 地址的含义 |
| --- | --- | --- |
| CPU / GM | 虚拟地址 + OS 转换 | 保留给 OS，可作空指针 |
| NPU UB / SB | 物理地址，无转换 | 合法地址，不可作空指针 |

跨硬件平台编程时，不能默认沿用 CPU 上的语言级约定（如空指针为 0）；同时编译器的这类语义变更也可能悄然改变既有代码的行为，升级工具链时需重点关注。
