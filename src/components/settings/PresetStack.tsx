/**
 * 预设卡片堆叠 —— 移植自 transitions.dev 的 Banner stacking，外面加了一层「预设导航」。
 *
 * 官方部分（姿态与交互原样保留）：
 * - 最前面一张完整显示，后面几张依次上移 12 / 24px、缩小、变淡、变模糊。
 * - 鼠标移入时后面的卡片向上逐张展开并变清晰，移出后收回。
 * - 新卡片从下方 60px 升起；不再显示的卡片继续往上缩着淡出。
 *
 * 扩展部分：官方组件是「来一条推一条」的通知流，而预设是最多 6 个、顺序固定、一个都不能丢，
 * 所以这里把堆叠做成循环切换：
 * - 折叠时显示「当前预设 + 后面两张露头」，其余隐藏；
 * - 展开时显示全部预设（N 张都可点选），hover 区域覆盖整列；
 * - 鼠标滚轮循环切换（可通过 wheelCycle 一键开关）。
 * 从后面新进入的卡片，官方没有对应的进场姿态，这里让它从上方缩着淡入
 * （与退场姿态相同，方向相反）。
 */

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Pin } from "lucide-react";

/** 退场动画时长（官方默认值）。退场的卡片要在 DOM 里留到动画播完 */
const STACK_CLOSE_MS = 250;
const LEAVE_HOLD_MS = STACK_CLOSE_MS + 60;
/** 展开时卡片之间的间距 */
const SPREAD_GAP = 8;
/** 指针离开虚拟悬停区多少像素后才收起，避免在卡片边缘抖动 */
const HOVER_SLACK = 12;
/** 滚轮累积到这个量才切换一次：鼠标滚轮一格约 100，触控板会连续出小值 */
const WHEEL_STEP = 40;
const WHEEL_COOLDOWN_MS = 220;

export type PresetCard = { id: string; name: string };

type Card = {
  /** React key。预设 id 不够用：快速来回切换时，同一个预设可能一张在退场、一张在进场 */
  key: number;
  id: string;
  /** 0 = 最前面；1..N-1 = 后面的卡片 */
  depth: number;
  /** 进场姿态：front = 从下方升起（官方），back = 从上方缩着淡入（本页扩展） */
  enter: "front" | "back" | null;
  /** 开始退场的时刻；null = 没在退场 */
  leavingAt: number | null;
};

type Props = {
  presets: PresetCard[];
  selectedId: string;
  /** 默认预设的名字：落在后层的卡上也要画图钉角标；不传则没有卡带角标 */
  defaultName?: string;
  /** 点后面的卡片 */
  onSelect: (id: string) => void;
  /** 滚轮：+1 = 下一个，-1 = 上一个 */
  onCycle: (delta: 1 | -1) => void;
  /** 最前面那张卡片的内容 */
  renderFront: (preset: PresetCard) => ReactNode;
  /** 滚轮循环切换开关（代码一键开关）。默认开启 */
  wheelCycle?: boolean;
};

/** 从选中项起往后数，循环取全部预设：第 0 个在最前面 */
function visibleIds(presets: PresetCard[], selectedId: string): string[] {
  const total = presets.length;
  if (total === 0) return [];
  const start = Math.max(0, presets.findIndex((p) => p.id === selectedId));
  return Array.from({ length: total }, (_, k) => presets[(start + k) % total].id);
}

