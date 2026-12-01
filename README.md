# Docusaurus 能力演示站

一个基于 **Docusaurus 3** 的静态技术文档站，用来演示「用各种语法做出不同展示效果」的能力：
Markdown 扩展语法、MDX 组件、Mermaid 图表、KaTeX 数学公式、代码块增强、标签页、提示框等，全部 **构建为纯静态 HTML**。

## 技术栈

- Docusaurus 3.10（React 19）
- `@docusaurus/theme-mermaid` —— Mermaid 图表
- `remark-math` + `rehype-katex` —— 数学公式
- 主题：Classic（文档 + 博客 + 页面）

## 目录结构

```
./
├─ docs/
│  ├─ intro.mdx                     # 首页文档 / 能力总览
│  └─ showcase/
│     ├─ markdown-basics.md         # Markdown 基础与扩展语法
│     ├─ admonitions.mdx            # 提示框 note/tip/info/warning/danger
│     ├─ code-blocks.mdx            # 代码块标题/行高亮/行号/diff
│     ├─ tabs.mdx                   # 标签页（多包管理器/多语言）
│     ├─ mermaid.md                 # 流程图/时序图/甘特图/类图/饼图
│     ├─ math.md                    # KaTeX 行内与块级公式
│     ├─ details.mdx                # 折叠区块 Details
│     ├─ mdx-components.mdx         # 嵌入交互式 React 组件
│     └─ assets.mdx                 # 图片/视频/iframe
├─ blog/                            # 博客（示例文章）
├─ src/
│  ├─ components/DemoWidget/        # 交互式 React 组件（计数器+取色器）
│  ├─ pages/index.js                # 首页
│  └─ css/custom.css                # 自定义样式
├─ static/css/katex.min.css         # KaTeX 本地样式（离线可用）
├─ docusaurus.config.js             # 站点配置（mermaid / math / 中文）
└─ sidebars.js                      # 侧边栏
```

## 本地开发

```bash
npm install
npm start            # 开发服务器，默认 http://localhost:3000
```

## 构建与部署（静态生成）

```bash
npm run build        # 产出静态文件到 build/
npm run serve        # 本地预览构建结果，默认 http://localhost:3000
```

`build/` 目录是纯静态资源，可直接部署到 GitHub Pages、Nginx、对象存储（OSS/S3）或任意 CDN。

## 能力演示清单

| 页面 | 演示内容 |
| --- | --- |
| Markdown 语法 | 标题、列表、表格、任务列表、引用、脚注、代码 |
| 提示框 Admonitions | note / tip / info / warning / danger，自定义标题用 `:::tip[标题]` |
| 代码块增强 | `title=` 标题、`{1,3-4}` 行高亮、`showLineNumbers`、diff |
| 标签页 Tabs | 多包管理器、多语言，`groupId` 联动 |
| Mermaid 图表 | 流程图、时序图、甘特图、类图、饼图 |
| 数学公式 | KaTeX 行内 `$...$` 与块级 `$$...$$` |
| 折叠区块 | 原生 `<details>` 与 `@theme/Details` |
| MDX 与组件 | 在文档中嵌入交互式 React 组件 |
| 媒体资源 | 图片、`<video>`、`<iframe>` |

## 如何新增一篇文档

1. 在 `docs/showcase/` 下新建 `.md` 或 `.mdx` 文件，写好 front matter：

   ```md
   ---
   sidebar_position: 10
   title: 我的新页面
   ---
   ```

2. 若要出现在侧边栏，在 `sidebars.js` 的 `showcaseSidebar` 数组里加入其文档 id（如 `showcase/我的文件名`）。
3. 保存后 `npm start` 即可热更新预览。

## 常用语法速查

- 提示框：`:::tip[标题]` … `:::`
- 标签页：`import Tabs from '@theme/Tabs'` 后使用 `<Tabs><TabItem value="a" label="A">…</TabItem></Tabs>`
- 数学：行内 `$E=mc^2$`，块级 `$$ … $$`
- 图表：```` ```mermaid ```` 代码块
- 组件：`import DemoWidget from '@site/src/components/DemoWidget'` 后直接 `<DemoWidget />`
