/**
 * İşlem hattı: tipler, doğrulama, koşul değerlendirme, hazır şablon.
 *
 * Geçit (işçi) ve panel (düzenleyici) aynı kuralları kullanır; bir
 * yapılandırma panelde geçerliyse işçide de geçerlidir.
 */

/* ============================================================
   TİPLER
   ============================================================ */

export type FieldType = "integer" | "boolean" | "string" | "string_list";

export interface OutputField {
  name: string;
  type: FieldType;
  description: string;
  required: boolean;
  min?: number | null;
  max?: number | null;
  /** string: en fazla karakter · string_list: en fazla öğe */
  max_length?: number | null;
}

export interface AiJsonConfig {
  /** Paneldeki takma ad (ör. "haber-degerlendirme") */
  route_alias: string;
  system_prompt: string;
  /** {{title}}, {{summary}}, {{body}} … iş girdisindeki alanlar */
  user_template: string;
  fields: OutputField[];
  /** Girdi alanı başına en fazla karakter (uzun haberde maliyeti sınırlar) */
  max_input_chars: number;
  temperature: number | null;
  max_output_tokens: number;
}

export interface TranslateConfig {
  source_lang: string;
  languages: string[];
  /** Çevrilecek iş girdisi alanları; sonuç aynı adlarla döner */
  fields: string[];
  /** Çeviri motoru modeli (sağlayıcı türü "translator") */
  engine_model_id: string | null;
  /** Motor başarısız olursa veya kalite kontrolü geçmezse kullanılacak AI takma adı (boş = yok) */
  fallback_route_alias: string | null;
  beam_size: number;
  /** Sayılar çeviride kaybolursa yedeğe geç */
  check_numbers: boolean;
  /**
   * Motor geçici olarak yanıt vermezse (yeniden başlıyor, model yükleniyor):
   * true → önce bekleyip motoru tekrar dene, yalnızca son denemede yedek AI'ya geç (AI maliyeti oluşmaz)
   * false → hemen yedek AI ile çevir (gecikme olmaz)
   * Kalite kontrolü geçmeyen çeviri her durumda hemen yedeğe gider. Eski kayıtlarda yoksa true sayılır.
   */
  engine_retry_first?: boolean;
}

export type ConditionOp = ">=" | ">" | "<=" | "<" | "==" | "!=";

export interface StepCondition {
  /** Hangi adımın sonucuna bakılacak */
  step: string;
  field: string;
  op: ConditionOp;
  value: number | boolean | string;
}

export type StepKind = "ai_json" | "translate";

export interface PipelineStep {
  id: string;
  key: string;
  name: string;
  kind: StepKind;
  position: number;
  is_enabled: boolean;
  config: AiJsonConfig | TranslateConfig;
  condition: StepCondition | null;
}

export type JobStatus = "queued" | "running" | "done" | "partial" | "failed" | "canceled";
export type TaskStatus = "waiting" | "queued" | "running" | "done" | "failed" | "skipped" | "canceled";

export const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;
export const LANG_RE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;
export const FIELD_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,39}$/;

export const LANG_LABEL: Record<string, string> = {
  tr: "Türkçe", en: "İngilizce", ru: "Rusça", ar: "Arapça", de: "Almanca", fr: "Fransızca",
  es: "İspanyolca", it: "İtalyanca", bg: "Bulgarca", el: "Yunanca", fa: "Farsça", uk: "Ukraynaca",
  az: "Azerbaycan Türkçesi", ka: "Gürcüce", ro: "Romence", zh: "Çince", ja: "Japonca", ko: "Korece",
  pt: "Portekizce", nl: "Felemenkçe", sq: "Arnavutça", bs: "Boşnakça", sr: "Sırpça", ku: "Kürtçe",
};

/* ============================================================
   DOĞRULAMA — hata mesajları panelde doğrudan gösterilir
   ============================================================ */

