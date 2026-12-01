---
title: "ATB支持带Stride的Tensor"
sidebar_position: 5
类型: "技术方案"
状态: "已完成"
项目: "ATB"
日期: "2025-02-24"
---

| 类型 | 状态 | 项目 | 日期 |
| --- | --- | --- | --- |
| 技术方案 | 已完成 | ATB | 2025-02-24 |

## 背景

框架侧默认 Tensor 是连续的，但很多场景会产生**非连续视图**：`transpose`/`permute`、切片、`reshape` 后的部分维度、per-channel 量化的 scale 广播等。此前 MKI 的 `TensorDesc` 只描述 dims，没有 stride 与 offset，框架无法表达"这块内存我是斜着看的"，只能由调用方在上设备前做一次 `contiguous()` 拷贝--多一次全量搬运，还改变了算子真正看到的内存布局。

要让算子支持带 stride 的 Tensor，第一步是让**描述层**能表达 stride，其次是给出"连续/非连续"的判定，最后是性能上不要为这个新增字段付出全局代价。本文按这三步记录。

## 描述层：`TensorDesc` 增加 strides 与 offset

commit [`8f3a9d6`](https://gitcode.com/cann/ascend-boost-comm/commit/8f3a9d6ca955c58fe7ff56116b7c173b918ee8b8?ref=master)（2025-02-24）在 `src/include/mki/tensor.h` 中为 `TensorDesc` 增加了两个字段：

```c++
struct TensorDesc {
    TensorDType dtype = TENSOR_DTYPE_UNDEFINED;
    TensorFormat format = TENSOR_FORMAT_UNDEFINED;
    Mki::SVector<int64_t> dims;
    Mki::SVector<int64_t> strides;   // 新增
    int64_t offset = 0;              // 新增
    // ...
};
```

语义沿用 PyTorch：

- `strides[i]` 表示第 `i` 维下标加 1 时，在底层 storage 上跨过的**元素个数**；
- `offset` 是视图起点相对 storage 起点的元素偏移；
- `strides` 为空表示"连续"--这是对既有调用方的兼容约定，老代码不填 strides，行为与从前一致。

两个字段只描述"怎么看"，不描述"占多大"：`Numel()` 仍由 dims 计算；`data` 已经是加上 offset 之后的视图首地址（torch 扩展里直接取 `atTensor.data_ptr()`），`offset` 只是随描述一起带给内核的元信息，避免两处叠加计算。

需要说明的现状边界：`LaunchParam::AddInTensor(const aclTensor *)` 走 `ConvertAclTensorToMkiTensor`，它只填 dims / format / dtype，**不填 strides 与 offset**。也就是说 ATB 正式调用路径（aclnn）上的 Tensor 目前恒为"连续"，stride 信息只在 torch 扩展（`MKI_TORCH` / `OpTest`）路径上被真正填入--这条能力先服务于验证，再逐步向正式路径推进。

## Check：如何判定一个 Tensor 是否连续

只在描述层加字段是不够的，算子需要知道"要不要走 stride 分支"，因此需要一个权威的判定。commit [`b4f9e17`](https://gitcode.com/cann/ascend-boost-comm/commit/b4f9e1744a504b6972354dcc6f98c4796c5763df?ref=master)（2025-03-04）为 `TensorDesc` / `Tensor` 增加了 `IsContiguous()`，同时在 torch 扩展里把 `at::Tensor` 的 stride 与 storage\_offset 一并带过来、补了单测。

当前的实现（经后续几次修改定稿）：

```c++
bool TensorDesc::IsContiguous() const
{
    if (offset != 0) {
        return false;                                  // 有偏移必然不是从头开始的连续块
    }

    if (Numel() <= 0) {
        MKI_LOG(WARN) << "Tensor size is overflow or tensor dims is invalid, regard it as contiguous tensor";
        return true;
    }

    if (strides.empty()) {
        MKI_LOG(WARN) << "Strides is empty, regard it as contiguous tensor";
        return true;
    }

    if (strides.size() != dims.size()) {
        MKI_LOG(WARN) << "Strides size is different from dims size, regard it as contiguous tensor";
        return true;
    }

    int64_t nextStride = 1;
    for (size_t revIdx = 1; revIdx <= strides.size(); revIdx++) {
        size_t idx = strides.size() - revIdx;
        if (strides[idx] != nextStride) {
            return false;                              // 逐维对上才算连续
        }
        nextStride *= dims[idx];
    }
    return true;
}
```

几个设计点：

- **逆序推导**：从最内维往外推，"第 i 维应有的 stride" = 比它更内层的所有维度元素数之积。逆序遍历不必先算总 numel，一遍 `O(rank)` 即可；
- **类型用 ****`int64_t`**：早期版本用 `uint32_t nextStride`，维度乘积超过 2\^32 就会溢出误判连续，[`9fce8ed`](https://gitcode.com/cann/ascend-boost-comm/commit/9fce8ed1530e2b149dbdd000fb1baeff3a10013a?ref=master) 顺手改掉了；
- **`offset != 0`**** 直接判非连续**：这条是 [`88deae8`](https://gitcode.com/cann/ascend-boost-comm/commit/88deae804da90e4a78c104c9a5584c78b6991a1c?ref=master) 补的。哪怕 strides 完全规整，视图起点不在 storage 首地址时，内核按"连续"去寻址仍会读错；
- **不满足前提时"宽容"地当作连续**：`strides` 为空、与 dims 长度不一致、numel 非法这三种情况都 `return true`，只打 `WARN`。这是刻意的取舍--aclnn 路径压根不填 strides，若这里判非连续，全部既有算子会一起失败；宽容 + 告警既能保证兼容，又能在日志里被定位。[`89993bf`](https://gitcode.com/cann/ascend-boost-comm/commit/89993bf8d6bf1f88d4a891aa2f755e33fb1b2a04?ref=master) 把这几个日志从 `ERROR` 降为 `WARN`，语义才自洽。

对应的单元测试（`tests/unittest/common/tensor_test.cpp`）覆盖了四个边界，也正好是这份约定的可执行文档：

```c++
TEST(IsContiguousTest, EmptyStridesTest) {
    Mki::TensorDesc td;
    td.dims = {1, 2, 3};
    td.strides = {};
    EXPECT_TRUE(td.IsContiguous());
}

TEST(IsContiguousTest, ContiguousStridesTest) {
    Mki::TensorDesc td;
    td.dims = {1, 2, 3};
    td.strides = {6, 3, 1};
    EXPECT_TRUE(td.IsContiguous());
}

TEST(IsContiguousTest, NotContiguousStridesTest) {
    Mki::TensorDesc td;
    td.dims = {1, 2, 3};
    td.strides = {8, 4, 1};
    EXPECT_TRUE(!td.IsContiguous());
}

TEST(IsContiguousTest, NotContiguousOffsetTest) {
    Mki::TensorDesc td;
    td.dims = {1, 2, 3};
    td.strides = {6, 3, 1};
    td.offset = 10;
    EXPECT_TRUE(!td.IsContiguous());
}
```

## 测试框架

验证算子对 stride 的支持，测试框架必须能在 NPU 上构造出**非连续 Tensor**。

难点在于：CPU 上用 `as_strided` 或切片造出带 stride 的 Tensor 后，`.npu()` 搬运时 stride 信息会丢失--跨设备搬运只支持连续数据，torch\_npu 会隐式做一次 `contiguous()` 拷贝。算子拿到的实际上是连续化的数据，等于没有测到 stride 路径。

因此在 NPU 上构造 Tensor 时，需要把 Tensor 所属的**大 Tensor**（原始连续 storage）搬运过去，再在设备侧用 `as_strided(shape, stride, storage_offset)` 从大 Tensor 中切出带 stride 的小 Tensor。视图本身不跨设备，只搬运它引用的底层数据。

对应地，`OpTest.execute` 的实现如下：

```py
def execute(self, in_tensors, out_tensors, envs=None, original_tensors={}):
    npu_device = self.__get_npu_device()
    torch_npu.npu.set_device(npu_device)
    # ...

    # 1) 先把各视图所属的大 Tensor 搬上 NPU。
    #    多个视图可能共享同一 storage，而 .npu() 每次都会生成独立拷贝、
    #    破坏共享关系，因此按 id() 去重：同一个原始 Tensor 只搬运一次。
    original_tensors_npu = {}
    original_tensors_npu_id_map = {}
    for idx, tensor in original_tensors.items():
        if id(tensor) not in original_tensors_npu_id_map:
            original_tensors_npu_id_map[id(tensor)] = tensor.npu()
        original_tensors_npu[idx] = original_tensors_npu_id_map[id(tensor)]

    # 2) 输入：非连续的视图在设备侧用 as_strided 重建；连续的直接搬运
    in_tensors_npu = []
    for idx, tensor in enumerate(in_tensors):
        if not tensor.is_contiguous():
            original_tensor_npu = original_tensors_npu[idx]
            actual_tensor_npu = original_tensor_npu.as_strided(
                tensor.shape,
                tensor.stride(),
                tensor.storage_offset(),
            )
            in_tensors_npu.append(actual_tensor_npu)
        else:
            in_tensors_npu.append(tensor.npu())

    # 3) 输出同理；元素为 int 时表示与某个输入共享（in-place），
    #    直接复用该输入在 NPU 上的 Tensor
    out_tensors_npu = []
    for idx, tensor in enumerate(out_tensors):
        idx += len(in_tensors)  # original_tensors 按"先输入、后输出"全局编号
        if isinstance(tensor, int):
            out_tensors_npu.append(in_tensors_npu[tensor])
        elif not tensor.is_contiguous():
            original_tensor_npu = original_tensors_npu[idx]
            actual_tensor_npu = original_tensor_npu.as_strided(
                tensor.shape,
                tensor.stride(),
                tensor.storage_offset(),
            )
            out_tensors_npu.append(actual_tensor_npu)
        else:
            out_tensors_npu.append(tensor.npu())
```

几个值得注意的点：

- **搬运次数**：每个 storage 只 H2D 一次，`as_strided` 是纯元数据操作，不复制数据；大 Tensor 搬上去后，上面所有的视图在设备侧都是零拷贝的。
- **共享关系还原**：CPU 侧两个 view 指向同一块内存，在 NPU 侧也必须如此。这正是第 1 步按 `id(tensor)` 去重的原因--不去重的话，`.npu()` 会产生两份独立拷贝，算子里共享 buffer 的语义就变了。
- **调用方约定**：测试用例除了传 `in_tensors`/`out_tensors`，还要把视图所属的大 Tensor 通过 `original_tensors` 传入；编号规则是先 `in_tensors`、后 `out_tensors` 的全局下标（第 3 步中的 `idx += len(in_tensors)` 即对应于此）。

## 性能问题：`SVector<int64_t>` 换成 `std::vector<int64_t>`

描述层加完字段之后，全量算子出现严重劣化--不是某个算子的算法变慢了，而是**启动路径的固定开销**被放大了。最终的修法是把 `strides` 从 `SVector<int64_t>` 换回 `std::vector<int64_t>`（commit [`7d1b47b`](https://gitcode.com/cann/ascend-boost-comm/commit/7d1b47b9d624d7ed9b1e343e58cebc96866e9d26?ref=master)，2025-03-19），根因要从 `SVector` 的实现方式上找。

`SVector` 是为"小维度向量"设计的定长内联容器：

```c++
template <class T, std::size_t MAX_SIZE = DEFAULT_SVECTOR_SIZE>  // 默认 48
class SVector {
public:
    constexpr SVector() : size_(0)
    {
        for (std::size_t i = 0; i < MAX_SIZE; ++i) {
            storage_[i] = T{};          // 构造即把 48 个槽全部清零
        }
    }
    T &operator[](std::size_t i)
    {
        if (size_ == 0 || i >= size_) {
            throw std::out_of_range("out of range");   // 每次访问都带越界检查与异常路径
        }
        return storage_[i];
    }
private:
    T storage_[MAX_SIZE + 1];           // 内联数组：int64 下为 49 * 8 = 392 字节
    std::size_t size_{0};
};
```

把这套容器用在 `TensorDesc::strides` 上会带来三层放大：

1. **结构体尺寸**：`sizeof(SVector<int64_t>)` = 392 + 8 = **400 字节**，而 `std::vector<int64_t>` 只有 24 字节。`TensorDesc` 从约 440 字节涨到约 816 字节，`Tensor` 从约 464 涨到约 840。
2. **批量放大**：`LaunchParam` 内部是两个 `SVector<Tensor>`（容量 48，`storage_[49]`）。按上面的尺寸，`LaunchParam` 从约 44 KB 涨到约 82 KB；而它的默认构造要给 2 \* 48 个 `Tensor` 逐个默认构造，每个 `Tensor` 又含 `dims`/`strides` 两个 `SVector`，仅零初始化就是**上万次 int64 写**。
3. **拷贝与访问**：`SVector` 没有真正的移动语义（内联数组的 move 就是整块拷贝），`LaunchParam` 的拷贝构造逐 Tensor 赋值，每次算子调用都要搬几十 KB；元素访问还带 `CHECK_BOUND` 分支与抛出路径，热路径上不可忽略。

关键在于**所有算子都要经过 ****`LaunchParam`**，所以代价是全局的、与算法规模无关--小算子上尤其明显，表现就是"全量算子一起劣化"。

修复只改了一行类型：

```diff
-    Mki::SVector<int64_t> strides;
+    std::vector<int64_t> strides;
```

`dims` 保留 `SVector`：它处在几乎每个接口的热路径上、维度天然有限，按值传递时省掉一次堆分配仍然划算；而 `strides` 大概率是空（只有 torch 侧的非连续场景才填），用一个 400 字节的内联数组去承载"通常是空"的字段，正是这次劣化的根源。

## 小结

| 环节 | 动作 | 关键点 |
| --- | --- | --- |
| 描述层 | `TensorDesc` 增加 `strides`  与 `offset`（`8f3a9d6`） | 空 strides 视为连续，兼容既有调用方；aclnn 路径暂不填 |
| 判定 | `IsContiguous()`（`b4f9e17` 起，多次修正） | 逆序推导期望 stride；`offset != 0` 即非连续；异常输入宽容 + WARN |
| 验证 | `OpTest` 在设备侧 `as_strided` 重建视图 | 搬大 Tensor 一次，视图零拷贝；按 `id()` 去重保住共享语义 |
| 性能 | `SVector` -> `std::vector`（`7d1b47b`） | 400 字节内联数组，摊到每个 Tensor、每次 launch，是全局劣化的来源 |

两条经验值得记住：一是**给公共结构体加字段要看它的尺寸放大效应**，`TensorDesc` 这种被批量按值拷贝的类型尤其敏感；二是**"宽容判定 + 告警"是兼容期的正确姿势**，但日志级别要从 `ERROR` 降下来，否则真正的错误会被淹没在噪音里。
