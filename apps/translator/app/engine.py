"""
Çeviri motoru: MADLAD-400 (CTranslate2 INT8) + SentencePiece.

- Model ilk açılışta kalıcı birime (/models) indirilir, sonraki
  açılışlarda yeniden indirilmez. İndirme başarısızsa servis çökmez:
  durum "error" olur ve 60 sn'de bir yeniden denenir.
- Tek seferde bir toplu çeviri çalışır (CPU'yu paylaşan diğer
  servisler yavaşlamasın). Gelen istekler sıraya girer.
- Hedef dil, girdinin başına <2xx> etiketiyle bildirilir (MADLAD kuralı).
"""

from __future__ import annotations

import glob
import logging
import os
import threading
import time
from dataclasses import dataclass, field

from .segment import split_long, split_sentences

log = logging.getLogger("translator")

CONTROL_TOKENS = {"</s>", "<s>", "<pad>", "<unk>"}


@dataclass
class Settings:
    backend: str = os.getenv("ENGINE_BACKEND", "ctranslate2")  # ctranslate2 | fake (test)
    model_repo: str = os.getenv("MODEL_REPO", "cstr/madlad400-3b-ct2-int8")
    tokenizer_repo: str = os.getenv("TOKENIZER_REPO", "google/madlad400-3b-mt")
    model_dir: str = os.getenv("MODEL_DIR", "/models/madlad400-3b-ct2-int8")
    model_name: str = os.getenv("MODEL_NAME", "madlad400-3b-int8")
    threads: int = int(os.getenv("CT2_THREADS", "4"))
    compute_type: str = os.getenv("CT2_COMPUTE_TYPE", "int8")
    beam_size: int = int(os.getenv("BEAM_SIZE", "2"))
    max_input_tokens: int = int(os.getenv("MAX_INPUT_TOKENS", "200"))
    max_output_tokens: int = int(os.getenv("MAX_OUTPUT_TOKENS", "400"))
    max_batch_tokens: int = int(os.getenv("MAX_BATCH_TOKENS", "2048"))
    repetition_penalty: float = float(os.getenv("REPETITION_PENALTY", "1.05"))
    queue_timeout_s: float = float(os.getenv("QUEUE_TIMEOUT_S", "900"))
    hf_token: str | None = os.getenv("HF_TOKEN") or None


@dataclass
class Stats:
    started_at: float = field(default_factory=time.time)
    requests: int = 0
    segments: int = 0
    tokens_in: int = 0
    tokens_out: int = 0
    busy_s: float = 0.0
    errors: int = 0
    waiting: int = 0
    last_error: str | None = None


class EngineError(Exception):
    def __init__(self, message: str, code: str, status: int):
        super().__init__(message)
        self.code = code
        self.status = status


