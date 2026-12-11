// Antrenman analizi: sürüş verisinden fizyolojik uyaranı, uygulama kalitesini, enerji maliyetini,
// iç/dış yükü ve bir sonraki seans için önerileri çıkarır. Tamamen kural tabanlı ve cihaz içinde çalışır.
//
// Yaklaşım: ERG'de güç hedefe kilitli olduğundan uyaranı en iyi planlanan hedefler anlatır
// (yoğunluk × süre × iş/dinlenme yapısı). Nabız, kadans ve RPE ise vücudun bu dış yüke verdiği
// iç yanıtı gösterir; asıl bilgi ikisinin karşılaştırmasından çıkar.

const pct = (w, ftp) => (w / ftp) * 100;
const round = (v, d = 0) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const sd = (a) => { const m = mean(a); return a.length > 1 ? Math.sqrt(mean(a.map((v) => (v - m) ** 2))) : 0; };
const fmtMin = (sec) => `${Math.round(sec / 60)} dk`;

// Saniye saniye "uyaran yoğunluğu": ERG hedefi varsa o, yoksa 30 sn ortalama güç
function intensitySeries(S) {
  const out = new Array(S.p.length);
  let q = [], sum = 0;
  for (let i = 0; i < S.p.length; i++) {
    const p = S.p[i] || 0;
    q.push(p); sum += p;
    if (q.length > 30) sum -= q.shift();
    out[i] = S.tgt[i] != null ? S.tgt[i] : sum / q.length;
  }
  return out;
}

// Turları zenginleştir: tür, yoğunluk (%FTP), iş/dinlenme
function workLaps(rec, laps) {
  const ftp = rec.ftp;
  return laps.map((L) => {
    const kind = rec.segs?.[L.seg]?.kind || 'free';
    const w = L.avgTarget ?? L.avgP;
    return { ...L, kind, w, int: pct(w, ftp) };
  });
}

// ---------- 1) Seansın türü (birincil ve ikincil uyaran) ----------
const TYPES = {
  recovery: { name: 'Aktif toparlanma', zone: 'Z1' },
  endurance: { name: 'Aerobik dayanıklılık', zone: 'Z2' },
  tempo: { name: 'Tempo', zone: 'Z3' },
  sweetspot: { name: 'Sweet spot', zone: 'Z3–Z4' },
  threshold: { name: 'Eşik (FTP)', zone: 'Z4' },
  vo2: { name: 'VO2max', zone: 'Z5' },
  anaerobic: { name: 'Anaerobik kapasite', zone: 'Z6' },
  sprint: { name: 'Nöromüsküler / sprint', zone: 'Z7' },
};

function classify(rec, sum, L, inten) {
  const ftp = rec.ftp, n = inten.length;
  const t = (lo, hi) => inten.filter((w) => { const x = pct(w, ftp); return x >= lo && x < hi; }).length;
  const bouts = (lo, hi, minD, maxD) => L.filter((l) => l.int >= lo && l.int < hi && l.duration >= minD && l.duration <= maxD);
  const sumD = (a) => a.reduce((x, l) => x + l.duration, 0);
  const z2 = t(56, 76), z1 = t(0, 56);

  const found = [];
  const sprint = bouts(150, 999, 5, 30);
  const ana = bouts(120, 150, 20, 150);
  const vo2 = bouts(105, 121, 120, 480);
  const thr = bouts(95, 106, 360, 3600);
  const ss = bouts(88, 95, 480, 3600);
  const tempo = bouts(76, 88, 600, 7200);
  if (sprint.length >= 3) found.push({ k: 'sprint', bouts: sprint, time: sumD(sprint) });
  if (sumD(ana) >= 180) found.push({ k: 'anaerobic', bouts: ana, time: sumD(ana) });
  if (sumD(vo2) >= 480) found.push({ k: 'vo2', bouts: vo2, time: sumD(vo2) });
  if (sumD(thr) >= 900) found.push({ k: 'threshold', bouts: thr, time: sumD(thr) });
  if (sumD(ss) >= 1200) found.push({ k: 'sweetspot', bouts: ss, time: sumD(ss) });
  if (sumD(tempo) >= 1200) found.push({ k: 'tempo', bouts: tempo, time: sumD(tempo) });
  const endur = z2 >= 1800 || (z2 >= 1200 && z2 / n >= 0.5);

  let primary, secondary = null;
  if (found.length) {
    primary = found[0];
    if (endur && z2 >= 2400) secondary = { k: 'endurance', time: z2 };
    else if (found[1]) secondary = found[1];
  } else if (sum.if < 0.56 || (z1 / n > 0.6 && sum.if < 0.62)) primary = { k: 'recovery', time: n };
  else if (endur || sum.if < 0.8) primary = { k: 'endurance', time: z2 };
  else primary = { k: 'tempo', time: t(76, 88) };
  return { primary, secondary, z2, z1 };
}

