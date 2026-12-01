# 个人技术文档站

一个基于 **Docusaurus 3** 的静态技术文档站，构建产物为纯静态 HTML，可直接托管到 GitHub Pages、Nginx、对象存储或任意 CDN。

## 技术栈

- Docusaurus 3.10（React 19）
- `@docusaurus/theme-mermaid` —— Mermaid 图表
- `remark-math` + `rehype-katex` —— 数学公式
- 主题：Classic（文档 + 页面）

## 目录结构

```
./
├─ docs/
│  ├─ index.md                # 文档首页
│  ├─ tla-dist-plugin.md      # CATLASS Python 整合 catccos：需求设计
│  └─ work/                   # 工作文档
├─ src/
│  ├─ pages/index.js          # 首页
│  └─ css/custom.css          # 自定义样式
├─ static/css/katex.min.css   # KaTeX 本地样式（离线可用）
├─ docusaurus.config.js       # 站点配置（mermaid / math / 中文）
└─ sidebars.js                # 侧边栏
```

## 本地开发

```bash
npm install
npm start            # 开发服务器，默认 http://localhost:3000
```

## 构建与部署（静态生成）

```bash
npm run build        # 产出静态文件到 build/
npm run serve        # 本地预览构建结果
```

`build/` 目录是纯静态资源，可直接部署。

## 如何新增一篇文档

1. 在 `docs/` 下新建 `.md` 或 `.mdx` 文件，写好 front matter：

   ```md
   ---
   sidebar_position: 10
   title: 我的新页面
   ---
   ```

2. 若要出现在侧边栏，在 `sidebars.js` 的 `workSidebar` 数组里加入其文档 id。
3. 保存后 `npm start` 即可热更新预览。

## 常用语法速查

- 提示框：`:::tip[标题]` … `:::`
- 标签页：`import Tabs from '@theme/Tabs'` 后使用 `<Tabs><TabItem value="a" label="A">…</TabItem></Tabs>`
- 数学：行内 `$E=mc^2$`，块级 `$$ … $$`
- 图表：```` ```mermaid ```` 代码块