export function validateFields(fields: unknown): string | null {
  if (!Array.isArray(fields) || fields.length === 0) return "En az bir çıktı alanı tanımla";
  if (fields.length > 30) return "En fazla 30 alan tanımlanabilir";
  const seen = new Set<string>();
  for (const f of fields as OutputField[]) {
    if (!f || typeof f.name !== "string" || !FIELD_RE.test(f.name)) return `Alan adı geçersiz: '${f?.name ?? ""}' (harf, rakam, alt çizgi)`;
    if (seen.has(f.name)) return `Aynı alan iki kez tanımlanmış: ${f.name}`;
    seen.add(f.name);
    if (!["integer", "boolean", "string", "string_list"].includes(f.type)) return `'${f.name}' alanının türü geçersiz`;
    if (f.min != null && f.max != null && Number(f.min) > Number(f.max)) return `'${f.name}': en küçük değer en büyükten büyük olamaz`;
  }
  return null;
}

export function validateAiConfig(c: AiJsonConfig): string | null {
  if (!c.route_alias?.trim()) return "Model (takma ad) seç";
  if (!c.system_prompt?.trim()) return "Talimat (sistem mesajı) boş olamaz";
  if (!c.user_template?.trim()) return "Haber şablonu boş olamaz";
  if (!(c.max_input_chars >= 200 && c.max_input_chars <= 200_000)) return "Alan başına karakter sınırı 200 ile 200.000 arasında olmalı";
  if (c.temperature != null && !(c.temperature >= 0 && c.temperature <= 2)) return "Sıcaklık 0 ile 2 arasında olmalı";
  if (!(c.max_output_tokens >= 16 && c.max_output_tokens <= 32_000)) return "En fazla çıkış token 16 ile 32.000 arasında olmalı";
  return validateFields(c.fields);
}

export function validateTranslateConfig(c: TranslateConfig): string | null {
  if (!LANG_RE.test(c.source_lang ?? "")) return "Kaynak dil kodu geçersiz";
  if (!Array.isArray(c.languages) || c.languages.length === 0) return "En az bir hedef dil seç";
  if (c.languages.length > 20) return "En fazla 20 hedef dil";
  for (const l of c.languages) {
    if (!LANG_RE.test(l)) return `Dil kodu geçersiz: '${l}'`;
    if (l === c.source_lang) return "Hedef dil kaynak dille aynı olamaz";
  }
  if (new Set(c.languages).size !== c.languages.length) return "Aynı dil iki kez seçilmiş";
  if (!Array.isArray(c.fields) || c.fields.length === 0) return "Çevrilecek en az bir alan seç";
  for (const f of c.fields) if (!FIELD_RE.test(f)) return `Alan adı geçersiz: '${f}'`;
  if (!c.engine_model_id && !c.fallback_route_alias) return "Çeviri motoru ya da yedek AI modelinden en az biri seçilmeli";
  if (!(c.beam_size >= 1 && c.beam_size <= 8)) return "Işın genişliği (beam) 1 ile 8 arasında olmalı";
  return null;
}

export function validateCondition(c: StepCondition | null, ownKey: string, otherKeys: string[]): string | null {
  if (!c) return null;
  if (!otherKeys.includes(c.step)) return `Koşuldaki adım bulunamadı: '${c.step}'`;
  if (c.step === ownKey) return "Bir adım kendi sonucuna bağlanamaz";
  if (!FIELD_RE.test(c.field ?? "")) return "Koşul alanı geçersiz";
  if (![">=", ">", "<=", "<", "==", "!="].includes(c.op)) return "Koşul işleci geçersiz";
  return null;
}

/* ============================================================
   KOŞUL
   ============================================================ */