// ---------- 2) Fizyolojik uyaran: türün mekanizması + bu seansın dozu ----------
function physiology(type, ctx) {
  const { rec, sum, cls, hrHigh, ftp } = ctx;
  const p = cls.primary, out = [];
  const minutes = (s) => Math.round(s / 60);
  switch (p.k) {
    case 'recovery':
      out.push(`Yoğunluk düşük (IF ${sum.if.toFixed(2)}). Bu seviyede kasta anlamlı bir adaptasyon sinyali oluşmaz; amaç kan akışını artırıp önceki yükün sindirilmesini kolaylaştırmak.`);
      out.push('Toparlanma seanslarının değeri "yapmamaktan iyi" olmasından değil, yorgunluk eklemeden hareket etmekten gelir. Burada watt\'ı yükseltme isteğine direnmek doğru olan.');
      break;
    case 'endurance':
      out.push(`${minutes(cls.z2)} dk Z2 (FTP'nin %56–75'i). Bu bölgede gücün büyük kısmını yavaş kasılan tip I lifler üretir; uzun süreli kasılma, hücre içi kalsiyum ve enerji dengesi sinyalleri (AMPK) üzerinden mitokondri üretimini yöneten PGC-1α yolunu uyarır.`);
      out.push('Haftalar içinde beklenen yapısal kazanımlar: kasta daha çok mitokondri, kas liflerini saran kılcal damar ağının yoğunlaşması ve aynı watt\'ta yağı daha fazla yakıt olarak kullanabilme. Sonuç; aynı güçte daha düşük nabız ve laktat, uzun sürüşlerde daha geç yorulma ("dayanıklılık").');
      out.push(cls.z2 >= 5400 ? 'Süre 90 dakikanın üzerinde: uyaran güçlü. Uzun Z2\'de sinyal süreyle birlikte artar, kısa Z2 seanslarına göre belirgin şekilde daha etkilidir.'
        : cls.z2 >= 3600 ? 'Süre 60–90 dk arasında: etkili bir aerobik doz. Uzun vadede haftada 1–2 kez 90 dk+ Z2, dayanıklılık için en güçlü uyaranlardan biri.'
          : 'Süre 60 dakikanın altında: aerobik tabana katkısı var ama Z2\'nin asıl gücü sürede. Mümkün olduğunda 60–90 dk\'ya uzatmak sinyali belirgin artırır.');
      break;
    case 'tempo':
      out.push(`${minutes(p.time)} dk tempo (FTP'nin %76–87'si). Z2'den bir kademe yukarıda; tip I liflerin yanında tip IIa lifler de devreye girer ve kas glikojeni belirgin hızla kullanılır.`);
      out.push('Kazanım: uzun süre sürdürülebilen gücün (kas dayanıklılığı) ve aerobik kapasitenin artması. Bedeli, Z2\'ye göre daha yüksek yorgunluk ve karbonhidrat ihtiyacı.');
      break;
    case 'sweetspot':
      out.push(`${minutes(p.time)} dk sweet spot (FTP'nin %88–94'ü), ${p.bouts.length} blok. Eşiğin hemen altında: yüksek aerobik iş, eşik çalışmasına göre daha az yorgunlukla.`);
      out.push('Bu bölgede laktat üretimi artar ama vücut hâlâ temizleyebilir; düzenli tekrarla kasın laktatı yakıt olarak kullanma ve taşıma kapasitesi (MCT taşıyıcıları) gelişir, FTP yukarı itilir.');
      out.push('Glikojen kullanımı yüksek: seansın yakıtının çoğu karbonhidrat. Haftada 2\'den fazla yapılırsa birikmiş yorgunluk kolayca oluşur.');
      break;
    case 'threshold':
      out.push(`${minutes(p.time)} dk eşik (FTP'nin %95–105'i), ${p.bouts.length} blok. Laktatın üretim ve temizlenme dengesinin sınırında çalıştın; bu, FTP'yi doğrudan hedefleyen uyaran.`);
      out.push('Beklenen adaptasyon: laktat temizleme ve tamponlama kapasitesinin artması, aynı watt\'ta daha düşük laktat ve nabız. Toplam eşik süresi seans başına 20–40 dk tipik bir etkili aralık.');
      break;
    case 'vo2': {
      const work = p.bouts.map((b) => fmtMin(b.duration)).slice(0, 1)[0];
      out.push(`${p.bouts.length} × ~${work} VO2max efor, toplam ${minutes(p.time)} dk FTP'nin %105–120'sinde. Bu yoğunlukta oksijen tüketimi her efor boyunca maksimuma doğru tırmanır.`);
      out.push('Asıl uyaran, VO2max\'a yakın geçirilen süre: kalbin bir atımda pompaladığı kanın (atım hacmi) artması ve tip IIa liflerin aerobik kapasitesinin gelişmesi. Literatürde seans başına 10 dk ve üzeri "VO2max\'a yakın süre" sık kullanılan bir hedef.');
      if (hrHigh != null) out.push(`Nabzın %90 maks. nabzın üzerinde ${minutes(hrHigh)} dk kaldı. Bu, merkezi uyaranın (kalp) gerçekten oluştuğunun iç göstergesi${hrHigh < 300 ? '; ancak süre kısa: efor başına nabzın hedefe yaklaşması 1–2 dk sürdüğü için 3 dk\'dan kısa eforlarda bu değer düşük çıkar' : ''}.`);
      break;
    }
    case 'anaerobic':
      out.push(`${p.bouts.length} kısa ve çok sert efor (FTP'nin %120–150'si), toplam ${minutes(p.time)} dk. Enerjinin önemli kısmı oksijensiz yoldan (glikoliz) gelir; kasta hızla asit birikir.`);
      out.push('Kazanım: kasın asit tamponlama kapasitesi, FTP üstünde harcanabilen enerji deposunun (W\') büyümesi ve hızlı lif devreye alımı. Yorgunluk maliyeti yüksek; toparlanması uzun sürer.');
      break;
    case 'sprint':
      out.push(`${p.bouts.length} sprint (FTP'nin %150+). Bu eforlar kas-sinir sistemini (nöromüsküler güç) ve fosfokreatin sistemini çalıştırır; aerobik kapasiteye etkisi sınırlıdır.`);
      break;
  }
  if (cls.secondary) {
    const s = cls.secondary;
    if (s.k === 'endurance') out.push(`İkincil uyaran: ${minutes(s.time)} dk Z2. Yüksek yoğunluk öncesindeki/sonrasındaki uzun Z2, aerobik tabanı ve yorgunken güç üretebilme (dayanıklılık) kapasitesini birlikte çalıştırır.`);
    else out.push(`İkincil uyaran: ${TYPES[s.k].name} (${minutes(s.time)} dk).`);
  }
  return out;
}

