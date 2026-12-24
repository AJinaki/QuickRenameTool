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
  /** 关键词；数组顺序用于设置页与重命名页的标签展示，选中拼接仍按点击顺序 */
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
 * 独立 → 共用：各文件已选关键词取并集，按文件顺序 + 各文件内的点击顺序合并；
 * 共用 → 独立：把共用集合追加到每个文件已选关键词之后。
 * 合并后仍保留点击顺序，不按设置页顺序重排（设置页顺序只用于标签展示）。
 */
export function setKeywordsShared(s: RenameSession, value: boolean): RenameSession {
  if (value === s.keywordsShared) return s;

  let sharedKeywords = s.sharedKeywords;
  let keywordsByFile = s.keywordsByFile;
  if (value) {
    const merged: string[] = [];
    for (const list of keywordsByFile) {
      for (const keyword of list) {
        if (!merged.includes(keyword)) merged.push(keyword);
      }
    }
    sharedKeywords = merged;
  } else {
    keywordsByFile = keywordsByFile.map((list) => {
      const merged = [...list];
      for (const keyword of sharedKeywords) {
        if (!merged.includes(keyword)) merged.push(keyword);
      }
      return merged;
    });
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

/**
 * 重新识别后替换某个文件的字段：只清空该文件旧的字段选择（下标已失效），
 * 手动文件名、关键词选择和其他文件都保持原样。
 */
export function replaceFields(
  s: RenameSession,
  index: number,
  fields: OcrField[],
): RenameSession {
  const file = s.files[index];
  if (!file) return s;
  return {
    ...s,
    files: replaceAt(s.files, index, { ...file, fields }),
    fieldsByFile: replaceAt(s.fieldsByFile, index, []),
  };
}

// ---------------------------------------------------------------- 内部工具

function isManual(s: RenameSession, i: number): boolean {
  return s.manualByFile[i] !== undefined;
}

/** 手动模式下用于识别“原子段”的已知值：当前文件所有字段值 + 当前生效的关键词 + 本次操作值。 */
function knownManualValues(s: RenameSession, i: number, extra: string): string[] {
  const values: string[] = [];
  const file = s.files[i];
  if (file) {
    for (const field of file.fields) {
      values.push(field.value);
    }
  }
  values.push(...keywordsFor(s, i), extra);
  return values;
}

/**
 * 手动模式下点标签：追加 / 移除某一段（旧版 AddPart / RemovePart）。
 *
 * 不能直接按分隔符 split：字段值本身可能含分隔符（例如日期 2029-10-17、
 * 单据号 XS-2026-12-07-0041）。先用已知字段值 / 关键词做最长优先的原子段切分，
 * 再按完整值比较，避免把日期拆成 2029 / 10 / 17 后既判不了重也删不掉。
 */
function applyPart(s: RenameSession, i: number, value: string, add: boolean): RenameSession {
  const separator = s.separator || "-";
  const text = s.manualByFile[i] ?? "";
  const target = value.trim();
  if (target.length === 0) return s;

  const parts = splitManualParts(text, separator, knownManualValues(s, i, target));
  let next: string;

  if (add) {
    const trimmed = text.trim();
    if (trimmed.length === 0) {
      next = target;
    } else if (parts.includes(target)) {
      return s; // 已经有这一段了
    } else {
      next = trimmed + separator + target;
    }
  } else {
    if (!parts.includes(target)) return s;
    next = parts.filter((p) => p !== target).join(separator);
  }

  return { ...s, manualByFile: replaceAt(s.manualByFile, i, next) };
}

/**
 * 手动文件名切段：已知值（日期、单号等）整体作为一个原子段，其余文本按分隔符切分。
 * 已知值按最长优先匹配，避免 XS-2026-12-07-0041 里的 2026-12-07 被错当成单独一段。
 */
function splitManualParts(text: string, separator: string, knownValues: string[]): string[] {
  const sep = separator || "-";
  const input = text.trim();
  if (input.length === 0) return [];

  const known = [...new Set(knownValues.map((v) => v.trim()).filter((v) => v.length > 0))].sort(
    (a, b) => b.length - a.length,
  );
  const parts: string[] = [];
  let raw = "";

  const flushRaw = (beforeKnown: boolean) => {
    let s = raw;
    raw = "";
    if (beforeKnown) {
      // 已知值前面的分隔符属于分隔符，不属于前一段
      let changed = true;
      while (changed) {
        changed = false;
        s = s.trimEnd();
        if (sep.length > 0 && s.endsWith(sep)) {
          s = s.slice(0, -sep.length);
          changed = true;
        }
      }
    }
    s = s.trim();
    if (s.length > 0) parts.push(s);
  };

  let i = 0;
  while (i < input.length) {
    const left = input.slice(0, i).trimEnd();
    const boundaryBefore = i === 0 || (sep.length > 0 && left.endsWith(sep));
    if (boundaryBefore) {
      const match = known.find((v) => {
        if (!input.startsWith(v, i)) return false;
        const right = input.slice(i + v.length).trimStart();
        return right.length === 0 || (sep.length > 0 && right.startsWith(sep));
      });
      if (match) {
        flushRaw(true);
        parts.push(match);
        i += match.length;
        if (sep.length > 0 && input.startsWith(sep, i)) i += sep.length;
        continue;
      }
    }
    raw += input[i];
    i += 1;
  }
  flushRaw(false);
  return parts;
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

// ---------------------------------------------------------------- 识别字段展示

const PLACEHOLDER_VALUES = new Set([
  "-",
  "--",
  "—",
  "——",
  "/",
  "无",
  "暂无",
  "不存在",
  "未找到",
  "未识别",
  "未提及",
  "未标注",
  "未知",
  "空",
  "null",
  "none",
  "n/a",
  "na",
]);

/** 字段名归一化：去空白、去括号补充、去标点、英文转小写（与后端 fields.rs 对齐）。 */
export function normalizeFieldName(name: string): string {
  let out = "";
  let depth = 0;
  for (const ch of name) {
    if ("(（[【{".includes(ch)) {
      depth += 1;
      continue;
    }
    if (")）]】}".includes(ch)) {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth > 0 || /\s/.test(ch)) continue;
    if (/[a-z0-9]/i.test(ch)) {
      out += ch.toLowerCase();
    } else if (/[\p{L}\p{N}]/u.test(ch)) {
      out += ch;
    }
  }
  return out;
}

export function isPlaceholderFieldValue(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return true;
  const compact = trimmed.replace(/\s+/g, "");
  const lower = compact.toLowerCase();
  if (PLACEHOLDER_VALUES.has(lower)) return true;
  return /^[-—_./\\·]+$/.test(lower);
}

/**
 * 重命名页的字段展示顺序：按当前预设的 ItemNames 排，预设外的字段保留原顺序放后面；
 * 只影响展示（和标签下标），选中后拼进文件名仍按用户的点击顺序。
 */
export function orderFieldsForDisplay(
  fields: OcrField[],
  itemNames: string[],
): OcrField[] {
  const rank = new Map<string, number>();
  itemNames.forEach((name, i) => {
    const key = normalizeFieldName(name);
    if (key && !rank.has(key)) rank.set(key, i);
  });
  return fields
    .map((field, i) => ({
      field,
      i,
      rank: rank.get(normalizeFieldName(field.name)) ?? Number.MAX_SAFE_INTEGER,
    }))
    .filter(
      ({ field }) =>
        field.name.trim().length > 0 &&
        !isPlaceholderFieldValue(field.value),
    )
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map(({ field }) => ({ name: field.name.trim(), value: field.value.trim() }));
}
