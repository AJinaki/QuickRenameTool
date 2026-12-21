/**
 * 设置页「凭据 + 缓存」面板的状态与动作，OCR / 大模型 / 缓存三个手风琴共用。
 *
 * - 凭据只读「设了没有」，值永远不进前端（见 commands/config.rs）；
 * - ?preview= 模式填示例数据，不发命令；
 * - 真实模式自己拉凭据与缓存条数，读失败经 onLoadError 交给页面报错，
 *   与「读取设置失败」走同一条提示路径；
 * - 测试连接返回结果文本，展示方式（弹窗）由页面决定。
 */

import { useCallback, useEffect, useRef, useState } from "react";

import {
  describeError,
  llmCredentialStatus,
  llmTestConnection,
  ocrCacheClear,
  ocrCacheCount,
  ocrCredentialStatus,
  ocrTestConnection,
  type CredentialStatus,
} from "../../lib/ipc";

export function useOcrPanel(
  preview: boolean,
  onLoadError: (err: unknown) => void,
) {
  const [ocr, setOcr] = useState<CredentialStatus | null>(null);
  const [llm, setLlm] = useState<CredentialStatus | null>(null);
  const [ocrTesting, setOcrTesting] = useState(false);
  const [llmTesting, setLlmTesting] = useState(false);
  const [cacheCount, setCacheCount] = useState<number | null>(null);
  const onLoadErrorRef = useRef(onLoadError);
  onLoadErrorRef.current = onLoadError;
  /** 只采用最后一次刷新请求的结果，避免慢请求覆盖新值 */
  const loadSeq = useRef(0);

  const refresh = useCallback(async () => {
    if (preview) {
      // 让徽标和凭据行在纯浏览器里也有内容可看（SECRET_* 已配置、LLM 未配置）
      setOcr({
        configured: true,
        keys: [
          { name: "SECRET_ID", configured: true },
          { name: "SECRET_KEY", configured: true },
        ],
      });
      setLlm({ configured: false, keys: [{ name: "LLM_API_KEY", configured: false }] });
      return;
    }

    const seq = ++loadSeq.current;
    try {
      const [ocrStatus, llmStatus] = await Promise.all([
        ocrCredentialStatus(),
        llmCredentialStatus(),
      ]);
      if (seq !== loadSeq.current) return;
      setOcr(ocrStatus);
      setLlm(llmStatus);
    } catch (err) {
      if (seq === loadSeq.current) onLoadErrorRef.current(err);
    }
    // 缓存条数读失败保持原值，不拦着页面
    void ocrCacheCount()
      .then((n) => {
        if (seq === loadSeq.current) setCacheCount(n);
      })
      .catch(() => {});
  }, [preview]);

  useEffect(() => {
    void refresh();
    return () => {
      loadSeq.current++;
    };
  }, [refresh]);

  /** 测试腾讯云连接，返回结果文本。失败（命令抛错）时也包成文本返回。 */
  const testConnection = async (): Promise<string> => {
    setOcrTesting(true);
    try {
      return await ocrTestConnection();
    } catch (err) {
      return `连接失败：${describeError(err)}`;
    } finally {
      setOcrTesting(false);
    }
  };

  /** 测试大模型连接，返回结果文本。读的是已保存的配置，未保存就先点 ✓。 */
  const testLlmConnection = async (): Promise<string> => {
    setLlmTesting(true);
    try {
      return await llmTestConnection();
    } catch (err) {
      return `连接失败：${describeError(err)}`;
    } finally {
      setLlmTesting(false);
    }
  };

  /** 清空缓存，返回删除条数。失败时 throw，由调用方决定怎么报错。 */
  const clearCache = async (): Promise<number> => {
    const n = await ocrCacheClear();
    setCacheCount(0);
    return n;
  };

  return {
    ocr,
    llm,
    ocrTesting,
    llmTesting,
    cacheCount,
    testConnection,
    testLlmConnection,
    clearCache,
    refresh,
  };
}