// ---------- 3) Enerji ve yakıt (tahmini) ----------
// kJ (mekanik iş) ≈ kcal (harcanan enerji): brüt verim ~%24 olduğunda 1 kJ iş ≈ 1 kcal.
// Karbonhidrat payı yoğunlukla artar (yaklaşık substrat eğrisi, kişiden kişiye değişir).
function choFraction(x) {
  if (x < 55) return 0.35;
  if (x < 75) return 0.5;
  if (x < 90) return 0.7;
  if (x < 105) return 0.85;
  return 0.95;
}
function energy(rec, sum) {
  const S = rec.samples, ftp = rec.ftp;
  let cho = 0, fat = 0;
  for (let i = 0; i < S.p.length; i++) {
    const p = S.p[i] || 0, kcal = p / 1000; // 1 sn'de p J iş; %24 verimle p/0,24 J ≈ p/1000 kcal
    const f = choFraction(pct(p, ftp));
    cho += (kcal * f) / 4.0; fat += (kcal * (1 - f)) / 9.0;
  }
  return { kcal: sum.kj, cho: Math.round(cho), fat: Math.round(fat) };
}

// ---------- 4) Uygulama kalitesi ----------
function execution(rec, L) {
  const S = rec.samples, out = {};
  // Hedefe uyum: ERG'li turlarda ilk 8 sn (geçiş) hariç, gücün hedefin ±%5'inde olduğu saniyeler
  let ok = 0, tot = 0;
  for (const l of L) {
    if (l.avgTarget == null) continue;
    for (let i = l.i0 + 8; i <= l.i1; i++) {
      if (S.tgt[i] == null || S.p[i] == null) continue;
      tot++;
      if (Math.abs(S.p[i] - S.tgt[i]) <= S.tgt[i] * 0.05) ok++;
    }
  }
  out.compliance = tot >= 60 ? Math.round((ok / tot) * 100) : null;

  // Interval tekrarları: kadans ve nabız tepe değerinin ilk → son tekrar değişimi
  const ons = L.filter((l) => l.kind === 'on' && l.duration >= 60);
  if (ons.length >= 3) {
    const peak = (l) => { let m = null; for (let i = l.i0; i <= l.i1; i++) if (S.hr[i] != null && (m == null || S.hr[i] > m)) m = S.hr[i]; return m; };
    const first = ons[0], last = ons[ons.length - 1];
    out.reps = {
      n: ons.length,
      cadFirst: first.avgCad, cadLast: last.avgCad,
      hrPeakFirst: peak(first), hrPeakLast: peak(last),
      pFirst: first.avgP, pLast: last.avgP,
    };
  }
  // Dinlenmede nabız düşüşü: eforun son nabzı → dinlenmenin 60. sn nabzı
  const drops = [];
  for (let k = 0; k < L.length - 1; k++) {
    const a = L[k], b = L[k + 1];
    if (a.kind !== 'on' || b.kind !== 'off' || b.duration < 60) continue;
    const h0 = S.hr[a.i1], h1 = S.hr[b.i0 + 59];
    if (h0 != null && h1 != null) drops.push(h0 - h1);
  }
  out.hrr = drops.length >= 2 ? Math.round(mean(drops)) : null;

  // Nabız-güç kayması (Pa:HR): ≥20 dk sabit/aralık turunun (yoksa Z2 ağırlıklı tüm sürüşün) ilk ve ikinci yarısı
  const steady = L.filter((l) => (l.kind === 'steady' || l.kind === 'range') && l.duration >= 1200).sort((x, y) => y.duration - x.duration)[0];
  const seg = steady ? [steady.i0 + 120, steady.i1] : null; // ilk 2 dk nabız oturma süresi
  if (seg && seg[1] - seg[0] >= 1080) {
    const mid = Math.floor((seg[0] + seg[1]) / 2);
    const ef = (a, b) => {
      const p = [], h = [];
      for (let i = a; i <= b; i++) { if (S.p[i] != null) p.push(S.p[i]); if (S.hr[i] != null) h.push(S.hr[i]); }
      return h.length > (b - a) * 0.7 ? mean(p) / mean(h) : null;
    };
    const e1 = ef(seg[0], mid), e2 = ef(mid + 1, seg[1]);
    if (e1 && e2) { out.decoupling = round(((e1 - e2) / e1) * 100, 1); out.decouplingLap = steady.label; out.decouplingMin = Math.round((seg[1] - seg[0]) / 60); }
  }
  // Kadans: iş sırasında ortalama, değişkenlik ve <70 rpm süresi
  const cads = [];
  let low = 0;
  for (let i = 0; i < S.cad.length; i++) {
    if (S.tgt[i] == null || !(S.cad[i] > 0)) continue;
    cads.push(S.cad[i]);
    if (S.cad[i] < 70) low++;
  }
  out.cad = cads.length >= 60 ? { avg: Math.round(mean(cads)), sd: round(sd(cads), 1), lowMin: Math.round(low / 60) } : null;
  return out;
}

