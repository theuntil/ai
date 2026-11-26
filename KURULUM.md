# AI Panel — Kurulum ve İşletim Rehberi

Kendi sunucunda çalışan, projeden bağımsız bir yapay zekâ geçidi ve yönetim paneli.
Kuzeybatı Haber ilk müşterisidir; ileride her projen aynı şekilde bağlanır.

```
Kuzeybatı (ve sonraki projeler)
   │  POST /v1/jobs  { pipeline: "haber", external_id, input: {title, summary, body} }
   ▼
┌─────────────┐    ┌──────────────┐
│  gateway    │◄──►│  postgres    │  projeler, anahtarlar, işler, kayıtlar, istatistik
│  :8080      │◄──►│  redis       │  hız sınırı, canlı kuyruk (geçici)
└─────┬───────┘    └──────────────┘
      │  İŞLEM HATTI "haber"
      │   1. Değerlendirme  → OpenAI (önem puanı, çocuğa uygun mu, Instagram başlığı)   HER HABER
      │   2. Özet           → OpenAI, yalnızca önem ≥ 8 ise (eşik ve aç/kapa panelde) ÖNEMLİ HABER
      │   3. Çeviri         → translator (MADLAD-400, bu sunucuda, AI değil)          HER HABER
      │                       motor hata verirse / sayı kaybolursa → yedek AI
      ├──► OpenAI / DeepSeek / Gemini … (yedek zinciriyle)
      └──► translator :8000 (yalnızca iç ağ)
   ▲
   │  sonuç: webhook (imzalı POST) ya da GET /v1/jobs?since=…
┌─────────────┐
│  panel      │  yönetim arayüzü (:3000)
└─────────────┘
```

---

## 1. Dokploy'a kurulum (yaklaşık 15 dakika)

### 1.1 Kodu bir Git deposuna koy
Bu klasörü GitHub'da **gizli (private)** bir depoya yükle. Dokploy derlemeyi oradan yapar.

### 1.2 Gizli değerleri üret
Sunucuda (veya kendi bilgisayarında) çalıştır:

```bash
openssl rand -hex 32   # → MASTER_KEY
openssl rand -hex 24   # → INTERNAL_TOKEN
openssl rand -hex 24   # → POSTGRES_PASSWORD
```

> ⚠ **MASTER_KEY'i bir parola yöneticisine kaydet ve asla değiştirme.**
> Sağlayıcı API anahtarları (OpenAI vb.) bununla şifrelenir. Kaybedersen panelde
> anahtarları yeniden girmen gerekir; başka bir şey kaybolmaz.

### 1.3 Dokploy'da uygulamayı oluştur
1. **Project → Create Service → Compose**
2. Kaynak: GitHub deposu, dal: `main`, Compose yolu: `./docker-compose.yml`
3. **Environment** sekmesine `.env.example` içeriğini yapıştır ve doldur:
   - `POSTGRES_PASSWORD`, `MASTER_KEY`, `INTERNAL_TOKEN` (az önce ürettiklerin)
   - `ADMIN_EMAIL`, `ADMIN_PASSWORD` (en az 10 karakter, ilk girişte değiştirilecek)
   - `GATEWAY_PUBLIC_URL=https://ai.alanadin.com`