class Engine:
    def __init__(self, s: Settings | None = None):
        self.s = s or Settings()
        self.status = "starting"     # starting | downloading | loading | ready | error
        self.detail: str | None = None
        self.stats = Stats()
        self._lock = threading.Lock()   # aynı anda tek toplu çeviri
        self._translator = None
        self._sp = None

    # ---------------------------------------------------------------
    #  Yükleme
    # ---------------------------------------------------------------
    def start_background(self) -> None:
        threading.Thread(target=self._load_forever, name="model-loader", daemon=True).start()

    def _load_forever(self) -> None:
        while True:
            try:
                self.load()
                return
            except Exception as e:  # noqa: BLE001 — servis hiçbir koşulda çökmesin
                self.status = "error"
                self.detail = str(e)[:500]
                log.exception("Model yüklenemedi; 60 sn sonra tekrar denenecek")
                time.sleep(60)

    def load(self) -> None:
        if self.s.backend == "fake":
            self.status = "ready"
            return
        import ctranslate2  # noqa: PLC0415 — test ortamında gerekmesin
        import sentencepiece as spm  # noqa: PLC0415

        d = self.s.model_dir
        if not os.path.exists(os.path.join(d, "model.bin")):
            self.status = "downloading"
            self._download(self.s.model_repo, d, None)
        if not self._find_spm(d):
            self.status = "downloading"
            self._download(self.s.tokenizer_repo, d, ["*.model"])
        spm_path = self._find_spm(d)
        if not spm_path:
            raise RuntimeError(f"SentencePiece dosyası bulunamadı ({d})")

        self.status = "loading"
        t0 = time.time()
        self._sp = spm.SentencePieceProcessor(model_file=spm_path)
        self._translator = ctranslate2.Translator(
            d, device="cpu", compute_type=self.s.compute_type,
            inter_threads=1, intra_threads=self.s.threads,
        )
        self.status = "ready"
        self.detail = None
        log.info("Model hazır: %s (%.1f sn, %d iş parçacığı)", d, time.time() - t0, self.s.threads)

    def _download(self, repo: str, dest: str, patterns: list[str] | None) -> None:
        from huggingface_hub import snapshot_download  # noqa: PLC0415
        log.info("İndiriliyor: %s → %s", repo, dest)
        os.makedirs(dest, exist_ok=True)
        snapshot_download(repo_id=repo, local_dir=dest, allow_patterns=patterns, token=self.s.hf_token)

    @staticmethod
    def _find_spm(d: str) -> str | None:
        for name in ("sentencepiece.model", "spiece.model", "tokenizer.model"):
            p = os.path.join(d, name)
            if os.path.exists(p):
                return p
        found = sorted(glob.glob(os.path.join(d, "*.model")))
        return found[0] if found else None

    # ---------------------------------------------------------------
    #  Çeviri
    # ---------------------------------------------------------------
    def lang_token(self, lang: str) -> str:
        return f"<2{lang}>"

    def supports(self, lang: str) -> bool:
        if self.s.backend == "fake":
            return lang != "xx"
        if self._sp is None:
            return False
        tok = self.lang_token(lang)
        return self._sp.piece_to_id(tok) != self._sp.unk_id()

    def _count(self, text: str) -> int:
        if self.s.backend == "fake":
            return len(text.split())
        return len(self._sp.encode(text))  # type: ignore[union-attr]

    def translate(self, texts: list[str], source: str, target: str, beam_size: int | None = None) -> dict:
        if self.status != "ready":
            raise EngineError(f"Model hazır değil (durum: {self.status})", "model_loading", 503)
        if not self.supports(target):
            raise EngineError(f"Desteklenmeyen hedef dil: {target}", "unsupported_language", 400)

        # 1) Her metni cümlelere, uzun cümleleri parçalara böl
        plan: list[list[int]] = []
        segments: list[str] = []
        for t in texts:
            idx: list[int] = []
            for sent in split_sentences(t):
                for part in split_long(sent, self._count, self.s.max_input_tokens):
                    idx.append(len(segments))
                    segments.append(part)
            plan.append(idx)

        t0 = time.time()
        self.stats.waiting += 1
        acquired = self._lock.acquire(timeout=self.s.queue_timeout_s)
        self.stats.waiting -= 1
        if not acquired:
            raise EngineError("Çeviri motoru meşgul, kuyruk süresi doldu", "engine_busy", 503)
        try:
            out_segments, tin, tout = self._run(segments, target, beam_size or self.s.beam_size)
            self.stats.busy_s += time.time() - t0
        except EngineError:
            raise
        except Exception as e:  # noqa: BLE001
            self.stats.errors += 1
            self.stats.last_error = str(e)[:300]
            log.exception("Çeviri başarısız")
            raise EngineError(f"Çeviri başarısız: {e}", "engine_error", 500) from e
        finally:
            self._lock.release()

        joiner = "" if target in ("zh", "ja", "th") else " "
        translations = [joiner.join(out_segments[i].strip() for i in idx).strip() for idx in plan]
        self.stats.requests += 1
        self.stats.segments += len(segments)
        self.stats.tokens_in += tin
        self.stats.tokens_out += tout
        return {
            "translations": translations,
            "model": self.s.model_name,
            "source": source,
            "target": target,
            "segments": len(segments),
            "tokens_in": tin,
            "tokens_out": tout,
            "ms": int((time.time() - t0) * 1000),
        }

    def _run(self, segments: list[str], target: str, beam: int) -> tuple[list[str], int, int]:
        if not segments:
            return [], 0, 0
        if self.s.backend == "fake":
            out = [f"[{target}] {s}" for s in segments]
            return out, sum(len(s.split()) for s in segments), sum(len(s.split()) for s in out)

        sp = self._sp
        lang = self.lang_token(target)
        # MADLAD girdisi: <2xx> + cümle parçaları + </s>
        batch = [[lang] + sp.encode(s, out_type=str) + ["</s>"] for s in segments]  # type: ignore[union-attr]
        tin = sum(len(b) for b in batch)
        results = self._translator.translate_batch(  # type: ignore[union-attr]
            batch,
            beam_size=beam,
            max_batch_size=self.s.max_batch_tokens,
            batch_type="tokens",
            max_input_length=self.s.max_input_tokens + 8,
            max_decoding_length=self.s.max_output_tokens,
            repetition_penalty=self.s.repetition_penalty,
        )
        out: list[str] = []
        tout = 0
        for r in results:
            toks = [t for t in r.hypotheses[0] if t not in CONTROL_TOKENS and not (t.startswith("<2") and t.endswith(">"))]
            tout += len(toks)
            out.append(sp.decode(toks))  # type: ignore[union-attr]
        return out, tin, tout

    def health(self) -> dict:
        st = self.stats
        uptime = max(1.0, time.time() - st.started_at)
        return {
            "ok": self.status == "ready",
            "status": self.status,
            "detail": self.detail,
            "model": self.s.model_name,
            "backend": self.s.backend,
            "threads": self.s.threads,
            "compute_type": self.s.compute_type,
            "waiting": st.waiting,
            "requests": st.requests,
            "segments": st.segments,
            "tokens_in": st.tokens_in,
            "tokens_out": st.tokens_out,
            "tokens_out_per_s": round(st.tokens_out / st.busy_s, 1) if st.busy_s > 0 else None,
            "busy_ratio": round(st.busy_s / uptime, 3),
            "errors": st.errors,
            "last_error": st.last_error,
        }
