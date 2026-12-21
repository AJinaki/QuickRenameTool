/**
 * 液态预设菜单（官方 liquid-gooey 实现）。
 *
 * 实现前读过 `node_modules/liquid-gooey/dist/index.js`，下面三条是硬约束：
 *
 * 1. `shadow` 必须是**字面量外层阴影**。库的 `parseShadow()` 只用
 *    `LENGTH = /^[+-]?(\d+\.?\d*|\.\d+)(px)?$/` 匹配长度，`var(--x)` 认不出来，
 *    会被当成颜色塞进 `colorParts`；而 `inset` / `spread` 会切到 `InsetPass`
 *    的 `feFlood` 分支，作用域是 `userSpaceOnUse` 的整组区域 —— 整窗铺色（白屏）。
 *    所以：外层、无 spread、无 var()。
 * 2. 只走 MirroredItem 路径：给 `x` / `y`，**不给** `observe` / `morph.shape` /
 *    `dissolve` / `effect`。那几个会切到 observed 路径，那里 children 被包在
 *    `display: contents` 的 span 里，定位会失效（spike 踩过）。
 * 3. `fill` 走 CSS 属性，`var()` 可以用，不受上面那条影响。
 *
 * 观感取舍（与需求一致）：
 *   环半径 80 → 相邻节点间隙 32px、球与节点间隙 28px；blur=10 的桥接距离约
 *   15~20px，所以**展开后的静止态不黏连**，只有展开/收起途中穿过彼此时才拉出
 *   液桥。不做动态改 blur，避免 settle 瞬间边缘瞬跳。
 *
 * 缩放不走 `Liquid.Item` 的 `scale`：那条路和 x/y 共用一个 `transition`，
 * 而展开动画要 bouncy（~1s），hover / 拖动的反馈不能等 1s。改为缩放整个
 * `.gooey-root`（形状层与内容层在同一个 transform 下，永远同步）。
 */

import { BotAvatar } from "bot-avatars";
import { Liquid } from "liquid-gooey";
import { useEffect, useMemo, useRef, useState } from "react";

import { debugParam } from "../../lib/debugFlags";

import {
  ANTICIPATE_MS,
  BALL_BASE,
  BALL_SIZE,
  BOT_SIZE,
  CLOSE_MS,
  NODE_BASE,
  NODE_SIZE,
  OPEN_MS,
  STAGGER_MS,
  WINDOW_SIZE,
  type PresetNode,
} from "../../lib/dropGeometry";

/** 静止融合强度：小于环间隙（28/32px），所以静止态不粘连 */
const REST_BLUR = 10;
const REST_CONTRAST = 18;
/**
 * 液态轮廓的阴影。**必须用字面量，不能写 `var()`**。
 *
 * 两个硬约束（都实测踩过）：
 *
 * 1. 不能写 `var()`。parseShadow 的 LENGTH 正则认不出它，整段会被当成颜色
 *    塞进 colorParts，color 退化成默认 rgba(0,0,0,.35) → 整团黑块。
 *
 * 2. 每层**最多 4 个长度**（x / y / blur / spread），对应 CSS 标准。
 *    多写的数值会被 `parseFloat` 之外的分支收进 colorParts，把颜色串污染成
 *    `"0 0 1px rgba(...)"` 这种非法值 → feFlood 拿不到颜色 → 渲染成黑圈。
 *
 * 那圈内亮边就是这样来的：`0 0 0 1px` = x0 y0 **blur0 spread1**。
 * blur 必须为 0（有模糊就变成柔和的内阴影，不是锐利亮边），
 * 靠 spread=1 让 InsetPass 走 erode，band 只会是最外 1px 的环。
 *
 * 亮边画在**合并后的液态轮廓**上，所以子球分裂/融合时它会跟着轮廓连成一片，
 * 与官方 demo 的行为一致。
 */
const GOO_SHADOW =
  // 全周 1px 内描边（亮边主体）
  "0 0 0 1px rgba(255, 255, 255, 0.22) inset, " +
  // 顶部再加一道更亮的高光，强调球是「被上方光照着」
  "0 1px 0 0 rgba(255, 255, 255, 0.30) inset, " +
  // 外投影
  "0 6px 16px rgba(23, 43, 99, 0.30)";
const FILTER_PADDING = 24;
/**
 * 标签淡入的延迟，相对**该节点自己出发**的时刻（要加上它的错峰 delay）：
 * 避开「节点还挤在球心」的那一段。各节点错峰出发，所以不能全组共用
 * 一个从展开算起的固定值。
 */
