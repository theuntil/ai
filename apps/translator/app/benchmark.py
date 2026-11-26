"""
Hız ve kalite ölçümü — sunucuda, gerçek haberlerle.

Kullanım (çeviri motoru konteynerinin içinde):

  python -m app.benchmark /models/haberler.jsonl --langs en,ru,ar --limit 20

haberler.jsonl: her satırda {"title": "...", "summary": "...", "body": "..."}

Çıktı:
  - ekrana: haber başına süre, saniyede kelime, tepe bellek, günlük kapasite tahmini
  - /models/benchmark-sonuc.jsonl: her haberin çevirisi (editör değerlendirmesi için)
"""

from __future__ import annotations

import argparse
import json
import resource
import time

from .engine import Engine


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("file")
    ap.add_argument("--langs", default="en,ru,ar")
    ap.add_argument("--limit", type=int, default=20)
    ap.add_argument("--beam", type=int, default=None)
    ap.add_argument("--out", default="/models/benchmark-sonuc.jsonl")
    a = ap.parse_args()

    langs = [x.strip() for x in a.langs.split(",") if x.strip()]
    news = []
    with open(a.file, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                news.append(json.loads(line))
            if len(news) >= a.limit:
                break
    if not news:
        raise SystemExit("Dosyada haber yok")

    eng = Engine()
    t0 = time.time()
    eng.load()
    print(f"Model yüklendi: {time.time() - t0:.1f} sn  (iş parçacığı: {eng.s.threads}, beam: {a.beam or eng.s.beam_size})")
    for lang in langs:
        if not eng.supports(lang):
            raise SystemExit(f"Model bu dili desteklemiyor: {lang}")

    total_words = 0
    total_s = 0.0
    per_article: list[float] = []
    with open(a.out, "w", encoding="utf-8") as out:
        for i, n in enumerate(news, 1):
            fields = {k: n.get(k, "") for k in ("title", "summary", "body") if n.get(k)}
            words = sum(len(v.split()) for v in fields.values())
            t_art = time.time()
            row = {"kaynak": fields, "ceviri": {}}
            for lang in langs:
                paras: list[tuple[str, int]] = []
                texts: list[str] = []
                for k, v in fields.items():
                    for p in [x for x in v.split("\n") if x.strip()]:
                        paras.append((k, len(texts)))
                        texts.append(p.strip())
                r = eng.translate(texts, "tr", lang, a.beam)
                res: dict[str, list[str]] = {}
                for (k, idx) in paras:
                    res.setdefault(k, []).append(r["translations"][idx])
                row["ceviri"][lang] = {k: "\n".join(v) for k, v in res.items()}
            dt = time.time() - t_art
            per_article.append(dt)
            total_words += words * len(langs)
            total_s += dt
            out.write(json.dumps(row, ensure_ascii=False) + "\n")
            print(f"[{i}/{len(news)}] {words} kelime × {len(langs)} dil: {dt:.1f} sn")

    wps = total_words / total_s if total_s else 0
    avg = sum(per_article) / len(per_article)
    peak_mb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024
    per_day = 86400 / avg if avg else 0
    print("\n===== SONUÇ =====")
    print(f"Ortalama haber ({len(langs)} dil): {avg:.1f} sn")
    print(f"Hız: {wps:.1f} kelime/sn (çevrilen kaynak kelime)")
    print(f"Tepe bellek: {peak_mb:.0f} MB")
    print(f"Günlük kapasite (kesintisiz çalışırsa): ~{per_day:.0f} haber")
    print(f"Çeviriler: {a.out}")


if __name__ == "__main__":
    main()
