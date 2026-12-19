# SPEC: Drift (çalışma adı)

Tarayıcıda çalışan, iki cihaz arasında dosyaları **orijinal haliyle (kayıpsız)** ve hızlı gönderen web uygulaması. Uygulama kurulumu yok: QR veya kısa kodla eşleşilir, dosya sunucuya uğramadan cihazdan cihaza (WebRTC) akar.

Neden: WhatsApp gibi uygulamalar fotoğraf/videoyu yeniden sıkıştırır, AirDrop sıkıştırmaz ama sadece Apple cihazlarında çalışır. Drift, AirDrop'un "bozmadan gönder" davranışını her cihaza taşır.

## Kapsam (v1)

- Gönderen oturum açar, 6 karakterli kod ve QR görür. Alıcı QR'ı okur veya kodu yazar.
- Eşleşme sunucusu (signaling) yalnızca bağlantı bilgilerini (SDP/ICE) iletir. Dosya içeriği asla sunucuya gitmez.
- İki cihaz doğrudan bağlanır. Sadece **ücretsiz STUN** kullanılır. TURN yok.
- Gönderen bir veya birden fazla dosya seçer. Alıcı her teklifi **Kabul / Reddet** ile onaylar. Dosyalar sırayla gönderilir.
- Dosyalar parçalara bölünerek akıtılır. Tüm dosya asla belleğe yüklenmez.
- Bitince gönderen ve alıcı SHA-256 hash'ini karşılaştırır. Arayüz "Orijinal ile birebir aynı" veya "Bozulma tespit edildi" der.
- İlerleme yüzdesi, hız (MB/s), kalan süre, iptal.
- Cihazlar: telefon ↔ bilgisayar ana senaryo. Telefon ↔ telefon aynı akışla çalışır.
- Arayüz Türkçe, mobil öncelikli, karanlık/açık tema sistem ayarına uyar.

## Kapsam dışı (v1'de YAPMA)

TURN sunucusu, farklı ağlar arası garanti, hesap/giriş, veritabanı, bulut depolama, kopunca devam etme, klasör gönderme, ek şifreleme katmanı (WebRTC'nin DTLS'i yeterli), yerel mobil uygulama, dosya önizleme.

## Teknoloji

- Next.js (App Router) + TypeScript (`strict`) + Tailwind CSS. Test: Vitest. Paket yöneticisi: npm.
- Akışlı SHA-256 için `hash-wasm`. (`crypto.subtle.digest` tüm veriyi bir kerede ister, GB'lık dosyada kullanılamaz.)
- QR üretimi için `qrcode`. QR okuma: v1'de gerekmez, alıcı telefonun kamerasıyla linki açar.
- Eşleşme sunucusu: `signaling/` klasöründe küçük bir Node + `ws` sunucusu. Next.js uygulamasından ayrı çalışır. Dağıtım yeri sonra seçilecek.
- Başka bağımlılık eklemeden önce sor.

## Eşleşme

- Kod: 6 karakter, karışan harfler (0/O, 1/I/L) hariç. Oda en fazla 2 kişi alır.
- Kod 10 dakika sonra veya eşleşme bitince geçersiz olur. Yanlış kodda anlaşılır hata.
- QR içeriği: `https://<alan>/r/<KOD>`.
- Sinyal mesajları: `join`, `offer`, `answer`, `ice`, `leave`. Odadaki diğer kişiye aynen iletilir, sunucu içeriği yorumlamaz.
- ICE 15 saniyede `connected` olmazsa: "Bağlantı kurulamadı. v1'de iki cihaz aynı ağda olmalı." mesajı.

## Aktarım protokolü

Tek güvenilir, sıralı `RTCDataChannel`. İki tür mesaj:

- **Kontrol (JSON metin):** `offer-file {id, name, size, type, lastModified}`, `accept {id}`, `reject {id}`, `file-end {id, sha256}`, `result {id, ok}`, `cancel {id}`.
- **Veri (ikili):** `accept` sonrası sadece dosya parçaları, sırayla. Parça başına 16 KiB (tarayıcılar arası uyumlu boyut).
- **Geri basınç:** `bufferedAmount` 1 MiB'ı geçerse gönderme durur, `bufferedAmountLowThreshold` olayıyla devam eder. Aksi halde bellek şişer veya kanal kapanır.
- Gönderen dosyayı `file.slice()` / `file.stream()` ile parça parça okur.
- Alıcı, hash'i gelen parçalardan eş zamanlı hesaplar. `file-end`'deki hash ile karşılaştırır.

## Alıcı tarafında kaydetme

1. `showSaveFilePicker` varsa (genelde masaüstü Chromium) doğrudan diske akıt.
2. Yoksa OPFS veya bellekte biriktirip indirme başlat. Belirli boyutun üstünde "Bu tarayıcıda büyük dosya riskli, Chrome/Edge masaüstü önerilir" uyarısı göster. Desteği **gerçek cihazda doğrula**, varsayma.

## Kalite kriterleri (bitti sayılması için)

1. Masaüstü Chrome → Masaüstü Chrome, 1 GB dosya: hash tutuyor, tarayıcı belleği dosya boyutuyla artmıyor.
2. iPhone'dan HEIC fotoğraf: alınan dosyanın SHA-256'sı orijinalle aynı. (iOS, tarayıcıda "Fotoğraf Arşivi"nden seçince dosyayı dönüştürebilir. Dosyalar'dan seçmeyi de dene. Sonucu README'ye yaz.)
3. Telefon ↔ bilgisayar iki yönde çalışıyor.
4. Aktarım ortasında sekme kapanınca/kopunca karşı taraf anlaşılır hata görüyor, takılı kalmıyor.
5. Protokol ve hash mantığı birim testli.
6. README'de ölçüm: dosya boyutu, süre, MB/s, kullanılan cihazlar/ağ.

## Açık sorular (Claude ile karara bağlanacak)

- Eşleşme sunucusu nerede barınacak (Fly.io / Render / başka)?
- Mobil Safari'de büyük dosya alma sınırı ne? (Deneyle öğrenilecek.)
- Kopunca devam etme v1.1'e alınacak mı?
