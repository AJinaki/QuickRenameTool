/**
 * 重命名会话的状态容器：把 renameModel 的纯函数接到 useReducer 上。
 * 页面只管 dispatch，不直接碰状态。
 */

import { useReducer } from "react";

import {
  createSession,
  goTo,
  setKeywordsFirst,
  setKeywordsShared,
  setManual,
  replaceFields,
  toggleField,
  toggleKeyword,
  type OcrField,
  type RenameFile,
  type RenamePreset,
  type RenameSession,
} from "../../lib/renameModel";

export type RenameAction =
  | { type: "toggle-field"; index: number }
  | { type: "toggle-keyword"; keyword: string }
  | { type: "keywords-first"; value: boolean }
  | { type: "keywords-shared"; value: boolean }
  | { type: "go-to"; index: number }
  | { type: "manual"; text: string }
  | { type: "replace-fields"; index: number; fields: OcrField[] };

function reducer(s: RenameSession, a: RenameAction): RenameSession {
  switch (a.type) {
    case "toggle-field":
      return toggleField(s, a.index);
    case "toggle-keyword":
      return toggleKeyword(s, a.keyword);
    case "keywords-first":
      return setKeywordsFirst(s, a.value);
    case "keywords-shared":
      return setKeywordsShared(s, a.value);
    case "go-to":
      return goTo(s, a.index);
    case "manual":
      return setManual(s, a.text);
    case "replace-fields":
      return replaceFields(s, a.index, a.fields);
  }
}

export function useRenameSession(
  files: RenameFile[],
  preset: RenamePreset,
  separator: string,
) {
  // files 变了就是新一批文件：调用方用 React key 重挂载本组件，这里不用处理
  const [state, dispatch] = useReducer(
    reducer,
    undefined,
    () => createSession(files, preset, separator),
  );
  return { state, dispatch };
}