// ---------- 5) İç / dış yük ----------
// Beklenen RPE (CR-10) yoğunluk faktöründen kabaca; seans RPE'si (Foster) = RPE × dakika
function expectedRpe(IF) {
  if (IF < 0.55) return 2;
  if (IF < 0.65) return 3;
  if (IF < 0.75) return 4;
  if (IF < 0.82) return 5;
  if (IF < 0.88) return 6;
  if (IF < 0.94) return 7;
  if (IF < 1.0) return 8;
  return 9;
}

// Saklanacak özet anahtarlar (karşılaştırma için)
export function keyMetrics(rec) {
  const sum = rec.summary, S = rec.samples;
  if (!sum || !S?.p?.length) return null;
  const hrs = S.hr.filter((v) => v != null);
  const L = workLaps(rec, sum.laps);
  const ex = execution(rec, L);
  const work = L.filter((l) => l.avgTarget != null && l.int >= 56);
  const workHr = work.length ? Math.round(mean(work.flatMap((l) => (l.avgHr != null ? [l.avgHr] : [])))) || null : null;
  const workP = work.length ? Math.round(mean(work.map((l) => l.avgP))) : null;
  return {
    ef: hrs.length > S.p.length * 0.6 ? round(sum.np / mean(hrs), 2) : null,
    decoupling: ex.decoupling ?? null,
    compliance: ex.compliance ?? null,
    hrr: ex.hrr ?? null,
    workHr, workP,
  };
}

