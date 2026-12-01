// @ts-check
// Docusaurus 配置：技术文档框架能力演示
// 详见 https://docusaurus.io/docs/api/docusaurus-config

import {themes as prismThemes} from 'prism-react-renderer';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';

/** @type {import('@docusaurus/types').Config} */
const config = {
  title: 'Docusaurus 能力演示',
  tagline: '一个站点，玩转 Markdown 各种语法与 MDX 组件',
  favicon: 'img/favicon.ico',

  future: {
    v4: true,
  },

  // 生产站点 URL（Vercel 部署后请改成你的实际域名，影响 sitemap/canonical）
  url: 'https://working-record.vercel.app',
  // Vercel 部署在根路径
  baseUrl: '/',

  organizationName: 'your-org',
  projectName: 'docusaurus-docs',

  onBrokenLinks: 'warn',

  // 中文站点
  i18n: {
    defaultLocale: 'zh-Hans',
    locales: ['zh-Hans'],
  },

  // 启用 Mermaid 图表
  markdown: {
    mermaid: true,
    format: 'detect',
    hooks: {
      onBrokenMarkdownLinks: 'warn',
    },
  },
  themes: ['@docusaurus/theme-mermaid'],

  presets: [
    [
      'classic',
      /** @type {import('@docusaurus/preset-classic').Options} */
      ({
        docs: {
          sidebarPath: './sidebars.js',
          // 数学公式：remark-math + rehype-katex
          remarkPlugins: [remarkMath],
          rehypePlugins: [rehypeKatex],
        },
        blog: {
          showReadingTime: true,
          remarkPlugins: [remarkMath],
          rehypePlugins: [rehypeKatex],
          feedOptions: {
            type: ['rss', 'atom'],
            xslt: true,
          },
          onInlineTags: 'warn',
          onInlineAuthors: 'warn',
          onUntruncatedBlogPosts: 'warn',
        },
        theme: {
          customCss: './src/css/custom.css',
        },
      }),
    ],
  ],

  // KaTeX 样式（本地静态文件，离线可用）
  stylesheets: [
    {
      href: '/css/katex.min.css',
      type: 'text/css',
    },
  ],

  themeConfig:
    /** @type {import('@docusaurus/preset-classic').ThemeConfig} */
    ({
      image: 'img/docusaurus-social-card.jpg',
      colorMode: {
        respectPrefersColorScheme: true,
      },
      navbar: {
        title: 'Docusaurus 演示',
        logo: {
          alt: 'Logo',
          src: 'img/logo.svg',
        },
        items: [
          {
            type: 'docSidebar',
            sidebarId: 'showcaseSidebar',
            position: 'left',
            label: '能力演示',
          },
          {to: '/blog', label: '博客', position: 'left'},
          {
            type: 'docsVersionDropdown',
            position: 'right',
          },
          {
            href: 'https://docusaurus.io/docs',
            label: '官方文档',
            position: 'right',
          },
        ],
      },
      footer: {
        style: 'dark',
        links: [
          {
            title: '文档',
            items: [
              {label: '能力演示', to: '/docs/intro'},
            ],
          },
          {
            title: '学习',
            items: [
              {label: 'Markdown 语法', to: '/docs/showcase/markdown-basics'},
              {label: 'MDX 与组件', to: '/docs/showcase/mdx-components'},
            ],
          },
          {
            title: '更多',
            items: [
              {label: '博客', to: '/blog'},
              {label: 'Docusaurus 官网', href: 'https://docusaurus.io'},
            ],
          },
        ],
        copyright: `Copyright © ${new Date().getFullYear()} Docusaurus 能力演示. Built with Docusaurus.`,
      },
      prism: {
        theme: prismThemes.github,
        darkTheme: prismThemes.dracula,
        additionalLanguages: ['bash', 'json', 'diff', 'python', 'java'],
      },
    }),
};

export default config;