/** Koşul sağlanıyor mu? Alan yoksa veya türü uyuşmazsa: hayır */
export function evaluateCondition(c: StepCondition, stepResult: unknown): boolean {
  if (!stepResult || typeof stepResult !== "object") return false;
  const v = (stepResult as Record<string, unknown>)[c.field];
  if (v === undefined || v === null) return false;
  const target = c.value;
  if (typeof target === "number") {
    const n = typeof v === "number" ? v : Number(v);
    if (!Number.isFinite(n)) return false;
    switch (c.op) {
      case ">=": return n >= target;
      case ">": return n > target;
      case "<=": return n <= target;
      case "<": return n < target;
      case "==": return n === target;
      case "!=": return n !== target;
    }
  }
  if (typeof target === "boolean") {
    const b = typeof v === "boolean" ? v : String(v).toLowerCase() === "true";
    return c.op === "!=" ? b !== target : c.op === "==" ? b === target : false;
  }
  const s = String(v);
  return c.op === "!=" ? s !== String(target) : c.op === "==" ? s === String(target) : false;
}

export function describeCondition(c: StepCondition | null): string {
  if (!c) return "Her işte çalışır";
  const v = typeof c.value === "boolean" ? (c.value ? "evet" : "hayır") : String(c.value);
  return `Yalnızca ${c.step}.${c.field} ${c.op} ${v} olduğunda`;
}

/* ============================================================
   AI ÇIKTISI: şema metni ve normalleştirme
   ============================================================ */

/** Modele gösterilen JSON biçimi tarifi */
export function schemaInstruction(fields: OutputField[]): string {
  const lines = fields.map((f) => {
    let t = f.type === "integer" ? "tam sayı" : f.type === "boolean" ? "true veya false" : f.type === "string_list" ? "metin dizisi" : "metin";
    if (f.type === "integer" && (f.min != null || f.max != null)) t += ` (${f.min ?? "…"}–${f.max ?? "…"})`;
    if (f.type === "string" && f.max_length) t += ` (en fazla ${f.max_length} karakter)`;
    return `  "${f.name}": ${t}${f.required ? "" : " — isteğe bağlı"} — ${f.description}`;
  });
  return `Yanıtını YALNIZCA aşağıdaki alanları içeren tek bir JSON nesnesi olarak ver. Açıklama, kod bloğu veya başka metin ekleme.\n{\n${lines.join("\n")}\n}`;
}

export class OutputError extends Error {
  constructor(message: string) { super(message); }
}

/** Model yanıtını ayrıştır, türleri düzelt, sınırları uygula. Zorunlu alan eksikse hata. */
export function normalizeOutput(raw: string, fields: OutputField[]): Record<string, unknown> {
  let text = raw.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fence) text = fence[1]!.trim();
  if (!text.startsWith("{")) {
    const i = text.indexOf("{"), j = text.lastIndexOf("}");
    if (i >= 0 && j > i) text = text.slice(i, j + 1);
  }
  let obj: Record<string, unknown>;
  try {
    const j = JSON.parse(text);
    if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error();
    obj = j as Record<string, unknown>;
  } catch {
    throw new OutputError(`Model geçerli JSON döndürmedi: ${raw.slice(0, 160)}`);
  }

  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = obj[f.name];
    let val: unknown = undefined;
    if (v !== undefined && v !== null && v !== "") {
      if (f.type === "integer") {
        const n = Math.round(Number(typeof v === "string" ? v.replace(",", ".") : v));
        if (Number.isFinite(n)) {
          let x = n;
          if (f.min != null) x = Math.max(Number(f.min), x);
          if (f.max != null) x = Math.min(Number(f.max), x);
          val = x;
        }
      } else if (f.type === "boolean") {
        if (typeof v === "boolean") val = v;
        else {
          const s = String(v).trim().toLocaleLowerCase("tr");
          if (["true", "evet", "yes", "1", "uygun"].includes(s)) val = true;
          else if (["false", "hayır", "hayir", "no", "0", "uygun değil"].includes(s)) val = false;
        }
      } else if (f.type === "string") {
        const s = (typeof v === "string" ? v : String(v)).replace(/\s+\n/g, "\n").trim();
        if (s) val = f.max_length ? s.slice(0, Number(f.max_length)) : s;
      } else if (f.type === "string_list") {
        const arr = Array.isArray(v) ? v : String(v).split(/[,;\n]/);
        const seen = new Set<string>();
        const list: string[] = [];
        for (const x of arr) {
          const s = String(x).trim();
          const k = s.toLocaleLowerCase("tr");
          if (!s || seen.has(k)) continue;
          seen.add(k);
          list.push(s.slice(0, 200));
        }
        if (list.length) val = f.max_length ? list.slice(0, Number(f.max_length)) : list;
      }
    }
    if (val === undefined) {
      if (f.required) throw new OutputError(`Zorunlu alan eksik veya geçersiz: ${f.name}`);
      continue;
    }
    out[f.name] = val;
  }
  return out;
}