4. **Domains** sekmesi → iki alan adı ekle (HTTPS: Let's Encrypt):

   | Servis    | Port | Alan adı örneği          |
   |-----------|------|--------------------------|
   | `gateway` | 8080 | `ai.kuzeybatihaber.com`  |
   | `panel`   | 3000 | `panel.kuzeybatihaber.com` |

   DNS'te bu iki ad için sunucunun IP'sine **A kaydı** ekle.
5. **Deploy**. İlk derleme birkaç dakika sürer.

### 1.4 İlk giriş
`https://panel.alanadin.com` → `ADMIN_EMAIL` / `ADMIN_PASSWORD` ile gir →
kendi parolanı belirle. Ardından Dokploy'daki `ADMIN_PASSWORD` satırını silebilirsin
(kullanıcı varken zaten kullanılmaz).

> Alan adı/HTTPS kurmadan IP ile denemek istersen `COOKIE_SECURE=false` yap;
> HTTPS'e geçince tekrar `true` yap. Aksi halde giriş çerezi tarayıcıda tutulmaz.

---

## 2. İlk ayarlar (panelde 6 adım)

Genel bakış sayfasındaki kurulum kartı seni sırayla götürür.

### 2.1 Sağlayıcılar
**Modeller → Sağlayıcılar → Sağlayıcı ekle**
- **OpenAI** hazır ayarı → API anahtarını yapıştır → *Bağlantıyı dene*.
- (Önerilen yedek) **DeepSeek** hazır ayarı → anahtar → *Bağlantıyı dene*.
- **Çeviri motoru (yerel)** hazır ayarı → adres `http://translator:8000`, anahtar boş
  (`.env`'de `TRANSLATOR_TOKEN` verdiysen onu yaz). Model kaydı kendiliğinden açılır.
  *Bağlantıyı dene* ilk açılışta “model indiriliyor” der; 3 GB'lık indirme bitince “hazır” olur.

### 2.2 Modeller
**Modeller → Modeller → Model ekle** (fiyatlar $/1M token; güncel fiyatı sağlayıcının sayfasından kontrol et)
- `gpt-5.6-luna` — OpenAI, giriş 0.20, çıkış 1.20.
  İstek düzeltmeleri → **“Düşünme kapalı (OpenAI)”** hazır ayarı (`reasoning_effort: none`) — bu iş için
  düşünme gerekmez, maliyet ve süre düşer. Kaydettikten sonra **Dene** ile doğrula; model `none` değerini
  kabul etmezse `low` yaz.
- DeepSeek'in güncel “flash” modeli — yedek. Adını *Bağlantıyı dene*'nin listesinden al. Düşünme modu
  varsayılan açıksa DeepSeek belgesindeki parametreyle (istek düzeltmesi → `set`) kapat ve **Dene** ile doğrula.

### 2.3 Takma adlar
**Modeller → Takma adlar → Takma ad oluştur**
- `haber-degerlendirme` → zincir: `gpt-5.6-luna` → `deepseek` (OpenAI çökerse DeepSeek devralır)
- `haber-ozet` → aynı zincir
- `ceviri-yedek` → `deepseek` ya da `gpt-5.6-luna` (yalnızca motor başarısız olursa kullanılır)

### 2.4 Proje ve anahtar
**Projeler → Yeni proje** → “Kuzeybatı Haber”, günlük bütçe örn. `$3` → **Yeni anahtar** → kopyala.

### 2.5 İşlem hattı
**İşlem hatları → Yeni hat** → proje: Kuzeybatı Haber, kısa ad: `haber`, şablon **Haber işleme**:
- Değerlendirme modeli: `haber-degerlendirme`
- Özet modeli: `haber-ozet`
- Çeviri motoru: `MADLAD-400 3B`
- Çeviri için yedek AI: `ceviri-yedek`

Hat sayfasında her adımın yanında **aç/kapa** anahtarı vardır:

| Ne istiyorsun | Panelde |
|---|---|
| Özet hiç çıkmasın | “Özet” adımını kapat |
| Özet önem 7 ve üzerinde çıksın | Özet kartındaki eşik kutusuna `7` yaz → Kaydet |
| Çeviri geçici olarak dursun | “Çeviri” adımını kapat (ya da Ayarlar → Çeviri eşzamanlı = 0: işler bekler, sonra devam eder) |
| Almanca da çevrilsin | Çeviri adımı → kalem → `de` seç → Kaydet |
| Değerlendirme talimatını değiştir | Değerlendirme → kalem → Talimat |
| Çeviri motoru kısa süre kapalıyken AI'ya hiç geçilmesin / hemen geçilsin | Çeviri adımı → “Motor kısa süre kapalıysa önce bekle” |
| Aynı anda kaç haber işlensin | Ayarlar › AI eşzamanlı (varsayılan 4), Çeviri eşzamanlı (varsayılan 1) |
| Tüm işleri geçici durdur (sıradakiler kaybolmaz) | Ayarlar › AI ve Çeviri eşzamanlı = 0 ya da hattı kapat |
| Hatalı görev kaç kez denensin | Ayarlar › Deneme sayısı (1–10, varsayılan 5) |
| İş geçmişi kaç gün saklansın | Ayarlar › İş saklama (varsayılan 30 gün) |
| Bir projenin günlük AI harcamasını sınırla | Projeler › proje › Günlük bütçe (dolunca AI görevleri bekler, başarısız sayılmaz) |
| Sonuçlar nereye gitsin | Hat › Ayarlar › Webhook adresi + İmza anahtarı |

Değişiklikler yeniden başlatma gerektirmez; **bir sonraki haberden itibaren** geçerlidir.
Yalnızca çeviri motorunun çekirdek sayısı (`TRANSLATOR_THREADS`, `TRANSLATOR_CPUS`) sunucu ayarıdır;
değiştirince Dokploy'da yalnızca **translator** servisini yeniden başlat.

---

## 3. Kuzeybatı'yı bağlama

### 3.1 İş bırakma
Haber yayınlandığında (veya güncellendiğinde) tek istek:

```http
POST https://ai.kuzeybatihaber.com/v1/jobs
Authorization: Bearer sk-aip-…
Content-Type: application/json

{
  "pipeline": "haber",
  "external_id": "12345",              // haberin kendi kimliği
  "priority": 0,                        // isteğe bağlı: son dakika için 50
  "input": {
    "title":   "Haberin başlığı",
    "summary": "Spot",
    "body":    "Haberin düz metni (body_text)"
  }
}
→ 202 { "id": "…", "status": "queued", "existing": false }
```

- Aynı `external_id` ikinci kez gelirse yeni iş açılmaz, mevcut iş döner (çift ücret yok).
  Haber düzenlendiyse ve yeniden işlenmesi gerekiyorsa `"force": true` ekle.
- İstek hemen döner; işleme arka planda yapılır. AI ve çeviri ayrı şeritlerde çalışır,
  biri yavaşlarsa diğeri beklemez.

### 3.2 Sonucu alma — iki yol

**A) Webhook (önerilen).** Hat → Ayarlar → *Webhook adresi* (ör. `https://kuzeybatihaber.com/api/ai-sonuc`)
ve *İmza anahtarı oluştur*. İş bitince şu gövde POST edilir:

```json
{
  "event": "job.finished",
  "job": {
    "id": "…", "external_id": "12345", "pipeline": "haber", "status": "done",
    "result": {
      "degerlendirme": { "onem_puani": 8, "cocuk_guvenli": true, "instagram": "…" },
      "ozet":          { "ozet": "…" },
      "ceviri": {
        "en": { "title": "…", "summary": "…", "body": "…" },
        "ru": { … }, "ar": { … }
      }
    },
    "steps": { "ozet": { "status": "skipped", "error": "Koşul sağlanmadı" }, … }
  }
}
```

İmza doğrulama (Node.js):
```js
import { createHmac, timingSafeEqual } from "node:crypto";
function verify(rawBody, header, secret) {           // header = req.headers["x-aip-signature"]
  const { t, v1 } = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;   // 5 dk'dan eski: reddet
  const want = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  return timingSafeEqual(Buffer.from(want), Buffer.from(v1));
}
```
Alıcı 2xx dönmezse 1 dk, 5 dk, 30 dk, 2 sa, 6 sa, 12 sa, 24 sa sonra tekrar denenir (toplam ~2 gün).
Yine ulaşılamazsa iş **İşler › Webhook gönderilemedi** filtresinde görünür, genel bakışta uyarı çıkar;
oradan tek tek ya da toplu **yeniden gönderilir**. Aynı iş iki kez gelebilir; `external_id` ile **üzerine yaz** (ekleme yapma).

İstekte iş bazında `callback_url` verilebilir, ancak güvenlik için yalnızca hattın panelde tanımlı webhook
adresiyle **aynı alan adında** olabilir (bir API anahtarı, geçidin iç ağdaki servislere istek attıramasın).

**B) Sorgulama.** Webhook kurmak istemezsen dakikada bir:
```
GET /v1/jobs?since=<son imleç>&limit=100
→ { "data": [ …biten işler, eskiden yeniye… ], "next": "<yeni imleç>", "has_more": false }
```
`next` değerini sakla, bir sonraki sorguda `since` olarak gönder. İlk sorguda `since` boş.

