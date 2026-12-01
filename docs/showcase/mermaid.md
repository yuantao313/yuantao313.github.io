---
sidebar_position: 5
title: Mermaid 图表
---

# Mermaid 图表

在 `markdown.mermaid = true` 且启用 `@docusaurus/theme-mermaid` 后，直接用 ` ```mermaid ` 代码块即可绘制图表，无需图片。

## 流程图

```mermaid
flowchart LR
    A[需求] --> B{评审通过?}
    B -- 是 --> C[开发]
    B -- 否 --> A
    C --> D[测试]
    D --> E[发布]
```

## 时序图

```mermaid
sequenceDiagram
    participant U as 用户
    participant W as 前端
    participant S as 服务端
    U->>W: 点击提交
    W->>S: POST /api/order
    S-->>W: 201 Created
    W-->>U: 显示成功
```

## 甘特图

```mermaid
gantt
    title 项目排期
    dateFormat  YYYY-MM-DD
    section 设计
    需求分析      :a1, 2026-01-01, 7d
    原型设计      :a2, after a1, 10d
    section 开发
    编码          :b1, after a2, 20d
    联调          :b2, after b1, 5d
```

## 类图

```mermaid
classDiagram
    class Animal {
        +String name
        +eat()
    }
    class Dog {
        +bark()
    }
    class Cat {
        +meow()
    }
    Animal <|-- Dog
    Animal <|-- Cat
```

## 饼图

```mermaid
pie title 访问来源
    "搜索引擎" : 55
    "直接访问" : 25
    "社交媒体" : 20
```