/** Şablondaki {{alan}} yerlerini doldur; uzun alanları kısalt */
export function fillTemplate(tpl: string, input: Record<string, unknown>, maxChars: number): string {
  return tpl.replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g, (_, k: string) => {
    const v = input[k];
    if (v == null) return "";
    const s = typeof v === "string" ? v : JSON.stringify(v);
    return s.length > maxChars ? s.slice(0, maxChars) + " […]" : s;
  });
}

/* ============================================================
   ÇEVİRİ KALİTE KONTROLÜ
   ============================================================ */

/** Metindeki sayılar (1.250, 3,5, 2026 …) ayraçsız biçimde */
/**
 * Metindeki sayıları yazım biçiminden bağımsız olarak çıkarır:
 * "14.32" (Türkçe saat) = "14:32" (İngilizce saat), "5,2" = "5.2", "1.250" = "1,250" = "1 250" (Rusça binlik)
 * = "١٬٢٥٠" (Arapça). Ayraçlar atılıp yalnızca rakam dizisi karşılaştırılır.
 */
export function extractNumbers(s: string): string[] {
  const t = s
    // Doğu Arapça / Farsça rakamlar → 0-9
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    // Boşlukla yazılmış binlik gruplar ("1 250", "12 500 000"; normal, bölünmez ve ince boşluk)
    .replace(/(\d)[ \u00A0\u202F\u2009](?=\d{3}(?!\d))/g, "$1");
  // Rakam grupları arasındaki . , : ve Arapça ondalık/binlik ayraçları (٫ ٬) aynı sayıyı oluşturur
  const m = t.match(/\d+(?:[.,:\u066B\u066C]\d+)*/g) ?? [];
  return m.map((x) => x.replace(/[.,:\u066B\u066C]/g, "")).filter((x) => x.length > 0).sort();
}

/**
 * Kaynaktaki her sayı çeviride de geçiyor mu?
 * Doğu Arapça rakamları (٠-٩) Batı rakamlarına çevrilerek karşılaştırılır.
 */
export function missingNumbers(source: string, translated: string): string[] {
  const out = extractNumbers(translated);
  const pool = new Map<string, number>();
  for (const n of out) pool.set(n, (pool.get(n) ?? 0) + 1);
  const missing: string[] = [];
  for (const n of extractNumbers(source)) {
    // Tek basamaklı sayılar çeviride sık sık yazıyla yazılır ("3 binada" → "three buildings");
    // bunlar yanlış alarm üretmesin. Tarih, saat, büyüklük, miktar gibi çok basamaklılar denetlenir.
    if (n.length < 2) continue;
    const c = pool.get(n) ?? 0;
    if (c > 0) pool.set(n, c - 1);
    else missing.push(n);
  }
  return missing;
}

/* ============================================================
   HAZIR ŞABLON: HABER İŞLEME
   ============================================================ */

