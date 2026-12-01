import clsx from 'clsx';
import Heading from '@theme/Heading';
import styles from './styles.module.css';

const FeatureList = [
  {
    title: '多种语法表达',
    Svg: require('@site/static/img/undraw_docusaurus_mountain.svg').default,
    description: (
      <>
        Markdown 扩展语法直接可用：提示框、标签页、代码块增强、Mermaid 图表、
        KaTeX 数学公式，一套语法做出多种展示效果。
      </>
    ),
  },
  {
    title: 'MDX 嵌入组件',
    Svg: require('@site/static/img/undraw_docusaurus_tree.svg').default,
    description: (
      <>
        在文档中导入并渲染任意 React 组件，把图表库、播放器、交互控件直接搬进
        <code> docs</code>，表达力不再受限于纯文本。
      </>
    ),
  },
  {
    title: '静态生成',
    Svg: require('@site/static/img/undraw_docusaurus_react.svg').default,
    description: (
      <>
        构建时预渲染为纯静态 HTML，可托管到 GitHub Pages、Nginx、对象存储或任意
        CDN，无需后端服务，加载快、易部署。
      </>
    ),
  },
];

function Feature({Svg, title, description}) {
  return (
    <div className={clsx('col col--4')}>
      <div className="text--center">
        <Svg className={styles.featureSvg} role="img" />
      </div>
      <div className="text--center padding-horiz--md">
        <Heading as="h3">{title}</Heading>
        <p>{description}</p>
      </div>
    </div>
  );
}

export default function HomepageFeatures() {
  return (
    <section className={styles.features}>
      <div className="container">
        <div className="row">
          {FeatureList.map((props, idx) => (
            <Feature key={idx} {...props} />
          ))}
        </div>
      </div>
    </section>
  );
}
