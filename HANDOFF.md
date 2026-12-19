# HANDOFF

## Ne Yapıldı (Görev 1)

- Next.js (App Router) + TypeScript (`strict`, `any` yasak) + Tailwind CSS v4 + ESLint + Vitest iskeleti kuruldu.
- Çekirdek modüller (`protocol.ts`, `chunker.ts`, `hasher.ts`, `room-code.ts`, `transfer.ts`) ve `/dev/loopback` yerel test sayfası geliştirildi.

## Ne Yapıldı (Görev 2)

- **Sinyalizasyon sunucusu (`signaling/`):**
  - `signaling/rooms.ts`: WebSocket'ten bağımsız oda yöneticisi (10 dk TTL, en fazla 2 kişi, 64 KiB mesaj sınırı, geçersiz/bilinmeyen/dolu/süresi dolmuş oda hata kodları, `offer`/`answer`/`ice` içeriği yorumlanmadan aynen iletilir).
  - `signaling/server.ts`: `ws` tabanlı ayrı çalışan sinyalizasyon sunucusu (`npm run signaling`, `tsx`, varsayılan `0.0.0.0:8787`).
  - `signaling/rooms.test.ts`: Oda kuralları için Vitest birim testleri.
- **İstemci eşleşme ve WebRTC katmanı:**
  - `src/lib/signaling-client.ts`: `NEXT_PUBLIC_SIGNALING_URL` yoksa `ws(s)://${window.location.hostname}:8787` kullanan WebSocket istemcisi ve Türkçe hata çevirileri.
  - `src/lib/peer.ts` + `src/lib/peer.test.ts`: Sadece ücretsiz STUN (`stun:stun.l.google.com:19302`), erken ICE aday kuyruğu, 15 sn ICE zaman aşımı hata mesajı, bağlantı kurulunca `leave` ile sinyalizasyonu kapatma.
- **Aktarım motoru güncellemeleri (`src/lib/transfer.ts` + `src/lib/transfer.test.ts`):**
  - Çoklu dosya için kalıcı alıcı dinleyicisi (`createReceiver`).
  - Gönderen `acceptTimeoutMs` / `resultTimeoutMs` ve alıcı `offerDecisionTimeoutMs` zaman aşımları.
- **Gönderen ve Alıcı ekranları:**
  - `src/app/page.tsx`: Gönder / 6 karakterli kodla Al ana sayfası.
  - `src/app/send/page.tsx`: Tek oda kodu, `qrcode` ile QR kod, link/kod kopyalama, çoklu dosya seçici, sıralı gönderim kuyruğu, ilerleme/hız/kalan süre/iptal, kopma bildirimi.
  - `src/app/r/[code]/page.tsx`: Kod doğrulama, gelen teklif kartı, "Kabul Et" tıklama işleyicisinde doğrudan `showSaveFilePicker` (`SaveFilePickerSink`), desteklemeyen tarayıcılarda `MemorySink` + indirme yedeği, 500 MiB büyük dosya uyarısı, SHA-256 doğrulama sonuçları.

## Ne Yapıldı (Görev 3)

- **Sinyalizasyon:** `signaling/rate-limit.ts` (harici kütüphanesiz kayan pencere), IP başına dakikada 20 `join` / 10 `create`; aşımda `{type:"error", reason:"RATE_LIMITED", retryAfterSec}`. `signaling/client-ip.ts`: `x-forwarded-for` **son** girdisini okur (`TRUST_PROXY=false` ile kapatılır). `signaling/room-code.ts` bağımsız kopya; `src/` içe aktarımı kalktı (sabit eşitliği `signaling/room-code.test.ts` ile doğrulanır). İstemci `RATE_LIMITED` için Türkçe uyarı gösterir.
- **Bellek koruması:** `MemorySink` modunda 200 MiB üzeri teklifte uyarı (`shouldWarnMemoryMode`, kabul/red serbest). Sayfa `releaseActiveSink` ile hata/kopma/ayrılmada açık sink'i `abort()` eder; `createReceiver` zaten iptal/kopma/dispose'da `abort()` çağırır (testlerle kanıtlı).
- **Arayüz:** ana sayfada güven şeridi ve "Gizlilik & Nasıl Çalışır?" modalı (`src/components/PrivacyModal.tsx`), satır içi SVG dosya türü ikonları (`FileIcon.tsx`, `getFileKind`), gönderici sürükle-bırak vurgusu, hızın yanında ETA.
- **Testler:** `signaling/rate-limit.test.ts`, `signaling/room-code.test.ts`, `src/lib/cleanup.test.ts`. Toplam 68 Vitest; `eslint`, `tsc --noEmit`, `npm run build` temiz.
- **Doküman:** kök `README.md` (Türkçe).