// ---------- Ana analiz ----------
// prev: aynı antrenmanın önceki sürüşünün özeti (varsa) {startedAt, rpe, summary:{ana}}
export function analyze(rec, prev = null) {
  const sum = rec.summary, S = rec.samples, ftp = rec.ftp;
  if (!sum || sum.duration < 600) return { short: true };
  const L = workLaps(rec, sum.laps);
  const inten = intensitySeries(S);
  const cls = classify(rec, sum, L, inten);
  const hrValid = S.hr.filter((v) => v != null).length > S.p.length * 0.6;
  const hrHigh = hrValid ? S.hr.filter((v) => v != null && v >= rec.maxHr * 0.9).length : null;
  const ctx = { rec, sum, cls, hrHigh, ftp };
  const type = TYPES[cls.primary.k];
  const ex = execution(rec, L);
  const en = energy(rec, sum);
  const keys = keyMetrics(rec);

  // İç / dış yük
  const load = { tss: sum.tss, if: sum.if };
  if (rec.rpe) {
    load.srpe = Math.round(rec.rpe * (sum.duration / 60));
    // interval seanslarında algılanan efor ortalama yoğunluğun düşündürdüğünden yüksektir
    load.expected = Math.min(10, expectedRpe(sum.if) + (['vo2', 'anaerobic', 'sprint'].includes(cls.primary.k) ? 1 : 0));
    load.gap = rec.rpe - load.expected;
  }

  // Bulgular ve öneriler (en önemlisi önce)
  const tips = [];
  if (ex.cad && ex.cad.lowMin >= 3) tips.push(`İş bloklarında ${ex.cad.lowMin} dk kadans 70 rpm'nin altındaydı. ERG'de düşük kadans direnci artırır ve kası daha çok kuvvetle çalıştırır; laktat ve yorgunluk hızlanır. Eforlara girmeden 1–2 vites hafifletip 85–95 rpm'de kalmayı dene.`);
  if (ex.reps && ex.reps.cadFirst && ex.reps.cadLast && ex.reps.cadFirst - ex.reps.cadLast >= 6) tips.push(`Kadans ilk tekrardan sona ${ex.reps.cadFirst} → ${ex.reps.cadLast} rpm düştü. Bu, kas yorgunluğunun en erken işaretlerinden; watt aynı kalsa bile son tekrarlar daha "kuvvet ağırlıklı" yapıldı. Son tekrarlarda bilinçli olarak kadansı korumak, uyaranı hedeflenen sistemde tutar.`);
  if (ex.reps && ex.reps.hrPeakFirst && ex.reps.hrPeakLast && ex.reps.hrPeakLast - ex.reps.hrPeakFirst >= 8 && cls.primary.k !== 'vo2') tips.push(`Aynı watt'ta tepe nabız ilk tekrardan sona ${ex.reps.hrPeakLast - ex.reps.hrPeakFirst} atım arttı (kardiyak kayma). Eşik altı setlerde bu kadar artış; ısı, sıvı eksikliği ya da birikmiş yorgunluğa işaret edebilir. Fan, sıvı ve setten önceki 24 saatin karbonhidratına dikkat.`);
  if (ex.decoupling != null && ex.decoupling > 5) tips.push(`Nabız-güç kayması %${ex.decoupling} (${ex.decouplingMin} dk'lık "${ex.decouplingLap}" bloğunda). %5'in üstü, bloğun ikinci yarısında aynı watt için kalbin daha çok çalıştığını gösterir: aerobik dayanıklılık henüz bu süreye hazır değil ya da ısı/sıvı etkisi var. Çözüm genelde daha fazla Z2 hacmi ve sürüş sırasında saatte 500–750 ml sıvı.`);
  if (ex.hrr != null && ex.hrr < 15) tips.push(`Dinlenmelerin ilk dakikasında nabız ortalama sadece ${ex.hrr} atım düştü. Yorgunluk, yetersiz dinlenme süresi ya da ısı olabilir (bilekten yayın gecikmeli ölçtüğü için değeri biraz düşük gösterebilir).`);
  if (load.gap != null && load.gap >= 2) tips.push(`RPE ${rec.rpe}, bu yoğunluk için beklenen ~${load.expected}. İç yükün dış yükten belirgin yüksek olması; uyku, beslenme, stres, ısı ya da başlayan bir hastalığın erken işareti olabilir. Tekrarlarsa FTP mevcut formunun üstünde ayarlanmış olabilir. Hocana bu notla iletmeye değer.`);
  if (load.gap != null && load.gap <= -2 && sum.if >= 0.75) tips.push(`RPE ${rec.rpe}, bu yoğunluk için beklenen ~${load.expected}. Set beklenenden kolay geldi; FTP'n mevcut formunun altında kalmış olabilir. Bir FTP testi hedefleri daha isabetli yapar.`);
  if (ex.compliance != null && ex.compliance < 80) tips.push(`Gücün hedefin ±%5'inde kalma oranı %${ex.compliance}. ERG'de bu genelde kadansın sık değişmesinden ya da çok ağır vitesten kaynaklanır; sabit kadans ve orta vites, uyaranı daha temiz yapar.`);
  if (!tips.length) tips.push('Uygulama temiz: hedefe uyum, kadans ve nabız yanıtı beklenen sınırlarda. Bir sonraki adım, aynı seansı birkaç hafta sonra tekrarlayıp aynı watt\'taki nabzı karşılaştırmak.');

  // Toparlanma ve beslenme
  const kg = rec.weight || 75;
  const rec2 = [];
  const tssLabel = sum.tss < 50 ? 'Hafif' : sum.tss < 100 ? 'Orta' : sum.tss < 150 ? 'Yüksek' : 'Çok yüksek';
  rec2.push(sum.tss < 50 ? 'Yük hafif; toparlanma birkaç saat içinde büyük ölçüde tamamlanır.'
    : sum.tss < 100 ? 'Orta yük; ertesi gün normal antrenmana genelde engel değil.'
      : sum.tss < 150 ? 'Yüksek yük; tam toparlanma 24–36 saati bulabilir. Ertesi gün hafif bir gün iyi gider.'
        : 'Çok yüksek yük; 36–48 saat toparlanma gerekebilir. Uyku ve beslenme burada en etkili araç.');
  if (en.cho >= 100 || sum.if >= 0.8) rec2.push(`Glikojen yenileme: ilk 1–2 saatte ~${Math.round(kg * 1.0)} g karbonhidrat (≈1 g/kg) ve ~${Math.round(kg * 0.3)} g protein (≈0,3 g/kg). Ertesi gün yine yoğun bir seans varsa bu daha da önemli.`);
  else rec2.push(`Normal bir öğün yeterli; ~${Math.round(kg * 0.3)} g protein (≈0,3 g/kg) kas onarımını destekler.`);

  // Önceki aynı seansla karşılaştırma
  let cmp = null;
  const pa = prev?.summary?.ana;
  if (pa && keys) {
    cmp = { date: prev.startedAt, items: [] };
    if (pa.workHr && keys.workHr && pa.workP && keys.workP && Math.abs(pa.workP - keys.workP) <= 5) {
      const d = keys.workHr - pa.workHr;
      cmp.items.push(d <= -3 ? `Aynı watt'ta iş bloklarında ortalama nabız ${-d} atım daha düşük. Aerobik gelişimin en somut göstergelerinden biri 👏`
        : d >= 3 ? `Aynı watt'ta iş bloklarında ortalama nabız ${d} atım daha yüksek. Yorgunluk, ısı ya da uyku etkisi olabilir; tek seans karar için yeterli değil.`
          : 'Aynı watt\'ta nabız geçen seferle hemen hemen aynı.');
    }
    if (pa.ef && keys.ef) { const d = round(((keys.ef - pa.ef) / pa.ef) * 100, 1); if (Math.abs(d) >= 2) cmp.items.push(`Verimlilik faktörü (NP/nabız) %${d > 0 ? '+' : ''}${d}.`); }
    if (pa.decoupling != null && keys.decoupling != null) cmp.items.push(`Nabız-güç kayması %${pa.decoupling} → %${keys.decoupling}.`);
    if (prev.rpe && rec.rpe) cmp.items.push(`RPE ${prev.rpe} → ${rec.rpe}.`);
    if (!cmp.items.length) cmp = null;
  }

  // Ölçüm güvenilirliği notları
  const notes = [];
  if (!hrValid) notes.push('Nabız verisi eksik; nabza dayalı yorumlar yapılamadı.');
  else notes.push('Nabız bilekten (optik) yayınla geliyorsa göğüs bandına göre 5–15 sn gecikmeli ve kısa eforlarda daha az isabetlidir; nabız tabanlı değerler yaklaşık okunmalı.');
  notes.push('Enerji ve yakıt değerleri tahmindir (brüt verim ve yoğunluğa göre substrat kullanımı varsayımıyla).');

  const secondaryName = cls.secondary ? (cls.secondary.k === 'endurance' ? 'Z2 hacmi' : TYPES[cls.secondary.k].name) : null;
  return { type, cls, secondaryName, physiology: physiology(type, ctx), energy: en, exec: ex, load: { ...load, label: tssLabel }, tips: tips.slice(0, 4), recovery: rec2, cmp, notes, keys };
}

export const RPE_DESC = {
  1: 'Çok çok hafif — neredeyse dinlenme',
  2: 'Hafif — rahat konuşabilirsin',
  3: 'Orta — rahat, ama efor hissediliyor',
  4: 'Biraz zor — cümleler kısalıyor',
  5: 'Zor — konuşmak güç',
  6: 'Zor+',
  7: 'Çok zor — sadece birkaç kelime',
  8: 'Çok zor+',
  9: 'Neredeyse maksimal',
  10: 'Maksimal — daha fazlası yok',
};
export const FEELS = [
  [1, 'Çok güçlü'], [2, 'İyi'], [3, 'Normal'], [4, 'Yorgun'], [5, 'Çok yorgun'],
];
