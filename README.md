# MKSI Harita (PWA)

Mobil kullanım için GitHub Pages üzerinde çalışan, offline destekli harita uygulaması.

## Özellikler

- Normal (OSM) ve hibrit (uydu + etiket) harita
- Konum, MGRS, doğruluk, rakım, eğim, hava durumu
- Mesafe / istikamet (6400’lük milyem), daire, kavis (sağ/sol yan hudut göreli)
- Alan ölçümü (alan + çevre), kalem çizimi (toplam uzunluk), isimli nokta kaydı
- Çok noktalı mesafe ve istikamet: “Bitir”e basılana kadar nokta eklenir; canlı açı/mesafe göstergesi;
  milyem + mesafe yazarak nokta/köşe ekleme (örn. 500 m, 6400 mil)
- Rüzgar: hız, hamle, geldiği/estiği yön (derece + milyem + rüzgar adı); gün doğumu/batımı
- Rüzgar oku: konumdan (veya seçilen noktadan) girilen metre kadar estiği / geldiği yöne ok,
  ±15° yayılma konisi; yürürken konumla birlikte taşınır
- Ölçümlerde her noktanın MGRS + enlem/boylam koordinatı (kopyalanabilir), canlı göstergede hedef MGRS
- Fotoğraf (2D ve 3D): haritada görünen her şey; ölçek/kuzey isteğe bağlı
- Etiketler (isim, uzunluk) isteğe bağlı; işlem sırasında menü otomatik gizlenir
- Ölçek ve çıktı: hazır (1:1.000 … 1:250.000) veya elle 1:N ölçek; ölçekli çıktı A5/A4/A3,
  dikey/yatay, 150–300 dpi; çerçeve önizleme; ölçek çubuğu + kuzey + bilgi kutusu;
  UTM/MGRS ızgara ve kenar numaraları (otomatik veya 100 m – 10 km aralık; kalın rakam = MGRS km);
  PNG'ye DPI yazılır, “Yazdır” kâğıtta birebir ölçekte basar
- Araçlar menüsü: parsel sorgu, ileri/geri kestirme, görüş alanı (ana istikamet + sol/sağ yan
  milyem + menzil ile kavis; görünen yeşil, ölü bölge kırmızı), görüş hattı (tek hedef, profil),
  koordinat çevirici (MGRS / enlem-boylam / DMS / UTM), yakınlık alarmı (titreşim),
  gece modu (kırmızı ışık), konum paylaşma
- AlpineQuest tarzı: GPX/KML dışa aktarım, GPX/KML/GeoJSON içe aktarım, rakım profili, hedefe git
  (canlı mesafe/istikamet), pusula ve pusula modu, MGRS/UTM ızgara, nokta projeksiyonu,
  DMS/UTM koordinatlar, iz istatistikleri (süre, hız, tırmanış), GPS hız/yön
- Veriler tarayıcıda (IndexedDB); JSON dışa/içe aktarım (WhatsApp/Bip ile paylaşım)
- Service Worker ile uygulama + ziyaret edilen karoların önbelleği (bildirim yok)

## GitHub Pages

1. Bu klasörü bir GitHub reposuna yükleyin
2. **Settings → Pages → Deploy from branch → main / root**
3. Adres: `https://KULLANICI.github.io/REPO/`

Telefon: Chrome/Safari ile açın → “Ana ekrana ekle”.

## Yerel test

```bash
npx serve .
```

veya VS Code Live Server. HTTPS veya localhost gerekir (konum + PWA).
