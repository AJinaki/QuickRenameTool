/**
 * 滑动标签（Tabs sliding）—— 移植自 transitions.dev 的官方组件。
 *
 * 一条浅色圆角轨道，里面一块白色药丸跟着选中项滑动。
 * 官方的两个要点：
 * - 药丸是绝对定位的空壳，位置 = 选中标签的 offsetLeft / offsetWidth；
 * - **首次绘制和窗口缩放时不带过渡**直接写到目标位置
 *   （先关过渡、写值、强制 reflow、再恢复），否则药丸会从 0 宽度飞过来，
 *   或者缩放窗口时拖在半路；只有「选中项变化」才播 250ms 的滑动。
 *
 * 标签只放图标，名称写在 aria-label / title 里。
 */

import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";

export type TabItem<T extends string> = {
  value: T;
  /** 无障碍名称与悬停提示 */
  label: string;
  icon: ReactNode;
};

type Props<T extends string> = {
  tabs: readonly TabItem<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
};

export function SlidingTabs<T extends string>({
  tabs,
  value,
  onChange,
  ariaLabel,
}: Props<T>) {
  const pillRef = useRef<HTMLSpanElement>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const active = Math.max(0, tabs.findIndex((tab) => tab.value === value));

  /** 把药丸移到第 index 个标签下面。animate=false 时不带过渡 */
  const moveTo = (index: number, animate: boolean) => {
    const pill = pillRef.current;
    const tab = tabRefs.current[index];
    if (!pill || !tab) return;

    const apply = () => {
      pill.style.transform = `translateX(${tab.offsetLeft}px)`;
      pill.style.width = `${tab.offsetWidth}px`;
    };

    if (animate) {
      apply();
      return;
    }
    const transition = pill.style.transition;
    pill.style.transition = "none";
    apply();
    void pill.offsetWidth;
    pill.style.transition = transition;
  };

  // 第一次绘制：直接吸附到位
  useLayoutEffect(() => {
    moveTo(active, false);
  }, []);

  // 之后选中项变化：带过渡滑过去
  useLayoutEffect(() => {
    moveTo(active, true);
  }, [active]);

  // 窗口缩放后标签换了位置：药丸直接跟过去
  useEffect(() => {
    const snap = () => moveTo(active, false);
    window.addEventListener("resize", snap);
    return () => window.removeEventListener("resize", snap);
  }, [active]);

  return (
    <div className="tabs" role="tablist" aria-label={ariaLabel}>
      <span ref={pillRef} className="tabs-pill" aria-hidden="true" />
      {tabs.map((tab, i) => (
        <button
          key={tab.value}
          ref={(el) => {
            tabRefs.current[i] = el;
          }}
          type="button"
          role="tab"
          className="tab"
          aria-selected={tab.value === tabs[active].value}
          aria-label={tab.label}
          title={tab.label}
          onClick={() => onChange(tab.value)}
        >
          {tab.icon}
        </button>
      ))}
    </div>
  );
}