## Ne Yapıldı (Görev 4 — Canlıya Alma Hazırlığı: Render + Vercel)

- **Sinyalizasyon (`signaling/server.ts`, `package.json`):** HTTP sunucusu üzerine kurulu WebSocket sunucusu, `GET /health` → `200 OK` (`{"status":"ok"}`), `PORT` (varsayılan `8787`) ve `0.0.0.0` dinleme, `TRUST_PROXY` varsayılan açık, `npm run start:signaling` script'i eklendi.
- **Uzaktan P2P & Cold-Start (`src/lib/peer.ts`, `src/lib/signaling-client.ts`):** `ICE_SERVERS` listesine `stun:stun.l.google.com:19302`, `stun:stun1.l.google.com:19302` ve `stun:stun.cloudflare.com:3478` eklendi. `SignalingClient.connect` 60 sn toplam bütçe ve 2 sn yeniden deneme ile Render ücretsiz plan uyanma süresini karşılar; `AbortSignal` destekler; gönderici/alıcı ekranları `"Sunucuya bağlanılıyor..."` durumunu gösterir.
- **Üretim arayüzü (`src/app/page.tsx`):** `"Yerel test"` bağlantısı yalnızca `process.env.NODE_ENV === "development"` ortamında görünür.
- **Ortam Değişkenleri (Render + Vercel):**
  - **Render (Sinyalizasyon Web Service):** Başlatma komutu `npm run start:signaling`, sağlık kontrolü yolu `/health`. `PORT` Render tarafından otomatik atanır (yerelde varsayılan `8787`). `TRUST_PROXY` varsayılan olarak etkindir (`false` verilmedikçe).
  - **Vercel (Next.js Uygulaması):** `NEXT_PUBLIC_SIGNALING_URL` = `wss://<render-servis-adi>.onrender.com` (tanımlı değilse yerel geliştirme fallback'i `ws(s)://<hostname>:8787` çalışır).

## Ne Yapıldı (Görev 5 — Mobil Kopma Algılama, Wake Lock ve Sekme Koruması)

- **Aktarım Duraksama ve Kopma Algılama (`src/lib/transfer.ts`, `src/lib/peer.ts`):**
  - Aktif aktarım sırasında 12 sn boyunca yeni veri parçası gelmezse (veya gönderici tarafında tampon boşalmazsa) `TransferStallError` tetiklenir (`DEFAULT_STALL_TIMEOUT_MS = 12_000`); açık `FileSink` (`abort()`) ve bellek tamponları temizlenerek `"Bağlantı kesildi..."` hatası gösterilir.
  - `watchPeerDisconnect` (`src/lib/peer.ts`): kurulmuş WebRTC bağlantısında `iceConnectionState`/`connectionState` `failed`/`closed` olunca hemen, `disconnected` olup 5 sn (`ICE_DISCONNECT_GRACE_MS`) içinde toparlanmazsa kopma bildirir; gönderici ve alıcı ekranları kopmada açık aktarımları/sink'leri temizleyip `"Bağlantı kesildi"` durumuna geçer.
- **Ekranı Uyanık Tutma ve Sekme Koruması (`src/app/send/page.tsx`, `src/app/r/[code]/page.tsx`):**
  - Aktif aktarım sırasında destekleyen tarayıcılarda Screen Wake Lock API (`navigator.wakeLock.request("screen")`) etkinleştirilir; aktarım bitince, iptal olunca, hata/kopma oluşunca veya sekme kapanınca serbest bırakılır (desteklemeyen tarayıcılarda sessizce atlanır).
  - Aktif aktarım sürerken yanlışlıkla sekmeyi kapatmayı/yenilemeyi önlemek için `beforeunload` uyarısı ve aktarım kartının altında düşük kontrastlı `"Aktarım bitene kadar bu sekmeyi açık tutun."` notu eklendi.
- **Test ve Doğrulama:** `src/lib/cleanup.test.ts` ve `src/lib/peer.test.ts` içine duraksama zaman aşımı, sayaç sıfırlama, `MemorySink`/yazma akışı temizliği ve `watchPeerDisconnect` birim testleri eklendi. Toplam 80/80 Vitest, `npm run lint`, `npx tsc --noEmit` ve `npm run build` hatasız geçti.

## Ertelenen İyileştirmeler

- **Alıcı tarafı geri basınç:** Yavaş `sink.write` durumunda alıcı kuyruğunun bellekte sınırsız büyümesini önleyecek sınır/geri basınç mekanizması.
- **Ölçüm ve README:** SPEC kalite kriteri #6 (dosya boyutu, süre, MB/s, cihaz/ağ ölçümleri ve iPhone HEIC bulguları).
- **Barındırma / Dağıtım:** Eşleşme sunucusunun canlı ortama (Fly.io / Render vb.) konuşlandırılması.

## Gerçek Cihaz Test Sonuçları (Görev 2)

- **Otomatik:** 49/49 Vitest, `eslint` ve `tsc --noEmit` temiz.
- **Brave → Zen (iki tarayıcı):** Çoklu dosya + manuel iptal geçti (**Doğrulandı**).
- **PC ↔ Telefon (LAN IP + QR kod, düz HTTP):** İki dosya (2.45 MiB ve 2.52 MiB) "Orijinal ile birebir aynı" olarak aktarıldı (**Doğrulandı**).
- Düzeltilen sahadan çıkan hatalar: (1) SDP sonrası `peer-left`/sinyalizasyon kapanışının WebRTC'yi iptal etmesi, (2) React Strict Mode çift mount, (3) güvenli olmayan bağlamda `crypto.randomUUID` yokluğu (`src/lib/id.ts`).

## Bilinen Sorunlar / Doğrulanmayanlar

- `showSaveFilePicker` yolu: **Edge masaüstünde "Doğrudan diske akış" ile doğrulandı** (kullanıcı testi, Görev 2 sonrası). Brave/Zen `MemorySink` yedeğini kullanır. Chrome ayrıca denenmedi (Edge ile aynı Chromium API'si).
- Telefonun alıcı olduğu yön ve telefonda indirme davranışı (iOS Safari'de aktarım bittikten sonra programatik `<a download>` engellenebilir) (**Doğrulanmadı**).
- Büyük dosya (≥ 100 MiB / 1 GB) ile geri basınç ve bellek profili (**Doğrulanmadı**). Alıcı tarafı geri basınç yok; `MemorySink` tüm dosyayı bellekte tutar.
- Aktarım ortasında sekme kapatıldığında karşı tarafta hata gösterimi (**Doğrulanmadı**).
- Hız sınırı bellek içidir (çoklu örnekte paylaşılmaz) ve birim testlidir; gerçek proxy (Render/Fly.io) arkasında `x-forwarded-for` davranışı **doğrulanmadı**.
- 200 MiB uyarısı ve kopma temizliği birim testlidir; gerçek tarayıcıda büyük dosyayla **doğrulanmadı**.
- Arayüz cilası (modal, ikonlar, sürükle-bırak) tarayıcıda gözle **doğrulanmadı**; yalnızca derleme/lint ile kontrol edildi.
- Eşleşme sunucusu henüz canlıya dağıtılmadı; TURN yok (simetrik NAT'ta bağlantı kurulamayabilir).
