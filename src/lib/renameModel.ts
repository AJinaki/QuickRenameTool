/**
 * 重命名会话的纯逻辑：没有 React、没有 DOM，以后接真实 OCR / 预设时可以单独复用。
 *
 * 规则对齐旧版 WPF 的 `NamingPopupWindow.xaml.cs`（括号里是旧版的函数名）：
 * - 文件名 = 选中的识别字段值 + 选中的关键词，用分隔符连接（BuildParts）
 * - keywordsFirst 为真时关键词排最前，否则排最后
 * - keywordsShared 为真时关键词的选择在所有文件间共用，否则每个文件各自选；
 *   识别字段的选择始终每个文件独立
 * - 手动模式：用户手改过某个文件的文件名后，这个文件不再自动重拼，
 *   再点标签变成追加 / 移除某一段（AddPart / RemovePart）
 * - 切换共用 / 独立时两个方向都取并集，来回切换不丢选择（MigrateKeywordsForScope）
 */

export type OcrField = { name: string; value: string };

/** 一个待重命名的文件；文件名、扩展名都从 path 派生。 */
export type RenameFile = { path: string; fields: OcrField[] };

/** 预设里与命名有关的部分（对应旧版 KeywordPreset）。 */
export type RenamePreset = {
  /** 关键词，顺序即显示顺序，也是文件名里的先后顺序 */
  keywords: string[];
  /** 开关「放在前面」：真 = 关键词排在最前 */
  keywordsFirst: boolean;
  /** 开关「所有文件共用」：真 = 关键词选择在所有文件间共用 */
  keywordsShared: boolean;
};

export type RenameSession = {
  files: RenameFile[];
  separator: string;
  index: number;
  keywords: string[];
  keywordsFirst: boolean;
  keywordsShared: boolean;
  /** 共用模式下选中的关键词 */
  sharedKeywords: string[];
  /** 独立模式下每个文件各自选中的关键词（下标与 files 对应） */
  keywordsByFile: string[][];
  /** 每个文件选中的识别字段（在 fields 里的下标，按点击顺序） */
  fieldsByFile: number[][];
  /** 每个文件手改过的文件名；undefined = 没手改过，按选择自动拼 */
  manualByFile: (string | undefined)[];
};

export function createSession(
  files: RenameFile[],
  preset: RenamePreset,
  separator: string,
): RenameSession {
  const n = files.length;
  return {
    files,
    separator,
    index: 0,
    keywords: preset.keywords,
    keywordsFirst: preset.keywordsFirst,
    keywordsShared: preset.keywordsShared,
    sharedKeywords: [],
    keywordsByFile: Array.from({ length: n }, () => []),
    fieldsByFile: Array.from({ length: n }, () => []),
    manualByFile: Array.from({ length: n }, () => undefined),
  };
}

/** 某个文件当前生效的关键词：共用模式取共用集合，独立模式取它自己的。 */
function keywordsFor(s: RenameSession, i: number = s.index): string[] {
  return s.keywordsShared ? s.sharedKeywords : (s.keywordsByFile[i] ?? []);
}

/** 某个文件自动拼出来的各段（还没算分隔符）。 */
function partsFor(s: RenameSession, i: number = s.index): string[] {
  const file = s.files[i];
  if (!file) return [];
  const fieldValues = (s.fieldsByFile[i] ?? [])
    .map((k) => file.fields[k]?.value)
    .filter((v): v is string => typeof v === "string");
  const keywords = keywordsFor(s, i);
  return s.keywordsFirst ? [...keywords, ...fieldValues] : [...fieldValues, ...keywords];
}

/** 某个文件当前的文件名（不含扩展名）：手改过就用手改的，否则按选择拼。 */
export function nameFor(s: RenameSession, i: number = s.index): string {
  const manual = s.manualByFile[i];
  return manual !== undefined ? manual : partsFor(s, i).join(s.separator || "-");
}

export function isFieldSelected(s: RenameSession, fieldIndex: number): boolean {
  return (s.fieldsByFile[s.index] ?? []).includes(fieldIndex);
}

export function isKeywordSelected(s: RenameSession, keyword: string): boolean {
  return keywordsFor(s).includes(keyword);
}

/** 点一下识别字段：选中 / 取消（旧版 ChipToggled，识别字段按文件存）。 */
export function toggleField(s: RenameSession, fieldIndex: number): RenameSession {
  const i = s.index;
  const value = s.files[i]?.fields[fieldIndex]?.value;
  if (value === undefined) return s;

  const selected = s.fieldsByFile[i] ?? [];
  const add = !selected.includes(fieldIndex);
  const next: RenameSession = {
    ...s,
    fieldsByFile: replaceAt(s.fieldsByFile, i, add ? [...selected, fieldIndex] : selected.filter((k) => k !== fieldIndex)),
  };
  return isManual(s, i) ? applyPart(next, i, value, add) : next;
}

