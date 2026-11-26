"""
Cümle bölme.

Çeviri modelleri kısa girdilerde en iyi sonucu verir; uzun bir
paragrafı tek parça vermek cümle atlamaya (eksik çeviri) yol açabilir.
Bu yüzden her paragraf cümlelere bölünür, cümleler topluca çevrilir
ve aynı sırayla yeniden birleştirilir.

Türkçe haber metnine göre ayarlıdır: "Dr.", "Prof.", "vb.", "3.5",
"15.30", "1.250", "A.Ş." gibi noktalar cümle sonu sayılmaz.
"""

from __future__ import annotations

import re

# Nokta ile biten ama cümle bitirmeyen kısaltmalar (küçük harfe çevrilmiş)
_ABBREV = {
    "dr", "prof", "doç", "doc", "av", "uzm", "op", "yrd", "öğr", "ogr", "gör", "gor", "arş", "ars",
    "sn", "bkz", "vb", "vs", "örn", "orn", "no", "nr", "tel", "s", "sy", "yy", "mö", "ms", "st", "cad",
    "sok", "mah", "mh", "apt", "blv", "bul", "km", "kg", "gr", "lt", "mr", "mrs", "ms", "jr", "sr",
    "inc", "ltd", "şti", "sti", "a.ş", "as", "co", "corp", "gen", "org", "kur", "alb", "bnb", "yzb",
    "ütğm", "tğm", "kd", "çvş", "uzm.çvş", "ord", "müh", "muh", "ecz", "vet", "hz", "ing", "fr", "jan",
}

_SENT_END = re.compile(r"([.!?…]+[\"'”’»)\]]*)(\s+)")


def split_sentences(text: str) -> list[str]:
    """Paragrafı cümlelere böl. Boş girdi boş liste döner."""
    text = text.strip()
    if not text:
        return []
    out: list[str] = []
    start = 0
    for m in _SENT_END.finditer(text):
        end = m.end(1)
        candidate = text[start:end]
        before = text[start:m.start(1)]
        # Son kelime (noktadan önceki)
        last_word = re.split(r"\s+", before.strip())[-1] if before.strip() else ""
        lw = last_word.lower().strip("(\"'“‘«")
        nxt = text[m.end():m.end() + 1]
        punct = m.group(1)
        if punct.startswith(".") and len(punct.rstrip("\"'”’»)]")) == 1:
            # Kısaltma: "Dr." "vb." — ya da tek harf (baş harf: "M. Kemal")
            if lw in _ABBREV or (len(lw) == 1 and lw.isalpha()):
                continue
            # Sayı içi nokta: "3. sırada" (sıra sayısı) ardından küçük harf gelirse bölme
            if lw.isdigit() and nxt and nxt.islower():
                continue
            # Sonraki karakter küçük harfse büyük olasılıkla cümle bitmedi
            if nxt and nxt.islower():
                continue
        out.append(candidate.strip())
        start = m.end()
    rest = text[start:].strip()
    if rest:
        out.append(rest)
    return [s for s in out if s]


_SOFT_BREAK = re.compile(r"(?<=[,;:])\s+")


def split_long(sentence: str, count_tokens, max_tokens: int) -> list[str]:
    """
    Model sınırını aşan cümleyi virgül/noktalı virgülden, gerekirse
    kelime sınırından böl. Hiçbir zaman kelimenin ortasından bölmez.
    """
    if count_tokens(sentence) <= max_tokens:
        return [sentence]
    parts: list[str] = []
    buf = ""
    for piece in _SOFT_BREAK.split(sentence):
        trial = f"{buf} {piece}".strip() if buf else piece
        if count_tokens(trial) <= max_tokens:
            buf = trial
            continue
        if buf:
            parts.append(buf)
        if count_tokens(piece) <= max_tokens:
            buf = piece
            continue
        # Virgülsüz çok uzun parça: kelime kelime doldur
        buf = ""
        for word in piece.split():
            trial = f"{buf} {word}".strip() if buf else word
            if buf and count_tokens(trial) > max_tokens:
                parts.append(buf)
                buf = word
            else:
                buf = trial
    if buf:
        parts.append(buf)
    return parts
