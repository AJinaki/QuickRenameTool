/**
 * liquid-gooey 探针 —— 只用来在 WebView2 里定位「白屏」类失败，不参与产品逻辑。
 *
 *   ?probe=gooey                       默认：fill 走 var(--ball-fill) + 字面量外层阴影
 *   ?probe=gooey&shadow=0              去掉 shadow（验证 parseShadow 是否被 var() 噎住）
 *   ?probe=gooey&fillvar=0             fill 用字面量 #2b6cf6
 *   ?probe=gooey&pad=4                 改 filterPadding
 *   ?probe=gooey&inset=1               反向验证：加上 inset 阴影是否会整窗铺色
 *
 * 判据：两个 48px 圆之间能看到液桥，且窗口四角完全透明（alpha=0）即为通过。
 * 与 .spike/probe*.png 同一套方法。
 */

import { Liquid } from "liquid-gooey";

import { debugParam } from "../lib/debugFlags";

const LITERAL_FILL = "#2b6cf6";

export function GooeyProbe() {
  const useShadow = debugParam("shadow") !== "0";
  const useFillVar = debugParam("fillvar") !== "0";
  const inset = debugParam("inset") === "1";
  const pad = Number(debugParam("pad") ?? 8);

  const shadow = !useShadow
    ? undefined
    : inset
      ? "inset 0 1px 0 rgba(255,255,255,0.55)"
      : "0 6px 16px rgba(23, 43, 99, 0.30)";

  return (
    <Liquid
      blur={10}
      contrast={18}
      fill={useFillVar ? "var(--ball-fill)" : LITERAL_FILL}
      shadow={shadow}
      filterPadding={Number.isFinite(pad) ? pad : 8}
      style={{ position: "absolute", inset: 0, width: 288, height: 288 }}
    >
      <Liquid.Item
        x={0}
        y={-34}
        transition="smooth"
        style={{ position: "absolute", left: 120, top: 120, width: 48, height: 48 }}
      >
        <div className="probe-dot">A</div>
      </Liquid.Item>
      <Liquid.Item
        x={0}
        y={22}
        transition="smooth"
        style={{ position: "absolute", left: 120, top: 120, width: 48, height: 48 }}
      >
        <div className="probe-dot">B</div>
      </Liquid.Item>
    </Liquid>
  );
}