export function PresetStack({
  presets,
  selectedId,
  defaultName,
  onSelect,
  onCycle,
  renderFront,
  wheelCycle = true,
}: Props) {
  const stageRef = useRef<HTMLDivElement>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const keySeq = useRef(1);
  /**
   * 点卡片收回后，鼠标可能还停在舞台里；这时不要立刻重新展开，
   * 等指针离开舞台（pointerleave）再解除。
   */
  const suppressSpreadRef = useRef(false);
  // 滚轮监听只挂一次，所以回调走 ref
  const onCycleRef = useRef(onCycle);
  onCycleRef.current = onCycle;

  const [spread, setSpread] = useState(false);
  const [cards, setCards] = useState<Card[]>(() =>
    visibleIds(presets, selectedId).map((id, depth) => ({
      key: keySeq.current++,
      id,
      depth,
      enter: null,
      leavingAt: null,
    })),
  );

  // 选中项 / 预设列表变了：重新分配层级。
  // 留下来的卡片只是改 depth（带过渡滑到新姿态）；新出现的卡片带进场姿态进来；
  // 不再显示的卡片按官方的退场姿态往上缩着淡出。
  useLayoutEffect(() => {
    const order = visibleIds(presets, selectedId);
    setCards((prev) => {
      const staying = prev.filter((c) => c.leavingAt === null);
      const next: Card[] = order.map((id, depth) => {
        const old = staying.find((c) => c.id === id);
        return old
          ? { ...old, depth }
          : {
              key: keySeq.current++,
              id,
              depth,
              enter: depth === 0 ? "front" : "back",
              leavingAt: null,
            };
      });
      for (const old of staying) {
        if (!order.includes(old.id)) {
          next.push({ ...old, leavingAt: performance.now() });
        }
      }
      return next;
    });
  }, [presets, selectedId]);

  // 进场：先按进场姿态真正画出来（强制 reflow），再去掉进场姿态，剩下的交给过渡。
  // 官方同样的做法，只是官方多留了 1 帧；这里在绘制前完成，不会闪一下进场姿态。
  useLayoutEffect(() => {
    const stack = stackRef.current;
    if (!stack || !cards.some((c) => c.enter)) return;
    void stack.offsetWidth;
    setCards((prev) => prev.map((c) => (c.enter ? { ...c, enter: null } : c)));
  }, [cards]);

  // 退场：动画播完后从 DOM 里撤掉。每张卡片按自己的退场时刻算，连续切换时先走的先撤。
  useLayoutEffect(() => {
    const leaving = cards.filter((c) => c.leavingAt !== null);
    if (leaving.length === 0) return;

    const now = performance.now();
    const remainingOf = (c: Card) => LEAVE_HOLD_MS - (now - (c.leavingAt ?? 0));
    const wait = Math.max(0, Math.min(...leaving.map(remainingOf)));
    const due = new Set(
      leaving.filter((c) => remainingOf(c) <= wait + 1).map((c) => c.key),
    );
    const timer = window.setTimeout(
      () => setCards((prev) => prev.filter((c) => !due.has(c.key))),
      wait,
    );
    return () => window.clearTimeout(timer);
  }, [cards]);

  // 滚轮循环切换。React 的 onWheel 是被动监听，拦不住页面滚动，所以挂原生监听。
  useLayoutEffect(() => {
    if (!wheelCycle) return;
    const stage = stageRef.current;
    if (!stage) return;

    let acc = 0;
    let lastAt = 0;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const now = performance.now();
      if (now - lastAt > WHEEL_COOLDOWN_MS) acc = 0;
      acc += e.deltaY;
      if (Math.abs(acc) < WHEEL_STEP || now - lastAt < WHEEL_COOLDOWN_MS) return;
      const delta: 1 | -1 = acc > 0 ? 1 : -1;
      lastAt = now;
      acc = 0;
      onCycleRef.current(delta);
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [wheelCycle]);

  const visibleCount = Math.max(presets.length, 1);

  // 鼠标移入 stage → 展开。展开后的收起交给下面的 window 监听：
  // 卡片是绝对定位，向上伸出 stage 盒子；卡片之间的空隙不属于 stage 及其子孙，
  // 直接在 stage 上监听 pointerleave 会在穿过空隙时误收起（从下往上第 3 张开始）。
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (spread || suppressSpreadRef.current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (e.clientY >= rect.top && e.clientY <= rect.bottom) setSpread(true);
  };

  // 展开期间按「虚拟悬停区」判断：stage 盒子向上扩展整列卡片高度 + 容差。
  // 指针在卡片与空隙之间移动都算区内；离开整列范围才收起。
  useEffect(() => {
    if (!spread) return;

    const onMove = (e: PointerEvent) => {
      const stage = stageRef.current;
      const stack = stackRef.current;
      if (!stage || !stack) return;
      const rect = stage.getBoundingClientRect();
      // 展开后整列卡片向上超出的总高度
      const up = (stack.offsetHeight + SPREAD_GAP) * (visibleCount - 1);
      const inside =
        e.clientX >= rect.left - HOVER_SLACK &&
        e.clientX <= rect.right + HOVER_SLACK &&
        e.clientY >= rect.top - up - HOVER_SLACK &&
        e.clientY <= rect.bottom + HOVER_SLACK;
      if (!inside) setSpread(false);
    };

    // 指针直接移出窗口时不会再收到 pointermove，单独处理
    const onLeaveWindow = () => setSpread(false);

    window.addEventListener("pointermove", onMove);
    document.documentElement.addEventListener("pointerleave", onLeaveWindow);
    return () => {
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeaveWindow);
    };
  }, [spread, visibleCount]);

  return (
    <div
      ref={stageRef}
      className="stack-stage"
      style={{ "--count": visibleCount } as CSSProperties}
      onPointerMove={onPointerMove}
      onPointerLeave={() => {
        // 只解除「点完不立刻展开」的抑制，不在这里收回（收回由上面的 window 监听负责）
        suppressSpreadRef.current = false;
      }}
    >
      <div ref={stackRef} className={spread ? "stack is-spread" : "stack"}>
        {cards.map((card) => {
          const preset = presets.find((p) => p.id === card.id);
          // 预设被删了：没有内容可画，直接不渲染
          if (!preset) return null;

          const leaving = card.leavingAt !== null;
          const front = card.depth === 0 && !leaving;
          const cls = [
            "stack-banner",
            card.enter === "front" && "is-enter",
            card.enter === "back" && "is-enter-back",
            leaving && "is-leaving",
          ]
            .filter(Boolean)
            .join(" ");

          const pick = () => {
            if (card.depth <= 0 || leaving) return;
            // 点任意后层卡片：先收回整堆，再选中它，避免展开态下多张卡片同时重排的乱动画
            suppressSpreadRef.current = true;
            setSpread(false);
            onSelect(card.id);
          };

          const style = {
            "--depth": card.depth,
            "--count": visibleCount,
          } as CSSProperties;

          return (
            <div
              key={card.key}
              className={cls}
              data-depth={card.depth}
              style={style}
              role={front ? undefined : "button"}
              tabIndex={card.depth > 0 && !leaving ? 0 : -1}
              aria-hidden={leaving ? "true" : undefined}
              aria-label={
                front
                  ? undefined
                  : `切换到预设 ${preset.name}${preset.name === defaultName ? "（默认）" : ""}`
              }
              onClick={pick}
              onKeyDown={(e: ReactKeyboardEvent<HTMLDivElement>) => {
                if (e.key !== "Enter" && e.key !== " ") return;
                e.preventDefault();
                pick();
              }}
            >
              {front ? (
                <div className="stack-card-inner">{renderFront(preset)}</div>
              ) : (
                <>
                  <span className="stack-banner-name">{preset.name}</span>
                  {/* 默认预设落在后层（悬停展开时可见）：同正面卡一样带图钉角标 */}
                  {preset.name === defaultName && (
                    <Pin
                      className="stack-card-default-pin"
                      size={13}
                      strokeWidth={2.25}
                      aria-hidden
                    />
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