/** 点一下关键词：选中 / 取消（旧版 ChipToggled，按当前作用域存）。 */
export function toggleKeyword(s: RenameSession, keyword: string): RenameSession {
  const i = s.index;
  const list = keywordsFor(s);
  const add = !list.includes(keyword);
  const next: RenameSession = s.keywordsShared
    ? { ...s, sharedKeywords: add ? [...list, keyword] : list.filter((k) => k !== keyword) }
    : { ...s, keywordsByFile: replaceAt(s.keywordsByFile, i, add ? [...list, keyword] : list.filter((k) => k !== keyword)) };
  return isManual(s, i) ? applyPart(next, i, keyword, add) : next;
}

/**
 * 开关「放在前面」。自动拼的文件名是按状态实时算的，所以只改标记即可；
 * 手改过的文件保持不动（旧版 OnKeywordPosChanged）。
 */
export function setKeywordsFirst(s: RenameSession, value: boolean): RenameSession {
  return { ...s, keywordsFirst: value };
}

/**
 * 开关「所有文件共用」（旧版 MigrateKeywordsForScope）：
 * 独立 → 共用：各文件已选关键词取并集；
 * 共用 → 独立：把共用集合并进每个文件。
 * 两个方向都按预设顺序重排，来回切换不会丢选择。
 */
export function setKeywordsShared(s: RenameSession, value: boolean): RenameSession {
  if (value === s.keywordsShared) return s;

  let sharedKeywords = s.sharedKeywords;
  let keywordsByFile = s.keywordsByFile;
  if (value) {
    const union = new Set(keywordsByFile.flat());
    sharedKeywords = s.keywords.filter((k) => union.has(k));
  } else {
    keywordsByFile = keywordsByFile.map((list) =>
      presetOrder([...list, ...sharedKeywords], s.keywords),
    );
  }
  return { ...s, keywordsShared: value, sharedKeywords, keywordsByFile };
}

/** 翻到第 index 个文件；越界时停在两端。 */
export function goTo(s: RenameSession, index: number): RenameSession {
  if (s.files.length === 0) return s;
  const next = Math.min(Math.max(index, 0), s.files.length - 1);
  return next === s.index ? s : { ...s, index: next };
}

/**
 * 用户在输入框里打字（旧版 Preview_TextChanged）。
 * 只要打过字，这个文件就进入手动模式，之后不再自动重拼。
 */
export function setManual(s: RenameSession, text: string): RenameSession {
  return { ...s, manualByFile: replaceAt(s.manualByFile, s.index, text) };
}

// ---------------------------------------------------------------- 内部工具

function isManual(s: RenameSession, i: number): boolean {
  return s.manualByFile[i] !== undefined;
}

/** 手动模式下点标签：追加 / 移除某一段（旧版 AddPart / RemovePart）。 */
function applyPart(s: RenameSession, i: number, value: string, add: boolean): RenameSession {
  const separator = s.separator || "-";
  const text = s.manualByFile[i] ?? "";
  let next: string;

  if (add) {
    const trimmed = text.trim();
    if (trimmed.length === 0) {
      next = value;
    } else if (splitParts(trimmed, separator).includes(value)) {
      return s; // 已经有这一段了
    } else {
      next = trimmed + separator + value;
    }
  } else {
    next = splitParts(text, separator)
      .filter((p) => p !== value)
      .join(separator);
  }

  return { ...s, manualByFile: replaceAt(s.manualByFile, i, next) };
}

/** 按分隔符把文件名拆成段（旧版 SplitParts）：去掉空白段，各段两端去空白。 */
function splitParts(text: string, separator: string): string[] {
  return text
    .split(separator || "-")
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

/**
 * 文件名里的非法字符（对齐 WPF RenameService.FindInvalidChars）：
 * `<>:"/\|?*` + 控制字符；去重、按首次出现顺序返回。
 * 后端 rename_file 会静默清理这些字符，这里先拦下来让用户看得见。
 */
const INVALID_NAME_CHARS = new Set(['<', '>', ':', '"', '/', '\\', '|', '?', '*']);

export function findInvalidChars(name: string): string[] {
  const found: string[] = [];
  for (const ch of name) {
    const code = ch.codePointAt(0) ?? 0;
    const invalid =
      INVALID_NAME_CHARS.has(ch) || code <= 0x1f || (code >= 0x7f && code <= 0x9f);
    if (invalid && !found.includes(ch)) found.push(ch);
  }
  return found;
}

function replaceAt<T>(list: T[], i: number, value: T): T[] {
  return list.map((x, k) => (k === i ? value : x));
}

/** 按预设里的先后顺序重排关键词。 */
function presetOrder(keywords: string[], order: string[]): string[] {
  return order.filter((k) => keywords.includes(k));
}