export const NEWS_EVAL_PROMPT = `Sen deneyimli bir Türk haber editörüsün. Sana verilen haberi değerlendir.

ÖNEM PUANI (0–10):
- 9–10: Ülke genelini ilgilendiren son dakika, can kaybı olan büyük olay, deprem, savaş, seçim sonucu
- 7–8: Bölgeyi ya da geniş kesimi doğrudan etkileyen önemli gelişme (zam, kanun, büyük kaza, önemli karar)
- 4–6: Yerel ama okurun ilgisini çekecek haber (belediye hizmeti, yerel olay, ekonomi verisi)
- 1–3: Rutin duyuru, tanıtım, magazin, düşük ilgi
- 0: Haber değeri yok

ÇOCUĞA UYGUNLUK:
false olmalı eğer haber; şiddet, cinayet, intihar, cinsel içerik, istismar, ayrıntılı kaza/yaralanma, uyuşturucu, kumar veya ağır korku/travma içeriyorsa. Diğer durumlarda true.

INSTAGRAM BAŞLIĞI:
Haberin özünü veren, merak uyandıran ama yanıltmayan, tık tuzağı olmayan kısa Türkçe başlık. En fazla 120 karakter. Abartı, büyük harfle bağırma ve emoji kullanma.`;

export const NEWS_SUMMARY_PROMPT = `Sen deneyimli bir Türk haber editörüsün. Sana verilen haberin orta uzunlukta, tarafsız bir özetini yaz.

KURALLAR:
- 3–5 cümle, yaklaşık 60–110 kelime
- Kim, ne, nerede, ne zaman, neden sorularını yanıtla
- Haberde olmayan bilgi ekleme, yorum katma
- Sayıları, isimleri ve tarihleri haberdeki gibi koru`;

export const NEWS_TEMPLATE = `Başlık: {{title}}

Spot: {{summary}}

Metin:
{{body}}`;

export interface StepDraft {
  key: string;
  name: string;
  kind: StepKind;
  is_enabled: boolean;
  config: AiJsonConfig | TranslateConfig;
  condition: StepCondition | null;
}

/** Kuzeybatı'nın alan adlarıyla uyumlu hazır hat */
export function newsPipelineTemplate(opts: { evalAlias: string; summaryAlias: string; engineModelId: string | null; fallbackAlias: string | null }): StepDraft[] {
  return [
    {
      key: "degerlendirme",
      name: "Değerlendirme",
      kind: "ai_json",
      is_enabled: true,
      condition: null,
      config: {
        route_alias: opts.evalAlias,
        system_prompt: NEWS_EVAL_PROMPT,
        user_template: NEWS_TEMPLATE,
        max_input_chars: 3000,
        temperature: 0.2,
        max_output_tokens: 400,
        fields: [
          { name: "onem_puani", type: "integer", description: "haberin önem puanı", required: true, min: 0, max: 10 },
          { name: "cocuk_guvenli", type: "boolean", description: "haber çocuklara uygun mu", required: true },
          { name: "instagram", type: "string", description: "Instagram için kısa haber başlığı", required: true, max_length: 160 },
        ],
      } satisfies AiJsonConfig,
    },
    {
      key: "ozet",
      name: "Özet",
      kind: "ai_json",
      is_enabled: true,
      condition: { step: "degerlendirme", field: "onem_puani", op: ">=", value: 8 },
      config: {
        route_alias: opts.summaryAlias,
        system_prompt: NEWS_SUMMARY_PROMPT,
        user_template: NEWS_TEMPLATE,
        max_input_chars: 12000,
        temperature: 0.3,
        max_output_tokens: 600,
        fields: [
          { name: "ozet", type: "string", description: "haberin orta uzunlukta özeti", required: true, max_length: 1500 },
        ],
      } satisfies AiJsonConfig,
    },
    {
      key: "ceviri",
      name: "Çeviri",
      kind: "translate",
      is_enabled: true,
      condition: null,
      config: {
        source_lang: "tr",
        languages: ["en", "ru", "ar"],
        fields: ["title", "summary", "body"],
        engine_model_id: opts.engineModelId,
        fallback_route_alias: opts.fallbackAlias,
        beam_size: 2,
        check_numbers: true,
        engine_retry_first: true,
      } satisfies TranslateConfig,
    },
  ];
}
