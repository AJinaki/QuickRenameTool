/**
 * 应用配置的类型与纯函数。
 *
 * 结构与 Rust 侧 `config.rs` 的 `AppConfig` 一一对应，键名是 PascalCase ——
 * 与旧版 WPF 的 `config.json` / 预设导出文件一致，所以字段名不转 camelCase。
 * 调用 Rust 的部分不在这里，统一走 `ipc.ts`。
 */

import type { RenamePreset } from "./renameModel";

/** 主题：亮 / 暗 / 跟随系统（写成小写单词存进配置） */
export type ThemeMode = "light" | "dark" | "system";

/** 预设（旧版的 KeywordPreset）。名称就是它的唯一标识。 */
export type Preset = {
  Name: string;
  /** 识别内容字段：数组顺序用于设置页和重命名页的标签展示；拼名仍按点击顺序 */
  ItemNames: string[];
  Keywords: string[];
  /** 开关「放在前面」 */
  KeywordsFirst: boolean;
  /** 开关「所有文件共用」 */
  KeywordsShared: boolean;
};

/** 腾讯云 OCR 的开关（与大模型开关相互独立；都开时腾讯云优先） */
export type OcrConfig = {
  /** 旧配置文件没有该字段时 Rust 按 true 处理 */
  Enabled: boolean;
};

export type LlmConfig = {
  /** OpenAI 兼容接口地址（以 /v1 之类结尾），如 https://api.deepseek.com/v1 */
  BaseUrl: string;
  /** 模型名称，需要是支持视觉的模型（如 deepseek-flash） */
  ModelName: string;
  /** 是否使用大模型识别（与腾讯云开关相互独立）；旧配置文件没有该字段时 Rust 按 true 处理 */
  Enabled: boolean;
};

export type AppConfig = {
  Version: number;
  Presets: Preset[];
  DefaultPresetName: string;
  Separator: string;
  Theme: ThemeMode;
  AutoStart: boolean;
  Ocr: OcrConfig;
  Llm: LlmConfig;
};

/** 预设上限：悬浮球环形菜单一圈最多放 6 个节点。与 Rust 侧 MAX_PRESETS 一致。 */
export const MAX_PRESETS = 6;

/** 新预设的自动起名前缀 */
const NEW_PRESET_BASE = "新预设";

/**
 * 读配置失败时的兜底（比如在纯浏览器里预览）。内容与 Rust 侧的出厂默认一致。
 */
export const FALLBACK_CONFIG: AppConfig = {
  Version: 1,
  Presets: [
    {
      Name: "默认",
      ItemNames: ["合同编号", "日期", "甲方", "乙方", "金额", "标题"],
      Keywords: ["合同", "发票", "申请", "报告", "截图"],
      KeywordsFirst: false,
      KeywordsShared: true,
    },
  ],
  DefaultPresetName: "默认",
  Separator: "-",
  Theme: "system",
  AutoStart: false,
  Ocr: { Enabled: true },
  Llm: { BaseUrl: "", ModelName: "", Enabled: true },
};

/**
 * `?preview=rename` / `?preview=settings` 调试入口用的示例配置。
 * 放满 6 个预设，设置页的卡片堆叠和悬浮球的环形菜单都能看到完整的样子。
 */
export const PREVIEW_CONFIG: AppConfig = {
  Version: 1,
  Presets: [
    {
      Name: "合同",
      ItemNames: ["合同编号", "日期", "甲方", "乙方", "金额", "标题"],
      Keywords: ["合同", "发票", "申请", "报告", "截图"],
      KeywordsFirst: false,
      KeywordsShared: true,
    },
    {
      Name: "发票",
      ItemNames: ["发票号码", "开票日期", "购买方", "金额", "标题"],
      Keywords: ["发票"],
      KeywordsFirst: false,
      KeywordsShared: true,
    },
    {
      Name: "出库单",
      ItemNames: ["出库日期", "客户名称", "产品名称", "数量", "标题"],
      Keywords: ["出库单"],
      KeywordsFirst: true,
      KeywordsShared: true,
    },
    {
      Name: "营业执照",
      ItemNames: ["统一社会信用代码", "名称", "法定代表人", "标题"],
      Keywords: ["营业执照"],
      KeywordsFirst: false,
      KeywordsShared: false,
    },
    {
      Name: "默认",
      ItemNames: ["合同编号", "日期", "甲方", "乙方", "金额", "标题"],
      Keywords: ["合同", "发票", "申请", "报告", "截图"],
      KeywordsFirst: false,
      KeywordsShared: true,
    },
    {
      // 重命名页预览沿用它原来的样子：三个关键词 + 标题 / 日期 / 价格
      Name: "质检报告",
      ItemNames: ["标题", "日期", "价格"],
      Keywords: ["合同", "出库单", "质检报告"],
      KeywordsFirst: false,
      KeywordsShared: true,
    },
  ],
  DefaultPresetName: "质检报告",
  Separator: "-",
  Theme: "system",
  AutoStart: false,
  Ocr: { Enabled: true },
  Llm: {
    BaseUrl: "https://api.deepseek.com/v1",
    ModelName: "deepseek-flash",
    Enabled: true,
  },
};

/** 预设里与命名规则有关的部分，喂给 `renameModel`。 */
export function toRenamePreset(preset: Preset): RenamePreset {
  return {
    keywords: preset.Keywords,
    keywordsFirst: preset.KeywordsFirst,
    keywordsShared: preset.KeywordsShared,
  };
}

/** 默认预设：按名字找；名字失效时退回第一个。 */
export function defaultPreset(config: AppConfig): Preset {
  return (
    config.Presets.find((p) => p.Name === config.DefaultPresetName) ??
    config.Presets[0] ??
    FALLBACK_CONFIG.Presets[0]
  );
}

/**
 * 按名字取预设。找不到（名字为空、预设被删了或改了名）就退回默认预设。
 */
export function resolvePreset(
  config: AppConfig,
  name: string | null | undefined,
): Preset {
  const byName = name ? config.Presets.find((p) => p.Name === name) : undefined;
  return byName ?? defaultPreset(config);
}

/** 给新预设自动起名：新预设、新预设 2、新预设 3 …（跳过已经占用的名字）。 */
export function nextPresetName(presets: Preset[]): string {
  const taken = new Set(presets.map((p) => p.Name));
  if (!taken.has(NEW_PRESET_BASE)) return NEW_PRESET_BASE;
  for (let n = 2; ; n++) {
    const candidate = `${NEW_PRESET_BASE} ${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}
