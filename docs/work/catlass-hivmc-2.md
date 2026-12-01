---
title: "CATLASS Python集成hivmc编译器"
sidebar_position: 7
类型: "技术方案"
状态: "已完成"
项目: "CATLASS"
日期: "2026-11-10"
---

| 类型 | 状态 | 项目 | 日期 |
| --- | --- | --- | --- |
| 技术方案 | 已完成 | CATLASS | 2026-11-10 |

## 背景

dsl 目前的编译链路：

```mermaid
graph LR
A["DSL 前端"]-- "TLA 编译桥" -->B["TLA.mlir"]
B-- "TLACompileBridge" -->C["HIVM.mlir"]
C-- "hivmc" -->D["LLVM IR"]
D-- "ccec" -->E["二进制"]
```

其中 `Python Wheel` 提供 DSL 前端与 NPUIR 函数库（供 bridge 做 lowering）；`CANN Package` 提供 NPUIR 可执行工具，`hivmc` 即来自这里。

当前做法是：从源码编译 NPUIR 函数库，却用 CANN 里打包的 hivmc 编出 kernel 二进制。这种组合风险大且难维护：

- **版本错配**：想用 NPUIR 新特性（如新指令），自己编新函数库即可；但 CANN 里的 hivmc 可能落后于该特性所在版本，认不出新指令。
- **版本矩阵膨胀**：为兼容就得持续跟进依赖版本。一个 wheel 只能依赖一个版本，跨代过大仍可能不兼容；改用兼容矩阵、编多个版本，包数量随兼容性要求增长，还给用户引入判断版本的步骤。

hivmc 现已开源，因此把它一并构建进 dsl 包（保证配套且最新），并以**进程内**方式接入编译流程，顺带省掉外部进程与文本往返。

## 方案

hivmc 结构很简单：一个 main 入口 + 一个编译入口函数库。据此有两种落地方式：

1. **可执行文件入包**：把 hivmc 二进制放进 dsl 的 bin 目录，用环境变量覆盖 CANN 的 hivmc。实现极简，打包时复制即可。
2. **编译库入桥**：hivmc 的 main 调用内部接口 `HIVMCCompile`，可把该库静态链进 TLA bridge，原调用 hivmc 处改为直接调此接口。一劳永逸，原理类似 bisheng-compile。

取方案 2，方案 1 作为备选。

## hivmc 工作流程

入口程序的核心逻辑可归纳为三步：

- **parse options**：解析命令行参数，构造编译配置；
- **load op**：读入并解析 MLIR，得到 `ModuleOp`；
- **runHIVMCCompile**：对 `ModuleOp` 执行完整编译。

**关键点**：`bishengir::runHIVMCCompile` 是 hivmc 内部真正的编译入口，由 hivmc 的**编译库**提供。改造前 bridge 只做"拼命令行 + 起外部 `hivmc-a5` 进程"，`runHIVMCCompile` 随那个进程一起跑，**bridge 自身并没有它**；改造要做的就是把该编译库链进 `_mlir.so`。

bridge 用到的核心接口（来自 `bishengir/Tools/hivmc/HIVMC.h` 与 `Config.h`）：

```c++
// 不解析命令行，直接取默认配置
static HIVMCMainConfig HIVMCMainConfig::createFromCLOptions();
// 链式覆盖配置项
HIVMCMainConfig &HIVMCMainConfig::targetBackend(std::string target);
HIVMCMainConfig &HIVMCMainConfig::setOutputFile(const std::string &file);
HIVMCMainConfig &HIVMCMainConfig::setExtraDeviceBCPaths(const std::vector<std::string> &paths);
HIVMCMainConfig &HIVMCMainConfig::compileHIVM(bool compile);
// 执行编译（A5 场景内部再分发到 runHIVMCCompileA5）
mlir::LogicalResult bishengir::runHIVMCCompile(mlir::ModuleOp module, HIVMCMainConfig config);
```

## 改造前后

原链路本质是一次"落盘 + 起进程 + 再解析"：lowering 产出 HIVM MLIR 后写文件，启动外部 hivmc 子进程，子进程再读文件、解析成 `ModuleOp` 后编译。

改造把它收进 `_mlir.so`，变成**一次 C++ 调用**：同一次调用内依次完成 lowering、选模板 bitcode/校验/属性 stamp、`runHIVMCCompile`。`ModuleOp` 只是该调用内的局部对象，**不落文本、不回 Python、无需跨调用传句柄**。

```mermaid
flowchart LR
  subgraph BEFORE["改造前：外部 hivmc-a5 进程"]
    b1["① TLA 降级<br/>[Python]"] --> b2["② 写 MLIR 到文件"] --> b3["③ 起子进程<br/>[Python]"] --> b4["④ 读文件解析 ModuleOp"] --> b5["⑤ runHIVMCCompile"] --> b6["⑥ bisheng → kernel.o"]
  end
  subgraph AFTER["改造后：单一 C++ 入口"]
    a1["① TLA 降级 → 内存 ModuleOp<br/>[bridge]"] --> a2["② 选模板 BC / 校验 / stamp<br/>[bridge]"] --> a3["③ runHIVMCCompile(ModuleOp)<br/>[bridge + hivmc lib]"] --> a4["④ bisheng → kernel.o"] --> a5["⑤ 落盘 lowered.mlir"]
  end
```

