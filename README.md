# Queen

3D dünyası olmayan, sadece antrenman verisine odaklanan hafif bir kapalı mekân bisiklet uygulaması.
Chrome'da çalışır; trainer'a ve nabız kaynağına Bluetooth ile bağlanır.

## Başlatma

1. **`Queen.command`** dosyasına çift tıkla. Chrome'da `http://localhost:8765` açılır.
   - İlk seferde macOS "tanımlanmamış geliştirici" uyarısı verirse: dosyaya sağ tıkla → **Aç** → **Aç**.
2. Üst sağdaki **Trainer**'a tıkla ve listeden Van Rysel trainer'ını seç.
3. Koros saatinde **nabız yayınını (HR Broadcast)** aç, sonra **Nabız**'a tıklayıp saati seç.
4. Antrenmanı seç → **Başlat**. Pedal çevirmeye başlayınca süre başlar.

> Safari'de çalışmaz (Web Bluetooth yok). Chrome veya Edge kullan.
> Trainer aynı anda tek uygulamaya bağlanabilir: telefonda MyWhoosh açıksa önce onu kapat.

İstersen Chrome'da adres çubuğundaki **"Uygulamayı yükle"** simgesiyle Queen'i ayrı bir pencere ve Dock simgesi olarak da kurabilirsin.

## Sürüş sırasında

| Tuş | İşlev |
|---|---|
| Boşluk | Duraklat / devam |
| ↑ / ↓ | ERG açıkken bu bloğun hedefini ±5 W değiştirir, kapalıyken eğimi ±%0,5 değiştirir |
| E | ERG aç/kapat |

- **ERG**: hedef watt, blok boyunca sabit kalır. Trainer direnci kadansına göre kendisi ayarlar.
- **Yoğunluk**: tüm antrenmanı %5'lik adımlarla zorlaştırır ya da kolaylaştırır.
- **Bloğu atla**: o anki bloğu bitirip sıradakine geçer.
- Antrenman bitince serbest sürüşe (eğim %0) geçer. **Bitir**'e basınca özet açılır.

## Antrenman oluşturma

**Antrenmanlar → + Yeni antrenman**. Blok türleri:

- **Sabit**: süre + watt (örn. 60 dk @ 180 W)
- **Interval**: tekrar × (efor süresi @ watt + dinlenme süresi @ watt)
- **Rampa**: başlangıç wattından bitiş wattına kademeli geçiş (ısınma/soğuma)
- **Aralık**: en düşük–en yüksek watt (örn. 96–121 W) ve başlangıç (taban). İki hissiyat var:
  - **Sabit taban, efor verince artsın** (varsayılan): sabit çevirirken ERG taban watt'ı korur. Ayağa kalkınca ya da sert basınca hedef gücüne yükselir (en fazla üst sınır); eforu bırakınca birkaç saniyede tabana döner. Tabanı +/− (↑/↓) ile 5 W'lık adımlarla değiştirirsin.
  - **Tamamen sabit**: ERG taban watt'ı tutar, efor verince de değişmez; sadece +/− ile değişir.
  Hocanın intervals.icu'da aralık olarak yazdığı adımlar da bu bloğa dönüşür.
- **Serbest**: ERG kapalı

Hedefler **Watt** veya **% FTP** olarak girilebilir. Süreler `60` (dk), `4:30` (dk:sn) veya `1:15:00` (sa:dk:sn) biçiminde yazılabilir.

Grafiklerde fareyi bir aralığın üzerine getirince o aralığın hedef watt'ı, %FTP'si ve süresi görünür. Özet grafiğinde hedef, gerçek güç ve nabız gösterilir.

## Sürüş sonrası

- **İlerleme şeridi:** sürüş ekranının üstünde bloklar, interval tekrarları (●●◉○○) ve kalan süre.
- **Nasıl hissettin?** Özet ekranında RPE (1–10), günlük his ve not. Kaydedince intervals.icu'daki aktiviteye de gider.
- **Antrenman analizi:** seansın türü ve fizyolojik uyaranı, hedefe uyum, kadans ve nabız tutarlılığı, nabız-güç kayması, iç/dış yük (RPE ile karşılaştırma), tahmini enerji, öneriler, toparlanma ve aynı antrenmanın önceki hâliyle karşılaştırma. Cihaz içinde hesaplanır; bilgilendirme amaçlıdır.

## Strava

Sürüş bitince özet ekranındaki ya da Geçmiş'teki **.FIT indir** düğmesine bas.
Sonra strava.com'da **+ → Aktivite yükle → Dosya** adımlarıyla yükle.

## intervals.icu

1. intervals.icu'da **Settings → Developer Settings** bölümünden API anahtarını kopyala.
2. Queen'de **Ayarlar → intervals.icu** alanına yapıştır ve **Kaydet ve bağlantıyı test et**'e bas.

Sonrasında:
- **Hocanın planları:** Sürüş ekranında önümüzdeki 7 günün planlı bisiklet antrenmanları listelenir. **Seç** → **Başlat**. Watt hedefleri hocanın yazdığı gibi gelir.
- **Düzenleme:** hocanın antrenmanında **Düzenle** ile watt ve süreleri değiştirebilirsin. Değişiklik senin kopyanda saklanır, yüklemede yine planla eşleşir; **Orijinale dön** ile geri alınır.
- **Otomatik yükleme:** **Bitir**'e basınca sürüş intervals.icu'ya gönderilir ve planlı antrenmanla eşleştirilir. İnternet yoksa sonra tekrar denenir; Geçmiş'te elle **→ intervals** düğmesi de var.
- Simülasyon modundaki sürüşler otomatik gönderilmez.

Anahtar yalnızca bu Mac'teki Chrome'da saklanır; proje dosyalarına yazılmaz, GitHub'a yüklense bile içinde bulunmaz. Kaldırmak için Ayarlar'da **Anahtarı kaldır**, iptal etmek için intervals.icu'da anahtarı yenile.

## Veriler

Ayarlar ve antrenmanlar tarayıcıda (localStorage), sürüşler IndexedDB'de saklanır. Hepsi bu Mac'te kalır.
Antrenmanlarını yedeklemek için **Antrenmanlar → Dışa aktar**'ı kullan.
Sürüş sırasında sayfa kapanırsa son 30 saniyeye kadar olan kısım korunur ve tekrar açınca kaydetmen önerilir.

## Dosyalar

- `js/ble.js`: Bluetooth (FTMS trainer + ERG, nabız, kadans)
- `js/ride.js`: sürüş motoru (zamanlayıcı, kayıt, ERG hedefi, otomatik duraklatma)
- `js/workout.js`: antrenman modeli, zonlar, şablonlar
- `js/stats.js`: NP / TSS / IF, turlar
- `js/fit.js`: .FIT dışa aktarma
- `js/intervals.js`: intervals.icu (planlı antrenmanlar, sürüş yükleme)
- `js/chart.js`: grafikler
- `js/app.js`: arayüz
