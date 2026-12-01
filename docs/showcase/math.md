---
sidebar_position: 6
title: 数学公式
---

# 数学公式（KaTeX）

借助 `remark-math` + `rehype-katex`，Docusaurus 可以直接渲染 LaTeX 公式，且是**构建时静态渲染**，无需运行时加载。

## 行内公式

质能方程 $E = mc^2$ 是狭义相对论的核心结论。圆的面积是 $S = \pi r^2$。

## 块级公式

$$
\int_{-\infty}^{\infty} e^{-x^2}\,dx = \sqrt{\pi}
$$

## 多行对齐

$$
\begin{aligned}
\nabla \cdot \mathbf{E} &= \frac{\rho}{\varepsilon_0} \\
\nabla \cdot \mathbf{B} &= 0 \\
\nabla \times \mathbf{E} &= -\frac{\partial \mathbf{B}}{\partial t} \\
\nabla \times \mathbf{B} &= \mu_0\mathbf{J} + \mu_0\varepsilon_0\frac{\partial \mathbf{E}}{\partial t}
\end{aligned}
$$

## 矩阵

$$
\mathbf{A} =
\begin{pmatrix}
a_{11} & a_{12} & a_{13} \\
a_{21} & a_{22} & a_{23} \\
a_{31} & a_{32} & a_{33}
\end{pmatrix}
$$

## 求和与分式

$$
\sum_{i=1}^{n} i = \frac{n(n+1)}{2}
$$