## 主要修改

**1. 链接（****`csrc/mlir/CMakeLists.txt`****）**

按 hivmc 自身工具的链接清单（`AscendNPU-IR/bishengir/tools/hivmc/CMakeLists.txt`，去掉纯 Triton 部分），补链编译库 `BiShengIRHIVMCLib`（A5 为 `BiShengIRHIVMCLibA5`）及依赖闭包，使 `_mlir.so` 能直接调用 `runHIVMCCompile`：

```javascript
set(CATLASS_DSL_HIVMC_REQUIRED_LIBS
    BiShengIRHIVMCLib                      # runHIVMCCompile / runHIVMCCompileA5
    BiShengIRHIVMDialect BiShengIRHIVMTransforms BiShengIRHIVMToStandard
    BiShengIRHACCPipelines BiShengIRHACCTransforms BiShengIRHACCUtils
    BiShengIRHFusionTransforms BiShengIRHFusionDialect
    BiShengIRFuncToLLVM BiShengIRToLLVMIRTranslationRegistration
    ...)                                   # 其余为方言/转换/翻译依赖闭包
```

**2. C++ 入口（****`TypeBridge.cpp`**** / ****`HivmcCompile.cpp`****）**

新增单一进程内入口，一次调用内完成 lower -> 选模板 bitcode 与 print ABI 校验 -> 原地 stamp -> `runHIVMCCompile`：

```c++
py::dict lowerAndCompile(MlirModule cModule, py::dict opt) {
    py::dict lower = lowerToMlir(cModule, /* print flags */);   // 复用既有 lowering（原地改 module）
    if (!lower["success"].cast<bool>()) return lower;           // 失败直接返回诊断
    ModuleOp module = moduleFromCapsule(cModule);               // 局部 ModuleOp，不出本函数

    // 依 runtime_metadata 选模板 BC（bc_dir / cce_arch）+ print ABI 校验 + 原地 stamp
    // compileOptions：bitcode_paths = 模板 + extra；compile_hivm = (kernel_mode == "mix")
    HivmcCompileResult c = runHivmcCompileToKernelModule(module, compileOptions);

    return lower;   // 合并 success / compile_error / diagnostics / compiler_output
}
```

**3. Python 桥（****`compiler_bridge.py`****）**

lowering 与编译收敛为一次调用，返回 lowered 文本、元数据与编译结果：

```py
# 改造前：两次调用，且 lower 只回文本
lowered = ext.lower_to_mlir(module, ...)
ext.compile_to_kernel(lowered_text, {...})

# 改造后
out = ext.lower_and_compile(module, {"output_file": str(output_path), "target": target,
    "bc_dir": bc_dir, "cce_arch": cce_arch, "attr_map": attr_map, "print_marker": print_marker,
    "extra_bitcode_paths": extra_bitcode_paths, "append_bisheng_options": ...})
# out: {"lowered_mlir", "runtime_metadata", "success" / "compile_error" / "diagnostics"}
```

**4. 主流程（****`execution.py`****）**

去掉外部子进程与临时输入文件，改为先编 extern 源、再单次内存调用，lowered 文本仅用于落盘：

```py
user_bitcodes = _compile_extern_sources(...)          # 与 lowering 无关，可提前完成
out = lower_and_compile_tla_module(lowered.module, output_path=kernel_binary_path,
    bc_dir=bc_dir, cce_arch=cce_arch, attr_map=..., print_marker=...,
    extra_bitcode_paths=[str(p) for p in user_bitcodes], append_bisheng_options=...)
mlir_path.write_text(out.lowered_mlir)                 # 落盘 lowered.mlir（缓存 / --keep）
if not out.compile_ok:
    raise TlaKernelCompileError("In-process hivmc compile failed.", diagnostics=out.diagnostics)
```

## 缓存、收益与回退

- **缓存**：仍只落盘 `lowered.mlir`（缓存命中重建运行时对象、`--keep` 导出都依赖它）；不再生成 hivmc 临时输入文件，也不回读。`cache_key`、manifest、`kernel.o` 结构不变，本优化只作用于冷编译，与磁盘缓存正交叠加。
- **收益**：省掉外部 hivmc 子进程与一趟文本/文件往返，降低每次真实编译开销；hivmc 与自研库同源同版本，消解背景中的版本错配与矩阵膨胀风险。
- **权衡**：合并为单一调用后，`ModuleOp` 生命周期仅限本次调用，**不引入全局表或跨调用句柄，没有释放与悬空问题**；代价是模板 bitcode 选型与 print ABI 校验下移到 C++（Python 侧传 `bc_dir` / `cce_arch` / 属性映射 / marker）。人类可读文本仅在落盘或诊断时按需生成，不进热路径。
- **回退**：混核/非混核、print/debug 等差异仍由 lowering 产出的运行时元数据决定，行为与原来一致；无法走内存单入口的场景（命令行回退、旧版 bridge）保留原文本实现，功能不回归。
