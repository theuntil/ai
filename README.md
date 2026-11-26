# AI Panel

Kendi sunucunda çalışan, projelerden bağımsız yapay zekâ geçidi, iş kuyruğu ve yönetim paneli.

- **İşlem hatları** — proje bir haberi bırakır; hat adımları sırayla çalıştırır:
  değerlendirme (önem, çocuğa uygunluk, Instagram başlığı) → koşullu özet → çeviri.
  Adımlar panelden açılıp kapanır, eşik (ör. önem ≥ 8) panelden değişir.
- **Çeviri motoru** — MADLAD-400 3B, bu sunucuda, CPU'da; AI kullanmaz. Hata veya kalite sorunu
  (kaybolan sayı, boş çıktı) olursa o dil yedek AI ile çevrilir.
- **OpenAI uyumlu geçit** — mevcut uygulamalar yalnızca adres ve anahtar değiştirerek bağlanır.
- **Projeler ve API anahtarları** — proje başına bütçe, dakikalık sınır, izinli modeller, aç/kapa.
- **Takma ad + yedek zinciri** — `haber-degerlendirme` → 1. GPT-5.6 Luna → 2. DeepSeek.
- **Sonuç teslimi** — imzalı webhook (~2 gün tekrar, sonra panelden yeniden gönderme) ya da imleçli sorgulama.
- **İzleme** — motor durumu, takılan görev ve gönderilemeyen sonuç için genel bakışta uyarı.
- **İstatistik, kayıtlar, işler** — başarı, maliyet, süre; her isteğin denemeleri; her haberin adımları.
- **Kullanıcılar ve roller** — sahip, yönetici, izleyici; denetim kaydı.

Kurulum, Kuzeybatı entegrasyonu ve işletim: **[KURULUM.md](./KURULUM.md)**

## Yapı

```
packages/core       ortak: veritabanı şeması, şifreleme, hat tanımları ve doğrulama
apps/gateway        geçit + iş işçisi + webhook gönderici (Node.js, tek dosya çıktı)
apps/panel          yönetim paneli (Next.js 15, React 19, Tailwind 4)
apps/translator     çeviri motoru (Python, FastAPI, CTranslate2, SentencePiece)
docker-compose.yml  Dokploy için tüm servisler
```

## Geliştirme

```bash
npm install
cp .env.example .env            # değerleri doldur, DATABASE_URL ve REDIS_URL ekle
npm run dev -w @aip/gateway     # :8080
npm run dev -w @aip/panel       # :3000
# çeviri motoru (sahte arka uçla, model indirmeden):
cd apps/translator && pip install -r requirements.txt pytest httpx && ENGINE_BACKEND=fake uvicorn app.main:app --port 8000
```

## Test

```bash
TEST_DATABASE_URL=postgres://... TEST_REDIS_URL=redis://... npm test -w @aip/gateway   # 31 geçit + 22 iş kuyruğu testi
cd apps/translator && python -m pytest -q                                                # 15 motor testi
```

Geçit: yedek zinciri, akış, Anthropic çevirisi, kuyruk, bütçe, hız sınırı, anahtar iptali, anlık ayar,
kayıt yazımı, bakım temizliği, temiz kapanış.
İş kuyruğu: koşullu özet, adım kapatma, yinelenen iş, çeviri kalite kontrolü ve yedeğe geçiş, motor çökmesinde
önce bekleme / hemen yedeğe geçme, webhook imzası ve tekrar denemesi, imleçli akış (tekrarsız), proje yalıtımı, iptal,
işçi çökmesinden kurtarma, eski işçinin sonucunun yenisini ezmemesi, iç ağa webhook engeli, desteklenmeyen parametre,
bütçe bekletmesinin deneme hakkı harcamaması.
