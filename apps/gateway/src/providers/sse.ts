/**
 * SSE (Server-Sent Events) ayrıştırıcı.
 * Satır sonu \n, \r\n veya \r olabilir; olaylar boş satırla ayrılır.
 * Tek bir olay çok sayıda parçaya bölünmüş gelebilir — tamponlanır.
 */
export interface SseEvent { event: string; data: string }

const MAX_EVENT_BYTES = 8 * 1024 * 1024;

export async function* parseSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let event = "";
  let data: string[] = [];

  const flushEvent = (): SseEvent | null => {
    if (data.length === 0) { event = ""; return null; }
    const ev = { event: event || "message", data: data.join("\n") };
    event = ""; data = [];
    return ev;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      if (buf.length > MAX_EVENT_BYTES) throw new Error("SSE olayı çok büyük");

      let idx: number;
      while ((idx = buf.search(/\r\n|\r|\n/)) >= 0) {
        const line = buf.slice(0, idx);
        const sepLen = buf[idx] === "\r" && buf[idx + 1] === "\n" ? 2 : 1;
        // \r tek başına tamponun sonundaysa, \n gelebilir: bekle
        if (buf[idx] === "\r" && idx + 1 === buf.length) break;
        buf = buf.slice(idx + sepLen);

        if (line === "") {
          const ev = flushEvent();
          if (ev) yield ev;
          continue;
        }
        if (line.startsWith(":")) continue;   // yorum / keep-alive
        const c = line.indexOf(":");
        const field = c >= 0 ? line.slice(0, c) : line;
        let val = c >= 0 ? line.slice(c + 1) : "";
        if (val.startsWith(" ")) val = val.slice(1);
        if (field === "event") event = val;
        else if (field === "data") data.push(val);
      }
    }
    buf += decoder.decode();
    if (buf.length > 0) {
      for (const line of buf.split(/\r\n|\r|\n/)) {
        if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        else if (line.startsWith("event:")) event = line.slice(6).trim();
      }
    }
    const last = flushEvent();
    if (last) yield last;
  } finally {
    try { await reader.cancel(); } catch { /* zaten kapalı */ }
    reader.releaseLock();
  }
}
