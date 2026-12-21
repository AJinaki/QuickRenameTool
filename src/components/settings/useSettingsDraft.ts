/**
 * 设置页的草稿：页面里改的都是草稿，点 ✓ 才存盘，点 ✕ 整个丢掉。
 *
 * 结构与应用配置（`lib/config.ts` 的 `AppConfig`）一样，只多一处：
 * 草稿里的预设带一个前端自己生成的 `id`，给卡片堆叠当稳定的 key ——
 * 预设改名时卡片还是同一张，不会重新播进场动画。存盘时会把 id 去掉。
 *
 * 规则对齐旧版 WPF 的设置页：
 * - 新增预设 = 当前预设的一份拷贝，自动起名「新预设」「新预设 2」…
 * - 预设靠名称区分，名称不能为空、不能重复；默认预设改名时默认名跟着改
 * - 至少保留一个预设；删掉的是默认预设时，默认改成第一个
 */

import { useReducer } from "react";

import {
  MAX_PRESETS,
  nextPresetName,
  type AppConfig,
  type LlmConfig,
  type OcrConfig,
  type Preset,
  type ThemeMode,
} from "../../lib/config";

export type DraftPreset = Preset & { id: string };

export type SettingsDraft = {
  theme: ThemeMode;
  autoStart: boolean;
  presets: DraftPreset[];
  defaultPresetName: string;
  separator: string;
  ocr: OcrConfig;
  llm: LlmConfig;
};

export type DraftAction =
  | { type: "load"; config: AppConfig }
  | { type: "theme"; value: ThemeMode }
  | { type: "auto-start"; value: boolean }
  /** 字段分隔符；存盘时空值由 Rust 归一化回默认「-」 */
  | { type: "separator"; value: string }
  /** 新预设的 id 由调用方给（保持 reducer 是纯函数） */
  | { type: "add-preset"; id: string; baseId: string }
  | { type: "rename-preset"; id: string; name: string }
  | { type: "delete-preset"; id: string }
  | { type: "set-default"; id: string }
  /** 导入的预设整套替换现有预设；预设带调用方生成的 id */
  | { type: "import-presets"; presets: DraftPreset[] }
  | { type: "preset-list"; id: string; list: "items" | "keywords"; values: string[] }
  | { type: "preset-flag"; id: string; flag: "first" | "shared"; value: boolean }
  | { type: "ocr"; patch: Partial<OcrConfig> }
  | { type: "llm"; patch: Partial<LlmConfig> };

export function draftFromConfig(config: AppConfig): SettingsDraft {
  return {
    theme: config.Theme,
    autoStart: config.AutoStart,
    presets: config.Presets.map((preset, i) => ({
      ...preset,
      ItemNames: [...preset.ItemNames],
      Keywords: [...preset.Keywords],
      id: `preset-${i}`,
    })),
    defaultPresetName: config.DefaultPresetName,
    separator: config.Separator,
    ocr: { ...config.Ocr },
    llm: { ...config.Llm },
  };
}

/** 存盘用的版本：去掉前端自己加的 id。分隔符留空按默认「-」处理（Rust 侧还会再兜一道）。 */
export function configFromDraft(draft: SettingsDraft): AppConfig {
  return {
    Version: 1,
    Presets: draft.presets.map((preset) => {
      const { id: _id, ...rest } = preset;
      return rest;
    }),
    DefaultPresetName: draft.defaultPresetName,
    Separator: draft.separator.trim() || "-",
    Theme: draft.theme,
    AutoStart: draft.autoStart,
    Ocr: { ...draft.ocr },
    Llm: { ...draft.llm },
  };
}

/**
 * 改预设名。空名、重名、名字没变都不动（页面层已经拦过，这里是最后一道）。
 * 单独抽成函数：点 ✓ 时如果还有没提交的改名，可以同步地把它并进要存盘的草稿里。
 */
export function renamePreset(draft: SettingsDraft, id: string, rawName: string): SettingsDraft {
  const target = draft.presets.find((p) => p.id === id);
  const name = rawName.trim();
  if (!target || !name || name === target.Name) return draft;
  if (draft.presets.some((p) => p.id !== id && p.Name === name)) return draft;
  return {
    ...draft,
    presets: draft.presets.map((p) => (p.id === id ? { ...p, Name: name } : p)),
    // 改的是默认预设：默认名跟着改
    defaultPresetName:
      target.Name === draft.defaultPresetName ? name : draft.defaultPresetName,
  };
}

function reducer(s: SettingsDraft | null, a: DraftAction): SettingsDraft | null {
  if (a.type === "load") return draftFromConfig(a.config);
  if (!s) return s;

  switch (a.type) {
    case "theme":
      return { ...s, theme: a.value };

    case "auto-start":
      return { ...s, autoStart: a.value };

    case "separator":
      return { ...s, separator: a.value };

    case "add-preset": {
      if (s.presets.length >= MAX_PRESETS) return s;
      const base = s.presets.find((p) => p.id === a.baseId) ?? s.presets[0];
      if (!base) return s;
      const preset: DraftPreset = {
        ...base,
        ItemNames: [...base.ItemNames],
        Keywords: [...base.Keywords],
        id: a.id,
        Name: nextPresetName(s.presets),
      };
      return { ...s, presets: [...s.presets, preset] };
    }

    case "rename-preset":
      return renamePreset(s, a.id, a.name);

    case "delete-preset": {
      // 至少保留一个
      if (s.presets.length <= 1) return s;
      const removed = s.presets.find((p) => p.id === a.id);
      if (!removed) return s;
      const presets = s.presets.filter((p) => p.id !== a.id);
      return {
        ...s,
        presets,
        // 删掉的是默认预设：默认改成第一个
        defaultPresetName:
          removed.Name === s.defaultPresetName ? presets[0].Name : s.defaultPresetName,
      };
    }

    case "set-default": {
      const target = s.presets.find((p) => p.id === a.id);
      return target ? { ...s, defaultPresetName: target.Name } : s;
    }

    case "import-presets": {
      if (a.presets.length === 0) return s;
      // 默认预设跟着名字走：导入里有同名就保留，否则用第一个
      const names = new Set(a.presets.map((p) => p.Name));
      return {
        ...s,
        presets: a.presets.map((preset) => ({
          ...preset,
          ItemNames: [...preset.ItemNames],
          Keywords: [...preset.Keywords],
        })),
        defaultPresetName: names.has(s.defaultPresetName)
          ? s.defaultPresetName
          : a.presets[0].Name,
      };
    }

    case "preset-list":
      return {
        ...s,
        presets: s.presets.map((p) =>
          p.id === a.id
            ? { ...p, [a.list === "items" ? "ItemNames" : "Keywords"]: a.values }
            : p,
        ),
      };

    case "preset-flag":
      return {
        ...s,
        presets: s.presets.map((p) =>
          p.id === a.id
            ? {
                ...p,
                [a.flag === "first" ? "KeywordsFirst" : "KeywordsShared"]: a.value,
              }
            : p,
        ),
      };

    case "ocr":
      return { ...s, ocr: { ...s.ocr, ...a.patch } };

    case "llm":
      return { ...s, llm: { ...s.llm, ...a.patch } };

    default:
      return s;
  }
}

/** 配置还没读到时 draft 是 null（窗口此时是隐藏的）。 */
export function useSettingsDraft() {
  return useReducer(reducer, null);
}