const LABEL_FADE_DELAY_MS = 180;
/** 缩放的旋转中心 = 球心，保证拖动时球在原地缩小而不是往左上偏 */
const GROUP_ORIGIN = `${WINDOW_SIZE / 2}px ${WINDOW_SIZE / 2}px`;
const DRAG_SCALE = 0.94;

/* ---- 展开 / 收起两套曲线（对齐官方 playground 的 PlusMenu 默认值）----
   展开 bouncy + 逐个错峰（间隔见 dropGeometry.STAGGER_MS）；收起 snappy 且不错峰 ——
   收回要快，才有「被吸回去」的感觉。之前两个方向都用 bouncy，收起拖近 1s，
   把下面的下沉动画完全盖住了。 */
const OPEN_TRANSITION = {
  duration: OPEN_MS,
  ease: "cubic-bezier(0.34, 1.56, 0.64, 1)",
};
const CLOSE_TRANSITION = {
  duration: CLOSE_MS,
  ease: "cubic-bezier(0.22, 1, 0.36, 1)",
};
const OPEN_STAGGER_MS = STAGGER_MS;
const CLOSE_STAGGER_MS = 0;

/* ---- 收起时的「下沉一下」（官方叫 Anticipation on close）------------
   收起瞬间整层液态 + 主球一起向下沉 N px 再回弹。必须动整个液态层：
   收起时所有 blob 都叠在球心，只动球那一个只会在合并轮廓里拉变形，
   读不出「压下去」的重量感。距离/时长由下面的 CSS 变量传给样式表。 */
const ANTICIPATE_PX = 5;

export type GooeyPresetMenuProps = {
  nodes: PresetNode[];
  open: boolean;
  /** 当前高亮节点索引，-1 表示无 */
  hover: number;
  /** 是否正在拖动球 */
  dragging: boolean;
  /** 是否正在接收文件拖入 */
  dropping: boolean;
  /** 球内是不是应该在跑「识别中」的 BotAvatar（OCR 加载态） */
  loading: boolean;
  onPick: (index: number) => void;
  onHover: (index: number) => void;
  onBallPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onBallPointerMove: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onBallPointerUp: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onBallContextMenu: (e: React.MouseEvent<HTMLButtonElement>) => void;
};

