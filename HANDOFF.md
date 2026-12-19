# HANDOFF

## Ne Yapıldı (Görev 1)

- Next.js (App Router) + TypeScript (`strict`, `any` yasak) + Tailwind CSS v4 + ESLint + Vitest iskeleti kuruldu.
- Arayüzden bağımsız saf çekirdek modüller yazıldı ve Vitest ile test edildi:
  - `src/lib/protocol.ts` — kontrol mesajı şemaları, JSON kodlama/çözme, sıkı doğrulama.
  - `src/lib/chunker.ts` — `Blob.slice()` ile 16 KiB asenkron parça üreteci ve `AbortSignal` desteği.
  - `src/lib/hasher.ts` — `hash-wasm` ile akışlı SHA-256 hesaplama.
  - `src/lib/room-code.ts` — `0/O/1/I/L` hariç 6 karakterli oda kodu üretimi ve doğrulaması.
- `src/lib/transfer.ts` yazıldı ve mock veri kanalıyla birim testlerden geçirildi:
  - `FileSink` arayüzü, `MemorySink`, `SaveFilePickerSink`.
  - Geri basınç (`bufferedAmount` > 1 MiB -> `bufferedamountlow`), 100 ms throttle'lı ilerleme/hız/kalan süre, iptal ve kopma yönetimi.
  - Alıcı hata durumunda (`finishReject`) karşı tarafa `cancel` gönderimi, boyut doğrulaması (`receivedBytes > offer.size` ve `file-end` boyut eşitliği), `sanitizeFileName` ile dosya adı temizleme, `SaveFilePickerSink.close()` hata güvenliği ve `MemorySink.toBlob()` sonrası bellek temizliği.
- `/dev/loopback` sayfası oluşturuldu: aynı sayfada iki `RTCPeerConnection` ile sunucusuz dosya gönderimi, hash doğrulaması ve MB/s gösterimi.
  - Gerçek tarayıcı ön testi (320 KiB): Brave (`MemorySink`, 9.22 MB/s, SHA-256 eşleşti) ve Edge (`SaveFilePickerSink`, doğrudan diske akıtma + SHA-256 doğrulaması çalıştı).
- `ARCHITECTURE.md` ve `HANDOFF.md` oluşturuldu.

## Sıradaki Görev (Görev 2)

- `signaling/` klasöründe ayrı çalışan küçük Node + `ws` eşleşme sunucusu (oda ömrü 10 dk, en fazla 2 kişi, `join`/`offer`/`answer`/`ice`/`leave` iletimi).
- Gönderen/Alıcı ekranları, QR üretimi (`qrcode`) ve 15 sn ICE bağlantı zaman aşımı mesajı.

## Ertelenen İyileştirmeler (Görev 2/3)

- **Çoklu dosya kalıcı alıcı dinleyicisi:** `receiveFileOverChannel` şu an tek dosyadan sonra dinleyiciyi kaldırıyor; sıralı çoklu dosya akışında ikinci `offer-file` mesajını kaçırmamak için kalıcı dinleyici yapısına geçilecek.
- **Zaman aşımı (timeout):** `accept`, `result` ve `onOffer` beklemeleri için zaman aşımı eklenecek.
- **Alıcı tarafı geri basınç:** Yavaş `sink.write` durumunda alıcı kuyruğunun bellekte sınırsız büyümesini önleyecek sınır/geri basınç mekanizması eklenecek.

## Açık Sorular

- Eşleşme sunucusu nerede barınacak (Fly.io / Render / başka)?
- Mobil Safari'de büyük dosya alma sınırı ve OPFS desteği gerçek cihazda test edilecek.

## Bilinen Sorunlar / Doğrulanmayanlar

- `/dev/loopback` sayfasının gerçek tarayıcıda (Chrome/Edge/Safari) ≥ 100 MiB / 1 GB dosya ile geri basınç (`bufferedamountlow`) ve bellek profili henüz çalıştırılmadı (**Doğrulanmadı**).
- Gerçek iki cihazlı akışta `showSaveFilePicker` çağrısının "Kabul" butonunun tıklama işleyicisi (user gesture) içinde tetiklenmesi Görev 2 arayüzünde doğrulanmalı (**Doğrulanmadı**).