### 3.3 Alan eşlemesi (Kuzeybatı veritabanı)

| Sonuç | Kuzeybatı |
|---|---|
| `result.degerlendirme.onem_puani` | `onem_puani` (0–10) |
| `result.degerlendirme.cocuk_guvenli` | `cocuk_guvenli` |
| `result.degerlendirme.instagram` | `instagram` |
| `result.ozet.ozet` (yalnızca önemli haberlerde) | `ozet` |
| `result.ceviri.<dil>.title / summary / body` | çeviri `baslik / ozet / icerik` |

`status` değerleri: `done` (hepsi tamam), `partial` (bir kısmı başarısız — ör. bir dilin çevirisi; diğerleri kullanılabilir),
`failed`, `canceled`. Atlanan adımlar (`skipped`) hata değildir.

### 3.4 Mevcut OpenAI çağrıları
Kuzeybatı'nın şu anki `OPENAI_BASE_URL` / `OPENAI_API_KEY` ile yaptığı doğrudan çağrılar da geçitten geçebilir:
```env
OPENAI_BASE_URL=https://ai.kuzeybatihaber.com/v1
OPENAI_API_KEY=sk-aip-…
```
Bu durumda panelde **model adlarıyla aynı takma adlar** (`gpt-5.6-luna`, `gpt-5.6-terra`) oluştur.
Geçişi aşamalı yapabilirsin: önce bu iki satırı değiştir, sonra iş API'sine geç.