/** 现场调融合强度用：?blur=14。读一次即可，改值请重开窗口。 */
function readBlurOverride(): number | null {
  const raw = debugParam("blur");
  if (raw === null) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function GooeyPresetMenu({
  nodes,
  open,
  hover,
  dragging,
  dropping,
  loading,
  onPick,
  onHover,
  onBallPointerDown,
  onBallPointerMove,
  onBallPointerUp,
  onBallContextMenu,
}: GooeyPresetMenuProps) {
  const last = nodes.length - 1;
  const blur = useMemo(readBlurOverride, []) ?? REST_BLUR;

  // ---- 收起时的下沉 ----
  // 挂在「open 从 true 变 false」这一跳上，而不是改 toggle()：
  // FloatingBall 里收起入口有四个（点球、选节点、空闲超时、拖放结束），
  // 盯住这个唯一的状态变化才不会漏掉任何一个。
  const [anticipating, setAnticipating] = useState(false);
  const anticipTimer = useRef<number | null>(null);
  const prevOpen = useRef(open);

  useEffect(() => {
    const wasOpen = prevOpen.current;
    prevOpen.current = open;
    if (!wasOpen || open) return;

    if (anticipTimer.current !== null) window.clearTimeout(anticipTimer.current);
    // 先复位再在下一帧打开，连点也能从头重放（官方同样的做法）
    setAnticipating(false);
    const raf = requestAnimationFrame(() => setAnticipating(true));
    anticipTimer.current = window.setTimeout(
      () => setAnticipating(false),
      ANTICIPATE_MS,
    );
    return () => cancelAnimationFrame(raf);
  }, [open]);

  useEffect(
    () => () => {
      if (anticipTimer.current !== null) window.clearTimeout(anticipTimer.current);
    },
    [],
  );

  // 两个方向用不同曲线与错峰（官方默认：开 bouncy+错峰，关 snappy+不错峰）
  const phase = open
    ? { transition: OPEN_TRANSITION, stagger: OPEN_STAGGER_MS }
    : { transition: CLOSE_TRANSITION, stagger: CLOSE_STAGGER_MS };

  return (
    <div
      className="gooey-root"
      data-dragging={dragging ? "true" : "false"}
      data-anticipating={anticipating ? "true" : "false"}
      style={{
        transformOrigin: GROUP_ORIGIN,
        transform: `scale(${dragging ? DRAG_SCALE : 1})`,
        // 下沉的距离与时长由 TS 常量驱动，CSS 只读变量 —— 改一处即可
        "--qrt-anticip-px": `${ANTICIPATE_PX}px`,
        "--qrt-anticip-ms": `${ANTICIPATE_MS}ms`,
      } as React.CSSProperties}
    >
      <Liquid
        blur={blur}
        contrast={REST_CONTRAST}
        fill="var(--ball-fill)"
        shadow={GOO_SHADOW}
        filterPadding={FILTER_PADDING}
        style={{
          position: "absolute",
          inset: 0,
          width: WINDOW_SIZE,
          height: WINDOW_SIZE,
        }}
      >
        {nodes.map((node, i) => {
          const isHover = open && hover === i;
          const delay = open ? i * phase.stagger : (last - i) * phase.stagger;
          return (
            <Liquid.Item
              key={node.id}
              x={open ? node.x : 0}
              y={open ? node.y : 0}
              transition={phase.transition}
              delay={delay}
              style={{
                position: "absolute",
                left: NODE_BASE,
                top: NODE_BASE,
                width: NODE_SIZE,
                height: NODE_SIZE,
                pointerEvents: open ? "auto" : "none",
                zIndex: dropping && isHover ? 20 : undefined,
              }}
            >
              <button
                type="button"
                className="node-btn"
                data-hover={isHover ? "true" : "false"}
                data-dropping={dropping && isHover ? "true" : "false"}
                tabIndex={open ? 0 : -1}
                aria-hidden={!open}
                aria-label={node.isDefault ? `${node.fullName}（默认）` : node.fullName}
                style={{
                  opacity: open ? 1 : 0,
                  // 展开时节点先挤在球心，6 个标签叠在一起会糊成一团；
                  // 延迟到该节点自己散开之后再淡入（跟着它的错峰走），收起时立即淡出。
                  "--label-delay": open ? `${delay + LABEL_FADE_DELAY_MS}ms` : "0ms",
                } as React.CSSProperties}
                onPointerEnter={() => open && onHover(i)}
                onPointerLeave={() => open && onHover(-1)}
                onClick={(e) => {
                  e.stopPropagation();
                  if (open) onPick(i);
                }}
              >
                {node.shortName}
                {/* 默认预设的 * 角标：拖入文件落空白处用的就是它 */}
                {node.isDefault && (
                  <span className="node-star" aria-hidden="true">
                    *
                  </span>
                )}
              </button>
            </Liquid.Item>
          );
        })}

        {/* 球的内高光：goo 滤镜会把 inset 阴影二值化，所以单独画一层。
            放在球 Item 之前 → 压在液态轮廓之上、图标之下；作为 Liquid 的子元素，
            天然被上面的 group 缩放一起带动。 */}
        <div
          className="ball-sheen"
          style={{
            left: BALL_BASE,
            top: BALL_BASE,
            width: BALL_SIZE,
            height: BALL_SIZE,
          }}
        />

        {/* 球最后渲染：收起时盖住所有节点文字 */}
        <Liquid.Item
          x={0}
          y={0}
          transition={phase.transition}
          style={{
            position: "absolute",
            left: BALL_BASE,
            top: BALL_BASE,
            width: BALL_SIZE,
            height: BALL_SIZE,
          }}
        >
          <button
            type="button"
            className="ball-btn"
            data-dragging={dragging ? "true" : "false"}
            aria-label="QuickRenameTool 快速重命名"
            aria-expanded={open}
            onPointerDown={onBallPointerDown}
            onPointerMove={onBallPointerMove}
            onPointerUp={onBallPointerUp}
            onPointerCancel={onBallPointerUp}
            onContextMenu={onBallContextMenu}
          />
        </Liquid.Item>

        {/* 球里的小机器人：常驻，靠 `state` 切换状态。
            - 待机 = `default`（会转头、眨眼、偶尔跳起转一圈）
            - 识别中 = `working`（蹦跳 + 笑）
            用 canvas 覆盖在球上而不是替换球，这样液态轮廓与阴影都不变。

            为什么不用线稿图标：球面是饱和实色，白色线条太单薄；
            BotAvatar 是带打光的彩色 3D 实体（`mech` 石板灰），
            放在蓝底上像一个立着的玩具，也不依赖主题色。
            它渲染成同一个 canvas 实例，状态切换是库内部缓动的姿势过渡，
            不会出现两个元素叠在一起的问题。 */}
        <div
          className="ball-orb"
          style={{
            left: BALL_BASE,
            top: BALL_BASE,
            width: BALL_SIZE,
            height: BALL_SIZE,
          }}
        >
          <BotAvatar
            type="mech"
            state={loading ? "working" : "default"}
            size={BOT_SIZE}
            interactive={false}
            aria-label={loading ? "正在识别文件" : "QuickRenameTool 快速重命名"}
          />
        </div>
      </Liquid>
    </div>
  );
}
