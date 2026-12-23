# 大模型 OCR 兼容性说明

> 调研时点：2026-12-14。模型迭代很快，以各家控制台实际列表为准。
> 本文回答一个问题：QuickRenameTool 的大模型回退用的是什么请求规格，哪些模型/服务可以接。

## 请求规格（本程序锁定的参数）

大模型回退走 **OpenAI 兼容协议**，这是目前所有主流厂商都提供、兼容面最广的规格：

- `POST {接口地址}/chat/completions`（接口地址填到 `/v1` 这一级即可，程序会自动拼上 `/chat/completions`）
- 请求头：`Authorization: Bearer {LLM_API_KEY}`
- 请求体（关键部分）：

  ```json
  {
    "model": "deepseek-flash",
    "stream": false,
    "messages": [{
      "role": "user",
      "content": [
        {"type": "text", "text": "…识别提示词（要求提取文档中所有明确字段，并给出预设字段名与常见别名提示）…"},
        {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,…"}}
      ]
    }]
  }
  ```

- 图片：png/jpg/jpeg 原样 base64（本程序限制单文件 10MB，远低于各家接口上限）
- **PDF：先用内置 pdfium 把第 1 页渲染成 JPEG（长边约 2000px，质量 85）再发**，腾讯云与大模型共用这一张图。原因见下文「PDF 为什么走渲染」
- 响应：取 `choices[0].message.content`，按约定解析 `{"fields":[{"name","value"}],"raw_text":"全文"}`；模型没按约定输出时把回复整体当全文兜底
- 字段匹配：提示词会让模型输出文档里的真实字段名，不只限于预设字段；程序再按「归一化精确匹配 > 别名 > 受控包含匹配」把字段归到预设字段并按规定顺序展示，空值/占位值（如「不存在」）隐藏，未匹配字段作为额外识别内容保留在末尾
- 不传 `temperature` / `max_tokens`，避免个别模型（思考型、推理型）拒绝参数

## 哪些模型可以用（图片 + PDF）

把 PDF 渲染成图片后，**所有 OpenAI 兼容协议下的视觉模型通用**：

| 服务 | 接口地址（BaseUrl） | 代表模型 | 备注 |
| --- | --- | --- | --- |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-flash` | 原生多模态，base64 传图，价格低，推荐入门 |
| 阿里云百炼 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-vl-max`、`qwen3-vl-*`（Qwen4 VL 以控制台为准） | compatible-mode 即 OpenAI 兼容层 |
| 智谱 | `https://open.bigmodel.cn/api/paas/v4` | `glm-4.6v`、GLM-5.4（自带视觉） | `glm-4v-flash` 有免费额度 |
| 火山方舟（豆包） | `https://ark.cn-beijing.volces.com/api/v3` | `doubao-seed-1.6` 系列 | 需在方舟控制台开通模型 |
| Moonshot（Kimi） | `https://api.moonshot.cn/v1` | `kimi-latest`（开视觉）、`moonshot-v1-*-vision` | 老版 vision 模型只收 base64，正好匹配本程序 |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | Gemini 4（Argon / Neon / Carbon） | 官方 OpenAI 兼容层 |
| OpenAI | `https://api.openai.com/v1` | GPT-6.3 Astra 及其视觉系 | |
| 聚合平台 | SiliconFlow `https://api.siliconflow.cn/v1`、OpenRouter `https://openrouter.ai/api/v1` | 各家视觉模型聚合 | 一个 Key 换着模型试 |
| 本地模型 | Ollama `http://localhost:11434/v1`、LM Studio `http://localhost:1234/v1` | `qwen2.5vl`、`gemma3`、`minicpm-v` 等 | 完全离线，`LLM_API_KEY` 随便填一个值即可 |

**不能用**：

- 纯文本模型：`qwen-plus`、`deepseek` 纯文本款、GLM-5.4 之外的纯文本款等 —— 请求能发出，但模型看不懂图片，会拒答或胡编
- Anthropic 官方端点（`api.anthropic.com`）：协议是 `/v1/messages`，不是 OpenAI 兼容格式；要接 Claude 系列请走 OpenRouter 等兼容网关
- 任何只提供原生 SDK（非 OpenAI 兼容层）的服务

## PDF 为什么走「渲染成 JPEG」

OpenAI 兼容协议的 `image_url` 内容块对 PDF 原始数据（`data:application/pdf;base64,…`）的支持并不可靠：截至调研时点，主流端点的兼容层都不收（Gemini 兼容层明确不支持，需走各家自己的文件上传接口；OpenAI 的 PDF 输入走 Responses/Files API 而非 chat/completions 的 `image_url`）。

把第 1 页渲染成 JPEG 后，PDF 与图片走完全相同的请求，对上表所有模型都可用 —— 这也与腾讯云路径「PDF 只识别第 1 页」的行为一致。腾讯云官方同样支持 JPG/JPEG 图片输入，所以腾讯云路径也发送这张渲染图（不再发原始 PDF），避免服务端解析大幅面 PDF 失败；腾讯云失败回退大模型时直接复用同一份 Base64，不重复渲染或编码。

pdfium.dll 随程序分发（BSD 许可，来自 [bblanchon/pdfium-binaries](https://github.com/bblanchon/pdfium-binaries)）。若该 dll 缺失，程序会降级为直发原始 PDF（仅极少数端点可用）；找到 pdfium 但渲染失败时会给出明确错误。

## 各家图片尺寸限制（参考）

本程序单文件 base64 上限 10MB，均低于以下各家上限，正常拖入无需关心：

| 服务 | 单图上限 | 请求体上限 |
| --- | --- | --- |
| DeepSeek | 32 MiB | 48 MiB |
| 阿里百炼 | 50 MiB（data URI 含前缀） | — |
| Gemini / OpenAI / 智谱 | ≥ 20 MiB | ≥ 20 MiB |

## 调研来源（2026-12-14）

- DeepSeek V4.1 Flash 发布与 Vision 指南：[deepseek.com/news](https://www.deepseek.com/en/news/deepseek-v4-1-flash)、[api-docs.deepseek.com/guides/vision](https://api-docs.deepseek.com/guides/vision)
- 阿里百炼 OpenAI 兼容调用视觉模型：[help.aliyun.com/zh/model-studio/qwen-vl-compatible-with-openai](https://help.aliyun.com/zh/model-studio/qwen-vl-compatible-with-openai)
- 智谱 GLM-5.4 / GLM-4.6V：[docs.bigmodel.cn](https://docs.bigmodel.cn/cn/guide/models/glm-5.4)、[GLM-4.6V](https://docs.bigmodel.cn/cn/guide/models/vlm/glm-4.6v)
- Kimi 视觉模型配置与 Chat API：[platform.kimi.com](https://platform.kimi.com/docs/guide/use-kimi-vision-model)、[Chat API](https://platform.kimi.com/docs/api/chat)
- Gemini OpenAI 兼容层与 PDF 限制：[aistudio.google.com/docs/openai](https://aistudio.google.com/docs/openai)、[官方论坛：兼容层不支持 PDF](https://discuss.ai.google.dev/t/openai-compatibility-for-pdf-file/77388)
- OpenAI 视觉指南与 GPT-6.3 发布：[developers.openai.com/api/docs/guides/images-vision](https://developers.openai.com/api/docs/guides/images-vision)、[introducing-gpt-6-3-astra](https://openai.com/zh-Hans-CN/index/introducing-gpt-6-3-astra)