---

## 4. Çeviri motoru

- **Model:** MADLAD-400 3B (Google, Apache-2.0), CTranslate2 INT8'e dönüştürülmüş hali
  (`cstr/madlad400-3b-ct2-int8`). 400+ dil; Türkçe → İngilizce/Rusça/Arapça dahil.
- **Kaynak:** en fazla 4 çekirdek, 8 GB bellek (`TRANSLATOR_CPUS`, `TRANSLATOR_THREADS`).
  KVM 8'in diğer 4 çekirdeği site, bot ve veritabanına kalır.
- **Nasıl çevirir:** metin paragraflara ve cümlelere bölünür, cümleler toplu çevrilir,
  paragraf yapısı korunur. Her dil ayrı görevdir.
- **Kalite kontrolü:** çeviride kaynaktaki bir sayı kaybolursa, çıktı boşsa, anormal kısa/uzunsa
  ya da çevrilmeden döndüyse o dil **yedek AI** ile yeniden çevrilir ve kayıtta “(yedek)” görünür.
  Genel bakış'taki **Yedeğe geçiş** oranı bunun ne sıklıkla olduğunu gösterir.

### Hız ölçümü (canlıya almadan önce yap)
Bu sunucudaki gerçek hızı bilmeden günlük kapasite **taahhüt edilmemeli**. Motor hazır olduktan sonra
20 gerçek haberi JSON satırları halinde (`{"title","summary","body"}`) `haberler.jsonl` olarak
motor birimine koy ve sunucu terminalinde çalıştır:

```bash
T=$(docker ps --format '{{.Names}}' | grep translator)
docker cp haberler.jsonl $T:/models/haberler.jsonl
docker exec -it $T python -m app.benchmark /models/haberler.jsonl --langs en,ru,ar --limit 20
```
Çıktıdaki “haber başına süre (3 dil)” × günlük haber sayısı, motorun günde ne kadar zaman
meşgul olacağını verir. Örneğin haber başına 30 sn ise 1.000 haber ≈ 8,3 saat işlemci süresi
demektir. Yetmezse: `TRANSLATOR_BEAM=1` (daha hızlı) ya da çevrilecek dil/alan sayısını azalt
(ör. yalnızca başlık + spot + önemli haberlerde tam metin).

---

## 5. İşletim

### Yedekler
`backup` servisi her gece veritabanının yedeğini alır: son 7 gün, 4 hafta, 6 ay tutulur
(`backups` biriminde). **Sunucu dışına da kopyala** (ör. haftalık Cloudflare R2 / Backblaze);
sunucunun kendisi giderse yedek de gider.

