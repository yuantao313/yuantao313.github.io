// @ts-check

/**
 * 侧边栏：能力演示
 * 详见 https://docusaurus.io/docs/sidebar
 * @type {import('@docusaurus/plugin-content-docs').SidebarsConfig}
 */
const sidebars = {
  showcaseSidebar: [
    'intro',
    {
      type: 'category',
      label: '语法与效果演示',
      collapsed: false,
      items: [
        'showcase/markdown-basics',
        'showcase/admonitions',
        'showcase/code-blocks',
        'showcase/tabs',
        'showcase/mermaid',
        'showcase/math',
        'showcase/details',
        'showcase/mdx-components',
        'showcase/assets',
      ],
    },
  ],
};

export default sidebars;
