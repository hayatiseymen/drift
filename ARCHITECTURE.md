# ARCHITECTURE

Drift, iki cihaz arasında dosyaları orijinal haliyle (kayıpsız) doğrudan WebRTC `RTCDataChannel` üzerinden aktaran Next.js (App Router) uygulamasıdır.

## Klasör Yapısı

```text
drift/
├── src/
│   ├── app/
│   │   ├── layout.tsx            # Türkçe kök yerleşim, sistem teması (açık/karanlık)
│   │   ├── globals.css           # Tailwind CSS v4 girişi
│   │   ├── page.tsx              # Ana sayfa (Görev 1 geliştirme yönlendirmesi)
│   │   └── dev/loopback/
│   │       └── page.tsx          # Sunucusuz iki RTCPeerConnection yerel aktarım testi
│   └── lib/                      # Arayüzden bağımsız saf çekirdek modüller
│       ├── protocol.ts           # Kontrol mesajı tipleri, JSON kodlama/çözme, doğrulama
│       ├── chunker.ts            # 16 KiB parça üreten asenkron dosya okuyucu
│       ├── hasher.ts             # hash-wasm ile akışlı SHA-256 sarmalayıcısı
│       ├── room-code.ts          # 6 karakterli oda kodu üretimi ve doğrulaması
│       ├── transfer.ts           # Geri basınçlı gönderen/alıcı akışı ve FileSink'ler
│       └── *.test.ts             # Vitest birim testleri
├── SPEC.md                       # Tek doğru kaynak (ürün ve protokol spesifikasyonu)
├── ARCHITECTURE.md               # Mimari özet (bu dosya)
└── HANDOFF.md                    # Görev devir ve durum notu
```

## Aktarım Mesaj Akışı

Tek güvenilir, sıralı (`ordered: true`) `RTCDataChannel` üzerinde JSON kontrol mesajları ve 16 KiB ikili parçalar akar:

```text
Gönderen                               Alıcı
   | --- offer-file {id,name,size,...} ---> |
   |                                        | (onOffer -> FileSink veya null)
   | <--- accept {id} (veya reject {id}) -- |
   |                                        |
   | === [16 KiB binary chunk] ==========>  | (hasher.update + sink.write)
   | === [16 KiB binary chunk] ==========>  | (bufferedAmount > 1 MiB ise bekle)
   |                                        |
   | --- file-end {id, sha256} -----------> | (actualSha256 === sha256 kontrolü)
   |                                        | (eşleşirse sink.close, değilse sink.abort)
   | <--- result {id, ok} ----------------  |
```

Her iki taraf da aktarım sırasında `cancel {id}` göndererek işlemi sonlandırabilir; kanal kapanırsa her iki taraf da takılı kalmadan hata döndürür.

## Temel Teknik Kararlar

- **Kontrol mesajı ayırıcı alanı (`kind`):** `offer-file` mesajı dosya MIME bilgisini `type` alanında taşıdığı için mesaj türü ayırıcısı olarak `kind` seçildi; böylece alan çakışması engellendi.
- **Sıralı alıcı kuyruğu:** `RTCDataChannel` `message` olaylarını `async` işleyicileri beklemeden arka arkaya tetikler. `receiveFileOverChannel`, gelen mesajları bir Promise zinciriyle sıraya sokar; böylece `sink.write` işlemleri sırayı bozmaz ve `file-end` tüm parçalar yazıldıktan sonra işlenir.
- **Geri basınç (Backpressure):** `bufferedAmount` 1 MiB (`HIGH_WATER_MARK`) eşiğinin üstüne çıktığında gönderici `bufferedAmountLowThreshold = 256 KiB` (`LOW_WATER_MARK`) ile `bufferedamountlow` olayını bekler.
- **`DataChannelLike` soyutlaması:** `transfer.ts` doğrudan `RTCDataChannel` yerine onu yapısal olarak karşılayan dar bir arayüz kullanır; bu sayede tüm aktarım motoru Vitest altında tarayıcısız test edilebilir.
- **`FileSink` soyutlaması:** Kaydetme mekanizması `MemorySink` (test ve `showSaveFilePicker` olmayan tarayıcılar için) ve `SaveFilePickerSink` (doğrudan diske akış için) olarak ayrıldı.
- **Oda kodu rastgeleliği:** `room-code.ts`, `0/O/1/I/L` hariç 31 karakterlik alfabede modulo sapmasını (bias) önlemek için reddetme örneklemesi (rejection sampling) kullanır.
