---
title: "在ccec编译器上调用AscendC调试接口"
sidebar_position: 6
类型: "技术方案"
状态: "已完成"
项目: "CATLASS"
日期: "2026-11-10"
---

| 类型 | 状态 | 项目 | 日期 |
| --- | --- | --- | --- |
| 技术方案 | 已完成 | CATLASS | 2026-11-10 |

## 背景

在开发 CATLASS 模板库时，模板化编程思想一直对编译器和调试工具进行挑战，大量调测工具不完全可用。缺乏调测手段，对于开源项目较为不利，外部开发者难以贡献代码。打印是编程学习者最早学会的调试方式，支持它是极为必要的，然而 NPU 上的打印并不像 CPU 一样直接调用 print 函数即可工作。

幸运的是，AscendC 已经有了一套 NPU 上的 print 实现，但并不是开箱即用的。以下即为适配的过程记录。

## 已有实现

设备侧打印在 AscendC 已经有一套实现：`AscendC::printf`。通过逆向相关二进制文件（`libascendc_runtime.a`），发掘出它的原理如下：

> 待补充：逆向的过程

```mermaid
graph LR
A[kernel 源码]-->B[op_compile：Dump 宏未被关闭且使用了打印接口]-->C[op_compile：在 kernel 源码中添加调试初始化相关调用]-->D[ccec 编译]-->E[kernel 二进制]
```

在 CodeGen 的时候，op\_compile 会给 `__global__` 函数增加一个参数 `GM_ADDR buffer`，然后在算子源码开始前增加调用 `AscendC::InitDump(..., buffer, ...)`，将这个地址设定为一个 device 侧的全局变量。此后再经编译注册进入 AscendC 特供框架，算子源码中就可以调用 `AscendC::printf` / `AscendC::DumpTensor` 进行打印或者 Dump。

这个 Dump 过程实际上是对输入数据或 Tensor 进行格式化，然后搬运到 buffer 所指 GM 的位置，这样设备侧信息就能到达一个 host 可触及的位置。在 `libascendc_runtime` 中，存在函数 `PrintAscendKernel`，它可以对 buffer 地址中的内容进行解析打印。

所以，AscendC 设备侧打印的实现，来源于 codegen 以及特供框架的同步作用。当 DUMP 选项开启时，框架要多申请一块内存，要通过 op\_compile 对核函数进行修改，最后在同步流时还要增加解析步骤。

也就是说，AscendC 并不仅仅是对 ccec 基础接口的封装，而是一个功能复杂的全套框架。仅对 AscendC 头文件进行引用，并不能保证所有功能都正常工作。

## 适配

得益于 IDA 反编译工具的帮助，我们得知了这个逻辑。虽然实现不是很优雅，但是我们至少可以通过简单的修改，使直接使用编译器编译出来的算子程序也能进行打印调试。使能这个功能，需要进行如下修改：

1. 打开 `ASCENDC_DEBUG`、`ASCENDC_DUMP` 宏：

```javascript
add_compile_definitions(ASCENDC_DEBUG ASCENDC_DUMP)
```

2. 链接阶段增加对以下库的链接：`ascendc_runtime`、`mmpa`、`profapi`、`error_manager`：

```javascript
link_libraries(ascendc_runtime mmpa profapi error_manager)
```

3. 手动导出 `libascendc_runtime.a` 中的函数定义 —— `PrintAscendKernel`：

```c++
namespace Adx {
void AdumpPrintWorkSpace(const void *workSpaceAddr,
                         const size_t dumpWorkSpaceSize, void *stream,
                         const char *opType);
}
```

4. 核函数定义增加一个参数 `GM_ADDR buffer`，并在所有核函数代码之前调用：

```c++
AscendC::InitDump(false, gmDump, 128 * 1024 * 1024);
```

- `SINGLE_CORE_DUMPSIZE`：单核 Dump 空间大小，1MB；
- `CORE_NUM`：核的数量，注意这里其实是实际的核数（AIC + AIV）。

5. 算子运行完、进行流同步后，调用：

```c++
Adx::AdumpPrintWorkSpace(stream, deviceDump, SINGLE_CORE_DUMPSIZE, aicCoreNum, 2);
```

## 遗留问题

- 最初使用 `PrintAscendKernel` 接口，需要导出如下函数：

```c++
PrintAscendKernel
int CheckLogLevel(int, int) {
    return 1;
}
```

- `PrintAscendKernel` 的最后一个参数不明确含义。目前发现，设置为 `2` 时，对于 `basic_matmul` 才能打印；根据逆向的 C 代码和非 2 时的错误日志，认为与虚拟核号有关。
