import React, {useState} from 'react';
import styles from './styles.module.css';

/**
 * 一个交互式 React 组件，用来演示「MDX 在文档里嵌入可交互组件」的能力。
 */
export default function DemoWidget() {
  const [count, setCount] = useState(0);
  const [color, setColor] = useState('#3b82f6');

  return (
    <div className={styles.widget}>
      <div className={styles.block}>
        <div className={styles.label}>交互计数器</div>
        <div className={styles.row}>
          <button className={styles.btn} onClick={() => setCount((c) => c - 1)}>
            −
          </button>
          <span className={styles.count}>{count}</span>
          <button className={styles.btn} onClick={() => setCount((c) => c + 1)}>
            +
          </button>
        </div>
      </div>

      <div className={styles.block}>
        <div className={styles.label}>颜色选择器</div>
        <div className={styles.row}>
          <input
            type="color"
            value={color}
            onChange={(e) => setColor(e.target.value)}
            className={styles.picker}
          />
          <span className={styles.swatch} style={{background: color}}>
            {color}
          </span>
        </div>
      </div>
    </div>
  );
}
