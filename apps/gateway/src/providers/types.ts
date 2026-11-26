import type { ModelRow } from "@aip/core/types";
import type { ProviderRuntime } from "../config.ts";

export type ChatBody = Record<string, unknown> & {
  model?: string;
  messages?: unknown;
  stream?: boolean;
  stream_options?: { include_usage?: boolean } | null;
};

export interface Usage { tokensIn: number; tokensOut: number }

export interface CallInput {
  provider: ProviderRuntime;
  model: ModelRow;
  /** Sağlayıcıya gidecek gövde (model adı ve düzeltmeler uygulanmış) */
  body: ChatBody;
  signal: AbortSignal;
}

export interface JsonResult {
  kind: "json";
  /** OpenAI biçiminde yanıt */
  body: Record<string, unknown>;
  usage: Usage;
}

export interface StreamResult {
  kind: "stream";
  /**
   * OpenAI biçiminde SSE "data:" yükleri (JSON metni). Son öğeden
   * sonra istemciye "[DONE]" geçit tarafından yazılır.
   */
  chunks: AsyncIterator<string>;
  /** Akış bittiğinde dolu olur */
  usage: () => Usage;
  /** Akıştan toplanan metin (kayıt için, kısaltılmış) */
  text: () => string;
}

export interface ProviderAdapter {
  call(input: CallInput, stream: boolean, clientWantsUsage: boolean): Promise<JsonResult | StreamResult>;
}
