// @ts-check
// Docusaurus 配置：技术文档框架能力演示
// 详见 https://docusaurus.io/docs/api/docusaurus-config

import {themes as prismThemes} from 'prism-react-renderer';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';

/** @type {import('@docusaurus/types').Config} */
const config = {
  title: '工作文档',
  tagline: '我的技术工作文档',
  favicon: 'img/favicon.ico',

  future: {
    v4: true,
  },

  // 生产站点 URL（GitHub 用户主页 https://yuantao313.github.io）
  url: 'https://yuantao313.github.io',
  // 用户主页部署在根路径
  baseUrl: '/',

  organizationName: 'yuantao313',
  projectName: 'yuantao313.github.io',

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
          // 文档标签：生成 /docs/tags 及 /docs/tags/<标签> 分类页
          tagsBasePath: 'tags',
          onInlineTags: 'warn',
        },
        blog: false,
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
        title: '工作文档',
        logo: {
          alt: 'Logo',
          src: 'img/logo.svg',
        },
        items: [
          {
            type: 'docSidebar',
            sidebarId: 'workSidebar',
            position: 'left',
            label: '文档',
          },
          {
            href: 'https://github.com/yuantao313/yuantao313.github.io',
            label: 'GitHub',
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
              {label: '工作文档', to: '/docs/'},
            ],
          },
          {
            title: '更多',
            items: [
              {label: 'GitHub', href: 'https://github.com/yuantao313/yuantao313.github.io'},
            ],
          },
        ],
        copyright: `Copyright © ${new Date().getFullYear()} 工作文档. Built with Docusaurus.`,
      },
      prism: {
        theme: prismThemes.github,
        darkTheme: prismThemes.dracula,
        additionalLanguages: ['bash', 'json', 'diff', 'python', 'java'],
      },
    }),
};

export default config;
