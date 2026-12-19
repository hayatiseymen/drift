# Drift

Tarayıcıda çalışan, iki cihaz arasında dosyaları **orijinal haliyle (kayıpsız)** ve **sunucuya yüklemeden** doğrudan aktaran WebRTC tabanlı bir dosya aktarım uygulaması. Hesap yok, kurulum yok, boyut sınırı yok.

> Sunucuda saklanmaz · Uçtan uca şifreli · Kayıpsız · Boyut sınırı yok · Hesap gerektirmez

<p align="center">
  <img width="8000" alt="Drift ana ekran" src="https://github.com/user-attachments/assets/8fc9517a-d604-4f83-9904-83dd67965375" />
</p>


## Nasıl Çalışır?

1. Gönderen `/send` sayfasında 6 karakterli bir oda kodu ve QR kod oluşturur.
2. Alıcı kodu girer veya QR'ı okutur; küçük bir WebSocket **eşleşme (sinyalizasyon) sunucusu** yalnızca SDP/ICE mesajlarını iletir.
3. Bağlantı kurulunca eşleşme sunucusuyla bağlantı kapanır; dosya **doğrudan** `RTCDataChannel` üzerinden akar.
4. Gönderen SHA-256 özetini gönderir, alıcı kendi hesapladığıyla karşılaştırır: "Orijinal ile birebir aynı" veya "Bozulma tespit edildi".

## Güvenlik ve Gizlilik Mimarisi

- **Dosya içeriği sunucudan geçmez.** Sinyalizasyon sunucusu yalnızca küçük (≤ 64 KiB) bağlantı mesajlarını yorumlamadan iletir.
- **Şifreleme:** WebRTC veri kanalları zorunlu olarak DTLS ile şifrelenir.
- **Bütünlük:** Akış sırasında artımlı SHA-256 hesaplanır; uyuşmazlıkta dosya reddedilir ve kaydedilmez.
- **Oda kodları:** 31 karakterlik karışmayan alfabede 6 karakter (~887 milyon kombinasyon), `crypto.getRandomValues` + reddetme örneklemesi (modulo sapması yok), 10 dk ömür, en fazla 2 kişi.
- **Hız sınırı:** Eşleşme sunucusu IP başına dakikada en fazla 20 `join` ve 10 `create` kabul eder (bellek içi kayan pencere); aşılırsa `RATE_LIMITED` döner. Proxy arkasında `x-forwarded-for` başlığının son girdisi okunur; sunucu doğrudan internete açıksa `TRUST_PROXY=false` verin.
- **Bellek koruması:** Alıcı, dosyayı mümkünse doğrudan diske akıtır; iptal/kopma durumunda `abort()` ile açık yazma akışı ve bellek tamponları temizlenir.
- **Dürüst not:** P2P gereği eşleşen iki cihaz birbirinin IP adresini görebilir. Yalnızca ücretsiz bir STUN sunucusu kullanılır; simetrik NAT / kurumsal ağlarda bağlantı kurulamayabilir (TURN yok).

## Yerel Kurulum

Gereksinimler: Node.js 20+.

```bash
npm install
npm run signaling   # eşleşme sunucusu: ws://0.0.0.0:8787
npm run dev         # arayüz: http://localhost:3000   (ayrı terminalde)
```

Diğer komutlar:

```bash
npm run lint
npx tsc --noEmit
npm test
npm run build
```

Ortam değişkenleri:

| Değişken | Varsayılan | Açıklama |
| --- | --- | --- |
| `NEXT_PUBLIC_SIGNALING_URL` | `ws(s)://<sayfa-host>:8787` | Eşleşme sunucusu adresi (istemci) |
| `PORT` / `HOST` | `8787` / `0.0.0.0` | Eşleşme sunucusu dinleme adresi |
| `TRUST_PROXY` | açık | `false` ise `x-forwarded-for` yok sayılır |

### LAN / Telefon ile Test

1. PC ve telefon aynı Wi-Fi'da olsun; PC'nin yerel IP'sini öğrenin (`ipconfig`).
2. `npm run signaling` ve `npm run dev -- -H 0.0.0.0` çalıştırın; güvenlik duvarında 3000 ve 8787 portlarına izin verin.
3. PC'de `http://<PC-IP>:3000/send` açın, telefonla QR'ı okutun. İstemci sinyalizasyon adresini sayfanın host adından türettiği için ek ayar gerekmez.

### Sinyalizasyonu Ayrı Dağıtma

`signaling/` klasörü `src/` altındaki dosyalara bağımlı değildir (`signaling/room-code.ts` kendi kopyasını taşır; sabitlerin eşitliği testle doğrulanır). `ws` + `tsx` ile tek başına paketlenip Render/Fly.io gibi bir ortamda çalıştırılabilir.

## Bilinen Tarayıcı Farkları

| Tarayıcı | Alıcı davranışı |
| --- | --- |
| Chrome / Edge (masaüstü) | `showSaveFilePicker` ile **doğrudan diske akış**; büyük dosyalarda bellek kullanımı düşük (Edge'de doğrulandı). |
| Brave, Firefox / Zen, mobil tarayıcılar | `showSaveFilePicker` yok; dosya **bellekte** toplanıp indirilir. 200 MiB üzeri tekliflerde uyarı gösterilir, büyük dosyada sekme kapanabilir. |
| iOS Safari | Aktarım bittikten sonra programatik indirme engellenebilir (doğrulanmadı). |

## Teknoloji

Next.js (App Router) · TypeScript (strict) · Tailwind CSS v4 · WebRTC · `ws` · `hash-wasm` · Vitest. Ek UI kütüphanesi kullanılmaz.

## Proje Yapısı

```text
signaling/   Bağımsız WebSocket eşleşme sunucusu, oda yöneticisi, hız sınırlayıcı
src/app/     Sayfalar: ana sayfa, /send, /r/[code]
src/lib/     Aktarım motoru (transfer, chunker, hasher, protocol, peer, signaling-client)
```

Ayrıntılar için `SPEC.md` ve `ARCHITECTURE.md` dosyalarına bakın.
