// @ts-check

/**
 * 侧边栏：能力演示 + 工作文档
 * 详见 https://docusaurus.io/docs/sidebar
 * @type {import('@docusaurus/plugin-content-docs').SidebarsConfig}
 */
const sidebars = {
  showcaseSidebar: [
    'intro',
    'work/catlass-hivmc',
    'work/hackergame2022',
    'work/npu-stress',
    'work/atb-semantic-bug',
    'work/atb-stride-tensor',
    'work/ccec-ascendc-debug',
    'work/catlass-hivmc-2',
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
