"""
Çeviri motoru testleri.

Gerçek MADLAD modeli (~3 GB) testte indirilmez. Bunun yerine:
  - cümle bölme Türkçe haber örnekleriyle,
  - HTTP uçları "fake" arka uçla,
  - CTranslate2 yolu (dil etiketi, </s>, çözme, toplu çağrı) sahte
    Translator/SentencePiece nesneleriyle
sınanır.
"""

import importlib
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from app.segment import split_long, split_sentences  # noqa: E402


# ------------------------------------------------------------------
#  Cümle bölme
# ------------------------------------------------------------------

def test_basic_sentences():
    assert split_sentences("Yol açıldı. Vali konuştu! Neden mi? Çünkü gerekti.") == [
        "Yol açıldı.", "Vali konuştu!", "Neden mi?", "Çünkü gerekti.",
    ]


def test_abbreviations_and_numbers_not_split():
    t = "Prof. Dr. Ahmet Yılmaz açıklama yaptı. Proje 3.5 milyon lira, saat 15.30'da başladı. 1.250 kişi katıldı."
    assert split_sentences(t) == [
        "Prof. Dr. Ahmet Yılmaz açıklama yaptı.",
        "Proje 3.5 milyon lira, saat 15.30'da başladı.",
        "1.250 kişi katıldı.",
    ]


def test_initials_and_lowercase_continuation():
    t = "M. Kemal Atatürk anıldı. Etkinlik vb. programlar sürdü. Toplantı 3. kez ertelendi."
    assert split_sentences(t) == [
        "M. Kemal Atatürk anıldı.",
        "Etkinlik vb. programlar sürdü.",
        "Toplantı 3. kez ertelendi.",
    ]


def test_quotes_kept_with_sentence():
    assert split_sentences('Bakan "Çalışmalar sürüyor." dedi. Sonra ayrıldı.') == [
        'Bakan "Çalışmalar sürüyor." dedi.', "Sonra ayrıldı.",
    ]


def test_empty_and_no_terminal_punct():
    assert split_sentences("   ") == []
    assert split_sentences("Başlık noktasız") == ["Başlık noktasız"]


def test_split_long_never_breaks_words():
    s = "bir, " * 30 + "son kelime burada ve hiç virgül olmayan uzun bir kuyruk " * 3
    parts = split_long(s.strip(), lambda x: len(x.split()), 12)
    assert all(len(p.split()) <= 12 for p in parts)
    assert " ".join(parts).split() == s.split()


# ------------------------------------------------------------------
#  HTTP uçları (fake arka uç)
# ------------------------------------------------------------------

@pytest.fixture()
def client(monkeypatch):
    monkeypatch.setenv("ENGINE_BACKEND", "fake")
    monkeypatch.delenv("ENGINE_TOKEN", raising=False)
    import app.engine
    import app.main
    importlib.reload(app.engine)
    importlib.reload(app.main)
    from fastapi.testclient import TestClient
    with TestClient(app.main.app) as c:
        yield c


def test_health_ready(client):
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ready"


def test_translate_keeps_order_and_sentences(client):
    r = client.post("/translate", json={"texts": ["Yol açıldı. Vali konuştu.", "İkinci paragraf."], "source": "tr", "target": "en"})
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["translations"] == ["[en] Yol açıldı. [en] Vali konuştu.", "[en] İkinci paragraf."]
    assert j["segments"] == 3


def test_unsupported_language(client):
    r = client.post("/translate", json={"texts": ["x"], "target": "xx"})
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "unsupported_language"


def test_invalid_requests(client):
    assert client.post("/translate", json={"texts": [], "target": "en"}).status_code == 422
    assert client.post("/translate", json={"texts": ["a"], "target": "EN!"}).status_code == 400
    assert client.post("/translate", json={"texts": ["a" * 200_001], "target": "en"}).status_code == 413


def test_languages(client):
    r = client.get("/languages?codes=en,ru,xx")
    assert r.json()["languages"] == {"en": True, "ru": True, "xx": False}


def test_token_required_when_set(monkeypatch):
    monkeypatch.setenv("ENGINE_BACKEND", "fake")
    monkeypatch.setenv("ENGINE_TOKEN", "gizli")
    import app.engine
    import app.main
    importlib.reload(app.engine)
    importlib.reload(app.main)
    from fastapi.testclient import TestClient
    with TestClient(app.main.app) as c:
        assert c.get("/health").status_code == 200
        assert c.post("/translate", json={"texts": ["a"], "target": "en"}).status_code == 401
        ok = c.post("/translate", json={"texts": ["a"], "target": "en"}, headers={"authorization": "Bearer gizli"})
        assert ok.status_code == 200


# ------------------------------------------------------------------
#  CTranslate2 yolu: sahte Translator ve SentencePiece ile
# ------------------------------------------------------------------

class FakeSp:
    def encode(self, s, out_type=None):
        return ["▁" + w for w in s.split()]

    def decode(self, toks):
        return " ".join(t.lstrip("▁") for t in toks)

    def piece_to_id(self, p):
        return 7 if p in ("<2en>", "<2ru>", "<2ar>") else 0

    def unk_id(self):
        return 0


class Hyp:
    def __init__(self, toks):
        self.hypotheses = [toks]


class FakeTranslator:
    def __init__(self):
        self.calls = []

    def translate_batch(self, batch, **kw):
        self.calls.append((batch, kw))
        # Kaynağı büyük harfe çevirip dil etiketini ve </s>'yi geri ver
        return [Hyp(["<2en>"] + [t.upper() for t in b[1:-1]] + ["</s>"]) for b in batch]


def test_ct2_path_builds_madlad_input(monkeypatch):
    monkeypatch.setenv("ENGINE_BACKEND", "ctranslate2")
    import app.engine
    importlib.reload(app.engine)
    eng = app.engine.Engine()
    eng._sp = FakeSp()
    eng._translator = FakeTranslator()
    eng.status = "ready"

    r = eng.translate(["Yol açıldı. Vali konuştu.", ""], "tr", "en", beam_size=3)
    batch, kw = eng._translator.calls[0]
    assert batch[0] == ["<2en>", "▁Yol", "▁açıldı.", "</s>"]
    assert batch[1] == ["<2en>", "▁Vali", "▁konuştu.", "</s>"]
    assert kw["beam_size"] == 3 and kw["batch_type"] == "tokens"
    # Kontrol etiketleri çıktıda görünmez, cümleler birleşir, boş metin boş kalır
    assert r["translations"] == ["YOL AÇILDI. VALI KONUŞTU.", ""]
    assert r["tokens_out"] == 4


def test_ct2_rejects_unknown_language_token(monkeypatch):
    monkeypatch.setenv("ENGINE_BACKEND", "ctranslate2")
    import app.engine
    importlib.reload(app.engine)
    eng = app.engine.Engine()
    eng._sp = FakeSp()
    eng._translator = FakeTranslator()
    eng.status = "ready"
    with pytest.raises(app.engine.EngineError) as e:
        eng.translate(["a"], "tr", "de")
    assert e.value.code == "unsupported_language"


def test_not_ready_returns_503(monkeypatch):
    monkeypatch.setenv("ENGINE_BACKEND", "ctranslate2")
    import app.engine
    importlib.reload(app.engine)
    eng = app.engine.Engine()
    eng.status = "downloading"
    with pytest.raises(app.engine.EngineError) as e:
        eng.translate(["a"], "tr", "en")
    assert e.value.status == 503