Geri yükleme (önce Dokploy'da `gateway` ve `panel` servislerini durdur, sonra sunucu terminalinde):
```bash
B=$(docker ps --format '{{.Names}}' | grep backup)
# 1) Veritabanını boşalt
docker exec -it $B sh -c 'PGPASSWORD=$POSTGRES_PASSWORD psql -h postgres -U aipanel -d aipanel -c "drop schema public cascade; create schema public;"'
# 2) En son yedeği yükle (başka bir gün için: /backups/daily/ klasörüne bak)
docker exec -it $B sh -c 'zcat /backups/last/aipanel-latest.sql.gz | PGPASSWORD=$POSTGRES_PASSWORD psql -h postgres -U aipanel -d aipanel'
```
Sonra servisleri yeniden başlat.
Geri yüklemeyi ayda bir boş bir veritabanında **denemen** önerilir.

### Güncelleme
Kodu depoya gönder → Dokploy **Deploy**. Veritabanı değişiklikleri geçit açılırken
otomatik ve tek sefer uygulanır. Geçit kapanırken süren istekleri (en fazla 30 sn) bitirir,
bekleyen kayıtları yazar, sonra kapanır.

### İzleme
- `https://ai.alanadin.com/ready` → `{"ok":true,"db":true,"redis":true,...}`
  Uptime Kuma gibi bir araçla 1 dakikada bir kontrol et; `ok:false` olursa haber versin.
- Panel → **Kuyruk**: anlık yük, bekleyenler; AI ve çeviri şeritlerinin doluluğu.
- Panel → **İşler**: her haberin adımları, çevirileri, hataları; başarısızları tek tıkla yeniden dene,
  gönderilemeyen webhook'ları yeniden gönder.
- Panel → **Genel bakış** üstünde sorun varsa uyarı çıkar: çeviri motoru hazır değil/ulaşılamıyor,
  10 dakikadan uzun sırada bekleyen görev var, gönderilemeyen sonuç var, geçit kapalı.
- Çeviri motorunun durumu (hazır / model indiriliyor / ulaşılamıyor), hızı ve doluluğu: **Kuyruk** sayfası,
  **Modeller › Sağlayıcılar** ve hat sayfasındaki çeviri adımı.
- Panel → **Kayıtlar**: her isteğin denemeleri, süresi, hatası, içeriği.

### Disk neden şişmez?
- İstek içerikleri **14 gün**, istek kayıtları **180 gün** sonra otomatik silinir (Ayarlar'dan değişir).
  Silme küçük partilerle, canlı trafiği yavaşlatmadan yapılır.
- İşler (haber sonuçları) **30 gün** sonra silinir (Ayarlar → İş saklama). Sonuç zaten projenin kendi veritabanındadır.
- Günlük istatistik özetleri hiç silinmez; yılda birkaç MB eder.
- Çeviri modeli (~3 GB) bir kez indirilir, `translator-models` biriminde kalır.
- Docker logları servis başına en fazla 100 MB (5 × 20 MB).
- Redis diske hiçbir şey yazmaz, 96 MB ile sınırlıdır.

### Dayanıklılık (test edildi)
| Durum | Ne olur |
|---|---|
| Redis kapanır | İstekler çalışmaya devam eder; dakikalık sınır geçici olarak uygulanmaz, canlı kuyruk ekranı boş görünür. |
| Postgres kapanır | Daha önce kullanılmış anahtarlarla istekler çalışmaya devam eder; kayıtlar bellekte bekler, veritabanı dönünce **kaybolmadan** yazılır. |
| Bir model hata verir | Zincirdeki sonrakine geçilir; denemeler kayıtta görünür. |
| İstemcinin isteği bozuk (400) | Yedeğe geçilmez — diğer modeller de aynı hatayı verir, boşuna para harcanmaz. |
| Bir model meşgul | İstek kuyrukta bekler; süre dolarsa sonraki modele geçilir. |
| Çeviri motoru kapanır / yeniden başlar | Varsayılan: çeviriler birkaç dakika bekler, motor dönünce devam eder (AI maliyeti yok); son denemede hâlâ kapalıysa yedek AI ile çevrilir. Çeviri adımında “Motor kısa süre kapalıysa önce bekle” kapatılırsa hemen yedeğe geçilir. |
| OpenAI kapanır | Değerlendirme zincirdeki DeepSeek'e geçer. |
| Bütçe dolar | AI görevleri **başarısız sayılmaz**, 15 dk aralıklarla bekletilir; bütçe açılınca devam eder. |
| Geçit işlem sırasında yeniden başlar | Süren görevler sıraya geri konur; çöken bir örneğin görevi kilit süresi dolunca başkası tarafından alınır. Hiçbir haber kaybolmaz. |
| Projenin webhook adresi kapalı | Sonuç ~2 gün boyunca tekrar gönderilir; sonra panelden tek tıkla yeniden gönderilir. Proje bu arada `GET /v1/jobs?since=` ile de alabilir. |
| Bir görev sürekli hata veriyor | Ayarlar › Deneme sayısı kadar (varsayılan 5) denenir, sonra iş “Kısmen/Başarısız” olur. İşler › **Başarısızları tekrar dene** ile toplu yeniden kuyruğa alınır; koşullu adımlar (özet) koşula yeniden bakılarak çalışır. |
| Panel kapanır | Geçit etkilenmez; projeler çalışmaya devam eder. |
| Geçit yeniden başlar | Süren istekler bitirilir, sonra kapanır. Veritabanı yoksa çıkmaz, bağlanana kadar bekler. |

---

## 6. Güvenlik

- Hiçbir servis sunucunun portlarını açmaz; dışarıya yalnızca Dokploy'un HTTPS'i (Traefik) bakar.
- Proje API anahtarları veritabanında **yalnızca özet (SHA-256)** olarak tutulur; panel anahtarı bir kez gösterir.
- Sağlayıcı anahtarları **AES-256-GCM** ile şifreli saklanır.
- Parolalar scrypt ile saklanır; 15 dakikada 8 hatalı denemeden sonra giriş geçici olarak kilitlenir.
- Roller: **Sahip** (her şey), **Yönetici** (kullanıcı yönetimi hariç sahiplere dokunamaz), **İzleyici** (yalnızca görür).
- Her değişiklik **Ayarlar → Denetim kaydı**'nda: kim, ne zaman, neyi değiştirdi.
- İstersen paneli yalnızca kendi IP'ne açabilirsin (Dokploy → Domains → Middlewares / Cloudflare Access).

---

## 7. Sorun giderme

| Belirti | Çözüm |
|---|---|
| Giriş yapıyorum ama tekrar giriş sayfasına dönüyor | HTTPS yokken `COOKIE_SECURE=true`. Alan adı + HTTPS kur ya da geçici olarak `false` yap. |
| Geçit açılmıyor, logda `MASTER_KEY 32 bayt olmalı` | `openssl rand -hex 32` çıktısını (64 karakter) yapıştır. |
| Panelde “Sağlayıcı anahtarı çözülemedi” | MASTER_KEY değişmiş. Eskisini geri koy ya da anahtarları panelde yeniden gir. |
| Projeden `401 invalid_api_key` | Anahtar yanlış/silinmiş. Panelde yeni anahtar üret. |
| `429 budget_exceeded` | Projenin günlük/aylık bütçesi doldu. Projeler sayfasından artır. |
| `503 all_models_busy` | Tüm modeller meşgul. Zincire bir bulut modeli ekle ya da kuyruk süresini uzat. |
| `502 upstream_unavailable` | Zincirdeki hiçbir model yanıt veremedi. Kayıtlar → isteğe tıkla → Denemeler. |
| Kurulumda `all predefined address pools have been fully subnetted` | Sunucudaki Docker ağ havuzu dolu. Proje kendi aralığını kullanır (`AIP_SUBNET`, varsayılan `10.251.0.0/24`); bu hatayı görüyorsan eski bir `docker-compose.yml` ile kurulmuştur. `Pool overlaps` hatası alırsan `.env`'deki `AIP_SUBNET`'i boş bir aralığa (ör. `10.252.0.0/24`) çevir. Docker ayarını değiştirme / `docker network prune` çalıştırma: diğer uygulamaları etkiler. |
| Kuyruk sayfası “Redis'e ulaşılamıyor” | `redis` servisinin çalıştığını kontrol et; geçit etkilenmez. |
| Çeviri motoru “model indiriliyor”dan çıkmıyor | `translator` loglarına bak. Hugging Face indirmesi engellenmişse `HF_TOKEN` gir; disk alanını kontrol et (~4 GB gerekir). |
| Çevirilerin çoğu “(yedek)” | Motor çok hata veriyor ya da kalite kontrolünden geçemiyor. İşler → bir işe tıkla → çeviri satırındaki hata mesajına bak. |
| İşler “Sırada”da kalıyor | Ayarlar → AI / Çeviri eşzamanlı 0 olabilir; hat ya da proje kapalı olabilir; bütçe dolmuş olabilir (Kayıtlar'da `budget_exceeded`). |
| `404 pipeline_not_found` | İstekteki `pipeline` kısa adı yanlış ya da hat başka projeye ait. |
| `503 pipeline_disabled` | Hat panelden kapalı. |

---

## 8. Şu an olmayanlar (sonraki aşamalar)

Dürüst liste:
- **Gerçek MADLAD modeli bu geliştirme ortamında çalıştırılamadı** (Hugging Face erişimi yoktu). Motorun kodu,
  sözleşmesi ve hata yolları sahte motorla test edildi; çeviri kalitesini ve hızını sunucuda
  yukarıdaki ölçüm komutuyla doğrula.
- **İki adımlı doğrulama (2FA)** panel girişleri için.
- Desteklenen uçlar: `/v1/chat/completions` (akış dahil), `/v1/models`, `/v1/jobs`, `/v1/translate`.
  Embedding, görsel üretimi ve Anthropic için araç çağrısı (tools) yok.
- Bütçe yaklaşık uygulanır: sınır birkaç saniyelik gecikmeyle devreye girer.
- `GET /v1/jobs?since=` akışı son 3 saniyede biten işleri bir sonraki sorguya bırakır (eşzamanlı bitenler atlanmasın diye).
