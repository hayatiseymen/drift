# ARCHITECTURE

Drift, iki cihaz arasında dosyaları orijinal haliyle (kayıpsız) doğrudan WebRTC `RTCDataChannel` üzerinden aktaran Next.js (App Router) uygulamasıdır.

## Klasör Yapısı

```text
drift/
├── signaling/
│   ├── rooms.ts                  # WebSocket'ten bağımsız oda yöneticisi (10 dk TTL, max 2 kişi)
│   ├── server.ts                 # Ayrı çalışan Node + ws sinyalizasyon sunucusu (port 8787)
│   └── rooms.test.ts             # Oda yöneticisi birim testleri
├── src/
│   ├── app/
│   │   ├── layout.tsx            # Türkçe kök yerleşim, sistem teması (açık/karanlık)
│   │   ├── globals.css           # Tailwind CSS v4 girişi
│   │   ├── page.tsx              # Ana sayfa (Gönder / 6 karakterli kodla Al)
│   │   ├── send/page.tsx         # Gönderen ekranı (oda kodu, QR, kopyala, sıralı kuyruk)
│   │   ├── r/[code]/page.tsx     # Alıcı ekranı (kod doğrulama, Kabul/Reddet, doğrudan diske akış)
│   │   └── dev/loopback/
│   │       └── page.tsx          # Sunucusuz iki RTCPeerConnection yerel aktarım testi
│   └── lib/                      # Arayüzden bağımsız çekirdek modüller
│       ├── protocol.ts           # Kontrol mesajı tipleri, JSON kodlama/çözme, doğrulama
│       ├── chunker.ts            # 16 KiB parça üreten asenkron dosya okuyucu
│       ├── hasher.ts             # hash-wasm ile akışlı SHA-256 sarmalayıcısı
│       ├── room-code.ts          # 6 karakterli oda kodu üretimi ve doğrulaması
│       ├── signaling-client.ts   # WebSocket sinyalizasyon istemcisi ve Türkçe hata eşleme
│       ├── peer.ts               # RTCPeerConnection kurulumu, ICE kuyruğu, 15 sn zaman aşımı
│       ├── transfer.ts           # Geri basınçlı gönderen, kalıcı çoklu dosya alıcı, FileSink'ler
│       ├── format.ts             # Boyut, MB/s, kalan süre ve oda kodu biçimlendirme
│       └── *.test.ts             # Vitest birim testleri
├── SPEC.md                       # Tek doğru kaynak (ürün ve protokol spesifikasyonu)
├── ARCHITECTURE.md               # Mimari özet (bu dosya)
└── HANDOFF.md                    # Görev devir ve durum notu
```

## Eşleşme ve Sinyalizasyon Akışı

1. Gönderen `/send` ekranında 6 karakterli oda kodu üretir ve `signaling/` sunucusuna `{type: "join", code, create: true}` göndererek `host` olur; QR (`<origin>/r/<KOD>`) ve kopyalanabilir link gösterilir.
2. Alıcı `/r/<KOD>` sayfasını açtığında `{type: "join", code}` göndererek `guest` olur. Sunucu `host`'a `peer-joined` bildirir.
3. `host`, `RTCDataChannel("drift", {ordered: true})` açıp `offer` gönderir; `guest` `answer` döner. ICE adayları `ice` mesajıyla sunucu tarafından yorumlanmadan iletilir. Remote description gelmeden önce ulaşan ICE adayları kuyruğa alınır.
4. Sadece ücretsiz STUN (`stun:stun.l.google.com:19302`) kullanılır, TURN yoktur. 15 saniye içinde bağlantı kurulmazsa SPEC hata mesajı gösterilir.
5. `RTCDataChannel` açılınca her iki istemci `leave` gönderip sinyalizasyon bağlantısını kapatır; oda kapanır ve kod tekrar kullanılamaz.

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
- **Kalıcı çoklu dosya alıcı (`createReceiver`):** Alıcı dinleyicisi kanal ömrü boyunca kalıcıdır; gelen mesajlar Promise zinciriyle sıraya sokulur. Bir dosya tamamlandığında veya reddedildiğinde bir sonraki `offer-file` mesajı kaçırılmadan işlenir.
- **Zaman aşımları:** `sendFileOverChannel` için `acceptTimeoutMs` ve `resultTimeoutMs` (varsayılan 60 sn), alıcıda `offerDecisionTimeoutMs` (varsayılan 60 sn) desteği bulunur.
- **User-gesture içinde `showSaveFilePicker`:** `/r/[code]` sayfasındaki "Kabul Et" tıklama işleyicisinde öncesinde hiçbir `await` olmadan senkron olarak `SaveFilePickerSink.create(...)` çağrılır; desteklemeyen tarayıcılarda `MemorySink` + `<a download>` yedeği çalışır.
- **Geri basınç (Backpressure):** `bufferedAmount` 1 MiB (`HIGH_WATER_MARK`) eşiğinin üstüne çıktığında gönderici `bufferedAmountLowThreshold = 256 KiB` (`LOW_WATER_MARK`) ile `bufferedamountlow` olayını bekler.
- **`DataChannelLike` & `PeerConnectionLike` soyutlamaları:** Aktarım ve eşleşme motorları Vitest altında tarayıcısız test edilebilir.
- **Varsayılan sinyalizasyon adresi:** `NEXT_PUBLIC_SIGNALING_URL` tanımlı değilse istemci `ws(s)://${window.location.hostname}:8787` adresini kullanır (aynı Wi-Fi'dan telefon testini destekler).
- **Oda kodu rastgeleliği:** `room-code.ts`, `0/O/1/I/L` hariç 31 karakterlik alfabede modulo sapmasını (bias) önlemek için reddetme örneklemesi (rejection sampling) kullanır.
