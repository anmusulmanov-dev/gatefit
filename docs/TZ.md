# Gatefit: Texnik topshiriq (Claude Code uchun)

Versiya: 2026-11-11. Belgi: **M** = MVP, **1** = v1, **2** = v2. Hozirgi ish doirasi: 0-bosqich va MVP. v1 va v2 talablari kontekst uchun berilgan, ularni yozma, lekin arxitekturada joy qoldir.

## 1. Maqsad va qamrov

Zal egasi oylik obuna to'laydi va brauzer yoki telefon orqali ishlaydi.

Maqsadlar:
- Zalning kundalik ishi: a'zolar, abonementlar, kirish nazorati, to'lovlar, jadval, xodimlar, hisobotlar.
- Istalgan mamlakatda ishlash: ko'p til, ko'p valyuta, vaqt mintaqalari, mahalliy to'lov va soliq qoidalari.
- Bitta zaldan 100+ filialli tarmoqqacha.
- Yangi zal 30 daqiqada, dasturchi ishtirokisiz ishga tushadi.

Qamrovga kiradi: web boshqaruv paneli, a'zo PWA, backend API, fon vazifalari, integratsiyalar, super-admin paneli, zaldagi qurilmalar uchun mahalliy agent (v1).

Qamrovga kirmaydi: to'liq buxgalteriya, ish haqi hisoblash, o'z turniket qurilmasi, onlayn video-mashg'ulotlar.

## 2. Rollar

Uch daraja: platforma, tashkilot, filial. Huquqlar ruxsatlar (permissions) to'plami; tashkilot o'z rollarini yarata oladi. Quyidagilar standart rollar.

| Rol | Daraja | Asosiy huquqlar |
| --- | --- | --- |
| super_admin | Platforma | Tashkilotlar, tariflar, obunalar, tizim sozlamalari, mijoz hisobiga vaqtincha kirish (audit bilan) |
| owner | Tashkilot | Barcha filiallar, moliya, xodimlar, sozlamalar, obuna |
| manager | Filial | Filial a'zolari, jadval, smenalar, filial hisobotlari |
| receptionist | Filial | A'zo qo'shish, abonement sotish, to'lov qabul qilish, kirishni qayd etish |
| trainer | Filial | O'z jadvali, o'z mijozlari, dasturlar, o'z komissiyasi |
| accountant | Tashkilot | To'lovlar, qaytarishlar, moliyaviy hisobotlar, eksport |
| member | Mijoz | O'z profili, abonement, QR, yozilish, to'lov tarixi |
| lead | Mijoz | Sinov tashrifiga yozilish, onlayn sotib olish |

## 3. Funksional talablar

### 3.1. A'zolar
- F-1.1 (M) A'zo kartasi: ism, telefon, tug'ilgan sana, jins, foto, favqulodda aloqa, izohlar.
- F-1.2 (M) Telefon bo'yicha qidiruv va takrorlanishni aniqlash.
- F-1.3 (M) Holat: active, frozen, expired, debtor, blocked.
- F-1.4 (M) Excel/CSV import va eksport.
- F-1.4.1 (M) Amaldagi abonementlarni ko'chirish (Excel/CSV): har qatorda telefon, tarif nomi, boshlanish va tugash sanasi; ixtiyoriy qolgan tashriflar, qarz, to'lov muddati, filial. Sanalar fayldan olinadi, sotuv va tushum yozilmaydi; qarz bo'lsa ochiq hisob ochiladi. A'zoda shu kunlarga boshqa abonement bo'lsa, qator o'tkazib yuboriladi. Kirish yoki to'lov bo'lmaguncha butun importni bekor qilish mumkin. Joriy etildi (2026-11-27, `docs/ADR/0014-membership-import.md`).
- F-1.5 (1) Oila va korporativ guruhlar: bitta to'lovchi, bir nechta a'zo.
- F-1.6 (1) Elektron shartnoma va rozilik hujjatlari.
- F-1.7 (1) Tana o'lchovlari va maqsadlar tarixi.
- F-1.8 (2) Hujjatlar (tibbiy ma'lumotnoma) va amal qilish muddati.

### 3.2. Abonementlar va tariflar
- F-2.1 (M) Tarif turlari: muddatli (kun, oy, yil), tashriflar soni bo'yicha, bir martalik, sinov.
- F-2.1.1 (M) Kalendar oyi bo'yicha tarif. Tarifda muddat hisobi tanlanadi: "sotilgan kundan" (avvalgidek) yoki "kalendar oyi". Kalendar oyi tarifi (muddatli yoki tashriflar bo'yicha, 1–12 oy) qaysi kuni sotilmasin oyning oxirgi kunida tugaydi. Birinchi oy qolgan kunlar ulushiga qarab hisoblanadi: narx = tarif narxi × (birinchi oyning qolgan kunlari + keyingi to'liq oylar) / barcha oylar, 1000 so'mgacha yaxlitlanadi (boshqa valyutada 1 birlikkacha); tashriflar ham shu ulushda, eng kamida 1. 1-sanada sotilsa to'liq narx. Oyning oxirgi 10 kunida sotish oynasi ogohlantiradi va abonementni keyingi oyning 1-sanasidan boshlashni taklif qiladi. Eski tariflar "sotilgan kundan" bo'lib qoladi. Joriy etildi (2026-11-29, `docs/ADR/0016-calendar-month-plans.md`).
- F-2.2 (M) Cheklovlar: kirish vaqti oralig'i, hafta kunlari, kuniga tashriflar soni, filiallar ro'yxati.
- F-2.2.1 (M) Haftalik tashrif limiti: tarifda "Haftasiga tashriflar" (masalan, 12 kunlik — 3, 16 kunlik — 4, 20 kunlik — 5). Hafta dushanbadan yakshanbagacha, filial vaqti bo'yicha; kunlar ketma-ket bo'lsa ham limitdan oshib kirilmaydi (rad sababi `weekly_limit`). Oflayn qabulxona ham hisoblaydi: nusxada shu haftadagi kirishlar soni bor. Qo'lda kiritish xodim qarori bilan o'tadi, qoida nima degani auditga yoziladi. Joriy etildi (2026-11-30).
- F-2.3 (M) Muddat tugashini avtomatik hisoblash va holatni o'zgartirish.
- F-2.4 (M) Muzlatish: qo'lda va a'zo so'rovi bilan, limit va narx bilan.
- F-2.5 (1) Avtomatik uzaytirish va bekor qilish qoidalari.
- F-2.6 (1) Chegirmalar, promokodlar, aksiyalar, tavsiya bonusi.
- F-2.7 (1) Tarifni almashtirish va qoldiqni qayta hisoblash.
- F-2.8 (1) Qo'shimcha xizmatlar: shaxsiy mashg'ulot paketi, shkaf, sochiq.
- F-2.9 (2) Tarmoq abonementi va mehmon tashrifi.

### 3.3. Kirish nazorati
- F-3.1 (M) Shaxsiy QR: a'zo telefonida, har 30 soniyada yangilanadi (TOTP uslubida imzolangan token).
- F-3.2 (M) Qabulxona ekrani: a'zo fotosi, abonement holati, qolgan kun yoki tashrif, ruxsat yoki rad sababi.
- F-3.3 (M) Kirish va chiqish jurnali, zalda hozir nechta odam bor.
- F-3.3.1 (M) "Hozir zalda" ro'yxati (bosh sahifa va qabulxona): bugun kirgan va chiqmagan a'zolar, kirgan vaqti va ochiq hisobidagi summa bilan; "Chiqish" va "Narsa yozish" tugmalari. Ro'yxat va zaldagilar soni filial vaqti bo'yicha yarim tunda nolga tushadi (avval: oxirgi 3 soat). Joriy etildi (2026-11-30).
- F-3.3.2 (M) Davomat jadvali (bosh sahifa, `access.read`): filial va oy bo'yicha a'zolar x kunlar. Kelgan kuni yashil ✓, o'z mashg'ulot kunidan boshqa kuni kelgan bo'lsa sariq ✓, kelishi kerak bo'lgan o'tgan kuni kelmagan bo'lsa qizil ✗ (mashg'ulot kunlari bo'lmasa har kun kutiladi). Filtr: Hammasi, Ertalabkilar (kirish soatlari 17:00 gacha), mashg'ulot kunlari guruhlari (masalan, Du–Ch–Ju, Se–Pa–Sh). Tarifda "Mashg'ulot kunlari" faqat belgi: kirishni to'smaydi, sotishda abonementga nusxalanadi. Joriy etildi (2026-11-30).
- F-3.4 (M) Qo'lda kiritish (telefon yoki ism) va sababi.
- F-3.5 (1) Turniket, eshik qulfi, RFID bilaguzuk va karta (mahalliy agent orqali).
- F-3.6 (1) Oflayn rejim: agent oxirgi ruxsatlar ro'yxati bilan ishlaydi va keyin sinxronlaydi.
- F-3.7 (2) Yuzni tanish (alohida rozilik bilan).
- F-3.8 (2) Anti-passback.

### 3.4. To'lovlar va moliya
- F-4.1 (M) To'lov: naqd, karta terminali, o'tkazma; qisman to'lov va qarz.
- F-4.1.1 (M) Bitta to'lovni bir necha usulda qabul qilish: naqd, karta terminali va kartaga o'tkazma, har biri bittadan, o'z summasi bilan (abonement sotish, do'kon, hisobni to'lash). Qismlar birga yoziladi yoki birortasi ham yozilmaydi; jami qarzdan oshmaydi. Chekda har bir usul va jami ko'rinadi; kassa smenasi faqat naqd qismini hisoblaydi. Joriy etildi (2026-11-30).
- F-4.2 (M) Chek yoki kvitansiya (chop etish, SMS yoki Telegram).
- F-4.3 (M) Qaytarish va bekor qilish, sababi va mas'uli bilan.
- F-4.4 (M) Kassa smenasi: ochish, yopish, naqd qoldiq.
- F-4.5 (1) Onlayn to'lov va takroriy yechib olish.
- F-4.6 (1) Muvaffaqiyatsiz to'lovni qayta urinish va eslatma.
- F-4.7 (1) Hisob-fakturalar, soliq stavkalari mamlakat bo'yicha.
- F-4.8 (1) Do'kon: mahsulotlar, sotuv va kirim birliklari (dona, gramm, ml; porsiya, qadoq), filial bo'yicha qoldiq, kirim tannarx bilan, sotuv a'zoga yoki begona xaridorga, qaytarish, hisobdan chiqarish, inventarizatsiya, o'rtacha tannarx va foyda hisoboti, qabulxonadan tezkor sotuv. Mahsulot qarzi a'zoni qarzdor qilmaydi (zalga kirishni to'smaydi); begona xaridor to'liq to'laydi. Qoldiqdan ko'p sotib bo'lmaydi. Joriy etildi (2026-11-27, `docs/ADR/0013-shop.md`).
- F-4.8.1 (M) Ochiq hisob: a'zo zalda olgan narsalar to'lovsiz uning hisobiga yoziladi ("Hisobiga yozish"). Chiqishda olingan narsalar va jami ko'rsatiladi: bir necha usulda to'lash (eng eski sotuvdan boshlab taqsimlanadi, bitta chek) yoki qarzga qoldirib chiqarish. Joriy etildi (2026-11-30).
- F-4.9 (2) Buxgalteriya tizimlariga eksport.

### 3.5. Jadval va guruh mashg'ulotlari
- F-5.1 (1) Jadval: xona, murabbiy, sig'im, takrorlanish qoidasi.
- F-5.2 (1) A'zo ilovadan yoziladi; navbat ro'yxati; bekor qilish muddati va jarima.
- F-5.3 (1) Kelgan va kelmaganlarni belgilash.
- F-5.4 (1) Shaxsiy mashg'ulotlar: bo'sh vaqtlar, bron, paketdan yechish.
- F-5.5 (2) Resurslarni bron qilish.

### 3.6. Murabbiylar va xodimlar
- F-6.1 (M) Xodim kartasi, roli, filiali.
- F-6.2 (1) Smena jadvali va ish vaqti.
- F-6.3 (1) Komissiya va oylik hisobot.
- F-6.4 (1) Mashg'ulot dasturlari va mashqlar kutubxonasi.
- F-6.5 (2) Ovqatlanish rejasi va chat.

### 3.7. CRM va marketing
- F-7.1 (1) Lidlar voronkasi.
- F-7.2 (1) Avtomatik xabarlar: muddat tugashiga 7, 3, 1 kun; tug'ilgan kun; 14 kun kelmaganlar.
- F-7.3 (1) Kanallar: SMS, Telegram, WhatsApp, email, push.
- F-7.4 (1) Segmentlar bo'yicha ommaviy xabar.
- F-7.5 (2) Sadoqat ballari va tavsiya dasturi.
- F-7.6 (2) Saytga joylanadigan vidjet.

### 3.8. Hisobotlar
- F-8.1 (M) Kunlik xulosa: tushum, yangi a'zolar, tashriflar, muddati tugayotganlar.
- F-8.1.1 (M) Oy xulosasi (bosh sahifada, filial va oy bo'yicha): sof tushum va to'lov usullari, tariflar bo'yicha sotilgan abonementlar (soni va summasi), tashriflar, shu oyda tugagan abonementlardan nechtasi yangilangani va yangilamaganlar ro'yxati (telefoni bilan). Joriy etildi (2026-11-29).
- F-8.1.2 (M) Kunlik davomat ("Hisobotlar" sahifasi, `reports.daily`, filial va kun bo'yicha): hozir zalda; kelganlar; mashg'ulot kunlari bo'yicha bugun kelishi kerak bo'lganlar va ulardan kelganlari; kelmaganlar ro'yxati (telefoni bilan, muzlatilganlar hisobga olinmaydi); o'z kunidan boshqa kuni kelganlar va filial abonementisiz kelganlar; mashg'ulot kunlari guruhlari (ertalabkilar alohida) va tariflar bo'yicha "keldi / jami"; soatlar bo'yicha kirishlar; 14 kundan beri kelmaganlar (oxirgi kelgan kuni bilan). "Grafik" — tarifdagi mashg'ulot kunlari va kirish soatlari. Joriy etildi (2026-12-09).
- F-8.2 (1) MRR, o'rtacha chek, qarzlar, to'lov usullari.
- F-8.2.1 (1) Tarif, kassa va qarz hisobotlari ("Hisobotlar" sahifasi, `reports.financial`, `reports_extended` moduli): tariflar bo'yicha bugungi faol va muzlatilganlar, 7 kunda tugaydiganlar, davrda sotilganlar (soni, summasi) va tashriflar; kassa: davrdagi tushum usullar, maqsad (abonement, muzlatish, do'kon, boshqa) va xodimlar bo'yicha, qaytarishlar, to'langan hisoblar va o'rtacha chek, smenalar (kutilgan, sanalgan, farq); qarzlar: abonement va do'kon qarzi alohida, kechikish bo'yicha (muddati kelmagan, 0–7, 8–30, 31–60, 60+ kun), qarzdorlar (eng ko'p kechikkan birinchi, telefoni bilan) va 7 kunda muddati keladiganlar. Joriy etildi (2026-12-09).
- F-8.2.2 (1) Egasi uchun Telegram bot (`reports_extended` moduli): xodim panelda (Sozlamalar → Telegram) bir martalik havola bilan o'z chatini ulaydi; bot uning ruxsatlari bilan davomat, tariflar, kassa (bugun va shu oy) va qarzlar hisobotini alohida yoki hammasini birdaniga yuboradi, filialni tanlash mumkin; ixtiyoriy kunlik xulosa tanlangan soatda (filial vaqti bilan). Uzish: paneldan yoki `/stop`. Joriy etildi (2026-12-09, `docs/ADR/0017-telegram-bot.md`).
- F-8.3 (1) Churn, saqlanish, faollik, gavjum soatlar.
- F-8.4 (1) Xodimlar: sotuv, komissiya.
- F-8.5 (1) Filiallarni solishtirish, Excel/PDF eksport.
- F-8.6 (2) Ketish xavfini oldindan aniqlash.

### 3.9. A'zo ilovasi
- F-9.1 (M) PWA: kirish (telefon va SMS-kod), QR, abonement holati, to'lov tarixi.
- F-9.1.1 (M) Qabulxona kodi: SMS bo'lmasa xodim a'zo kartasida bir martalik kirish kodini oladi (15 daqiqa, oldingi kodlarni bekor qiladi, auditga yoziladi) va a'zoga aytadi; a'zo ilovada «Kodni qabulxonadan oldim» orqali kiradi. Joriy etildi (2026-11-28, `docs/ADR/0015-member-desk-code.md`).
- F-9.2 (1) Yozilish, uzaytirish va sotib olish, muzlatish so'rovi.
- F-9.3 (1) Push-xabarnomalar.
- F-9.4 (2) Native ilova, dasturlar, white-label.
- F-9.5 (1) A'zolar uchun Telegram bot (`member_telegram` moduli, Standard): a'zo botga Telegram tasdiqlagan o'z raqamini yuborib ulanadi; abonementi (holati, muddati, qolgan kunlar va tashriflar, bu haftadagi limit, mashg'ulot va kirish kunlari, kirish vaqti), tashriflari (shu oy, shu hafta, oxirgilari), to'lovlari va qarzi, do'kondagi xaridlarini (mahsulotlari bilan) alohida yoki birdaniga ko'radi; bir necha zalda bo'lsa zalni almashtiradi; `/stop` bilan uziladi. Joriy etildi (2026-12-09, `docs/ADR/0018-member-telegram-bot.md`). QR kod: "QR kodim" tugmasi a'zo ilovasini Telegram ichida (Mini App) ochadi va a'zo avtomatik kiradi; bot ulangan a'zoning kirish kodi SMS o'rniga Telegram'ga keladi (2026-12-09). Abonement tugash eslatmasi va to'lov cheki bot ulangan a'zoga Telegram'ga, qolganlarga (yoki Telegram yetkaza olmasa) SMS bilan boradi (2026-12-09).

### 3.10. Platforma boshqaruvi
- F-10.1 (M) Tashkilot yaratish, bloklash, sinov muddati.
- F-10.2 (M) Tarif rejalari va limitlar (a'zolar soni, filiallar soni, modullar).
- F-10.6 (M) Tashkilot interfeys mavzusini tanlaydi (to'rt tayyor mavzu, xodimlar paneli va a'zo ilovasi uchun umumiy); yorug' yoki qorong'i rejimni har foydalanuvchi o'zi tanlaydi.
- F-10.7 (M) Zal logosi: ega PNG, JPG yoki WebP (2 MB, 4096 px gacha) yuklaydi; panel sarlavhasi, kirish sahifalari, a'zo ilovasi va brauzer belgisida ko'rinadi. To'liq white-label (F-9.4) v2 da qoladi.
- F-10.3 (1) Obuna uchun avtomatik hisob-kitob; to'lanmasa cheklash, keyin bloklash.
- F-10.4 (1) O'z-o'zidan ro'yxatdan o'tish va sozlash ustasi.
- F-10.5 (1) Tizim holati va foydalanish statistikasi.

## 4. Nofunksional talablar

| Yo'nalish | Talab |
| --- | --- |
| Tezlik | API p95 < 300 ms; QR tekshiruvi < 500 ms; sahifa < 2 s |
| Ishonchlilik | 99,5% (MVP), 99,9% (v2) |
| Zaxira nusxa | Har kuni to'liq va PITR; 30 kun; boshqa joyda (tashqi S3); tiklash har chorakda sinaladi |
| Tiklanish | RPO 15 daqiqa, RTO 4 soat |
| Masshtab | 1 000 tashkilot, 1 mln a'zo, soatiga 50 000 kirish |
| Oflayn | Qabulxona paneli internet uzilganda kirishni tekshira oladi (MVP: 10 daqiqa, v1: 24 soat agent bilan) |
| Tillar | uz, ru, en; tarjimalar alohida fayllarda; RTL ga tayyor |
| Mahalliylashtirish | Valyuta, sana va son formati, vaqt mintaqasi, hafta boshi har filial uchun |
| Brauzerlar | Chrome, Safari, Edge, Firefox oxirgi 2 versiya; 360 px dan |
| Qulaylik | WCAG 2.1 AA; qabulxona amallari klaviatura bilan |
| Kuzatuv | Markazlashgan loglar, metrikalar, Sentry, ogohlantirishlar |
| Kod sifati | Biznes mantiqida 70%+ test qamrovi; CI da lint, typecheck, test |

## 5. Arxitektura

Modulli monolit. Web panel, a'zo PWA va agent faqat API bilan gaplashadi; baza, navbat va fayllarga faqat API kiradi.

### 5.1. Ko'p mijozlilik
- Bitta baza, umumiy sxema, har biznes jadvalida `organization_id`.
- PostgreSQL RLS: `USING (organization_id = current_setting('app.current_org')::uuid)`.
- Ilova bazaga RLS ga bo'ysunadigan rol bilan ulanadi (superuser emas, `BYPASSRLS` yo'q). Migratsiya va `platform` moduli uchun alohida rol.
- Tashkilot JWT dan va subdomendan (`<slug>.gatefit.uz`) aniqlanadi; ikkalasi mos kelishi shart.
- Har so'rov tranzaksiyada: `SELECT set_config('app.current_org', $1, true)`.

### 5.2. Backend modullari
- `auth`: kirish, tokenlar, rollar, ruxsatlar
- `tenancy`: tashkilotlar, filiallar, sozlamalar
- `members`: a'zolar, import va eksport
- `plans`: tariflar, abonementlar, muzlatish
- `access`: QR, kirish jurnali, qurilmalar, agentlar
- `billing`: to'lovlar, hisob-fakturalar, kassa, provayder adapterlari
- `schedule` (v1), `staff`, `crm` (v1)
- `notifications`: shablonlar, kanallar, navbat
- `reports`: agregatlar, eksport
- `platform`: super-admin, SaaS tariflari, limitlar

### 5.3. Fon vazifalari
- Har soatda: muddati tugagan abonementlar holati (filial vaqt mintaqasi bo'yicha).
- Har kuni: eslatmalar, hisobot agregatlari.
- Hodisa bo'yicha: xabar yuborish, chek, eksport fayllari.
- Barcha vazifalar idempotent.

### 5.4. Muhitlar
- dev, staging, production. Boshlanishda bitta o'z serverimiz (Docker Compose, Caddy).
- CI: lint, typecheck, test, build. Staging ga avtomatik, production ga qo'lda tasdiq bilan.
- Migratsiyalar orqaga mos.

## 6. Ma'lumotlar modeli

Barcha biznes jadvallarida: `id` (UUID v7), `organization_id`, `created_at`, `updated_at`, `deleted_at`. Jadval va ustun nomlari snake_case.

| Jadval | Asosiy maydonlar | Bog'lanish | Bosqich |
| --- | --- | --- | --- |
| organizations | name, slug, country, currency, locale, status, saas_plan_id, trial_ends_at | — | M |
| locations | name, address, timezone, working_hours | organization | M |
| users | phone (E.164), email | — | M |
| staff | first_name, last_name, position, status, password_hash, totp_secret, must_change_password | user, organization, role, locations (M:N) | M |
| roles, role_permissions | name, permissions | organization | M |
| members | first_name, last_name, phone, birth_date, gender, photo_key, status, blocked_reason, source, notes, emergency_contact_name, emergency_contact_phone | organization, user?, home_location | M |
| member_imports | file_key, file_name, status, headers, mapping, total_rows, valid_rows, errors, created_count, skipped_count | organization, home_location?, members | M |
| membership_imports | file_key, file_name, status, staff_id, location_ids, headers, mapping, total_rows, valid_rows, debt_minor, errors, created_count, skipped_count, reverted_at, revert_reason | organization, memberships (import_id, import_row) | M |
| plans | name, description, type (duration, visits, single, trial), duration_value, duration_unit (day, month, year), visit_limit, price_minor, currency, restrictions (JSONB: time_windows, weekdays, daily_visit_limit, location_ids), freeze_max_days, freeze_max_times, freeze_min_days, freeze_fee_minor, is_active | organization | M |
| memberships | tarif shartlari nusxasi (plan_name, plan_type, visit_limit, price_minor, currency, restrictions, freeze_*), starts_on, ends_on, starts_at, ends_at, visits_left, status (scheduled, active, frozen, expired, cancelled), status_changes_at, auto_renew, sold_by, cancelled_at, cancel_reason | member, plan, location (sotilgan filial) | M |
| membership_freezes | starts_on, ends_on, starts_at, ends_at, days, reason, source (staff, member_request), fee_minor, currency, ended_early_at, cancelled_at | membership | M |
| check_ins | at, direction, method, result, deny_reason | member, location, device?, staff? | M |
| invoices, invoice_items | number (tashkilot va yil bo'yicha), total_minor, paid_minor, currency, status (open, partially_paid, paid, void), due_on, due_at, void_reason; qatorlar: kind (membership, freeze_fee, other), quantity, unit_minor, total_minor, membership_id | member, location | M |
| payments | amount_minor, currency, method (cash, card_terminal, transfer; online — v1), provider, external_id, status; faqat qo'shiladi | invoice, member, location, cash_shift? | M |
| refunds | amount_minor, currency, method, reason; faqat qo'shiladi | payment, invoice, cash_shift? | M |
| cash_shifts | status, opened_at, closed_at, opening_minor, counted_minor, expected_minor, difference_minor, note; filialda bitta ochiq | location | M |
| idempotency_keys | key, request_hash, status_code, response | organization | M |
| otp_codes, sessions | code_hash, expires_at, attempts; refresh_token_hash, user_agent | user | M |
| notification_templates, notifications | channel, body, status, sent_at | organization, member | M |
| consents | type, version, at, ip | member yoki organization | M |
| audit_logs | actor, action, entity, before, after, ip, at | organization | M |
| saas_plans | name, limits (JSONB), modules (JSONB), price_minor, currency | — | M |
| saas_subscriptions, saas_invoices | period, status | organization | M (qo'lda), 1 (avtomatik) |
| platform_admins, platform_sessions | phone, name, password_hash, totp_secret, status; token_hash, expires_at | — (platforma, tashkilotga tegishli emas) | M |
| devices, agents | type, model, status, last_seen_at | location | 1 |
| products, product_units, stock_levels, stock_movements | name, category, barcode, base_unit (piece, gram, ml), low_stock_threshold, ikpu_code, vat_rate_bp; birlik: name, base_quantity, price_minor; qoldiq: on_hand, value_minor; harakat: kind (receipt, sale, return, write_off, count_adjust), quantity_delta, value_delta_minor, revenue_minor, faqat qo'shiladi | organization, location, invoice_item? | 1 |
| classes, class_sessions, bookings | — | — | 1 |
| pt_packages, pt_sessions | — | — | 1 |
| leads | name, phone, source, stage, next_contact_at | organization, staff | 1 |

Qoidalar:
- Bitta a'zoda bir nechta faol abonement bo'lishi mumkin; kirishda ustuvorlik: avval muddati ertaroq tugaydigani.
- Abonement sanalari sotilgan filialning vaqt mintaqasida; tarif shartlari sotilganda nusxalanadi, tarif keyin o'zgarsa sotilgan abonement o'zgarmaydi. Muzlatish tugash sanasini suradi (`docs/ADR/0008-memberships.md`).
- `check_ins` va `audit_logs` faqat qo'shiladi; oy bo'yicha partition.
- Telefon tashkilot ichida yagona (arxivlangan a'zo ham telefonini saqlaydi: qaytgan a'zo tiklanadi). A'zo holati `inactive` (abonement yo'q) bilan boshlanadi.
- Filialga bog'langan rol faqat o'z filiallari a'zolarini ko'radi; owner va accountant butun tashkilotni (`docs/ADR/0006-member-visibility.md`).
- Xodimning paroli va TOTP si `staff` da, ya'ni har tashkilot uchun alohida (`docs/ADR/0003-staff-credentials.md`).
- To'lov yozuvlari o'chirilmaydi.
- Do'kon sotuvi `invoices.kind = shop` hisobi; begona xaridorda `member_id` bo'sh. Qaytarilgan mahsulot narxi `credited_minor` ga yoziladi: qarz = total − credited − paid.

## 7. API

- `/api/v1/...`, JSON, OpenAPI avtomatik.
- Xodimlar: telefon va parol (+ TOTP majburiy, agar rolda `organization.update`, `staff.manage`, `roles.manage`, `payments.refund`, `reports.financial` yoki `audit.read` ruxsatlaridan biri bo'lsa; standart rollardan bular owner va accountant, rol nomi ahamiyatsiz). A'zolar: telefon va SMS-kod yoki qabulxonada berilgan bir martalik kod (F-9.1.1).
- Access token JWT 15 daqiqa, refresh token aylanadigan (rotation), httpOnly cookie.
- Agent va integratsiyalar: API kalitlari (v1).
- Xato formati: `{ code, message, details }`.
- Ro'yxatlar: `?cursor=&limit=&sort=&filter[...]`.
- Tezlik cheklovi IP va foydalanuvchi bo'yicha; OTP va login alohida qattiqroq.

| Guruh | Endpoint | Bosqich |
| --- | --- | --- |
| Auth | POST /auth/login, /auth/otp/request, /auth/otp/verify, /auth/refresh, /auth/logout, /auth/logout-all, /auth/totp/setup, /auth/totp/confirm, /auth/password/set, /auth/password/change | M |
| Tashkilot | GET/PATCH /organization, GET/POST/PATCH /locations | M |
| Xodimlar | GET/POST/PATCH /staff, POST /staff/{id}/reset-password, POST /staff/{id}/reset-totp, GET/POST/PATCH /roles | M |
| A'zolar | GET/POST /members, GET /members/duplicates, GET/PATCH /members/{id}, POST /members/{id}/block, /unblock, /archive, /restore, PUT/DELETE /members/{id}/photo, POST /members/imports, GET /members/imports/{id}, POST /members/imports/{id}/validate, /commit, GET /members/imports/template, GET /members/export; GET /files/{token} (imzolangan havola) | M |
| Abonement importi | GET/POST /membership-imports, GET /membership-imports/template, GET /membership-imports/{id}, POST /membership-imports/{id}/validate, /commit, /revert | M |
| Tariflar | GET/POST /plans, GET/PATCH /plans/{id} | M |
| Abonementlar | GET/POST /members/{id}/memberships, GET /memberships/{id}, POST /memberships/{id}/freeze, /unfreeze, /cancel | M |
| Xabarlar | GET /notification-templates, PUT /notification-templates/{key}/{locale}, GET /notifications?memberId= | M |
| Hisobotlar | GET /reports/daily?locationId=&date= | M |
| A'zo ilovasi | GET /me/member, GET /me/memberships, GET /me/payments (faqat a'zo sessiyasi, o'z ma'lumoti) | M |
| Kirish | GET /me/qr, POST /access/verify, POST /access/manual, POST /access/exit, GET /check-ins, GET /locations/{id}/occupancy, GET /access/events (SSE), GET /access/offline, POST /access/sync | M |
| To'lovlar | GET/POST /invoices, GET /invoices/{id}, POST /invoices/{id}/payments, /void, GET /payments, GET /payments/{id}, POST /payments/{id}/refund, GET /payments/{id}/receipt, POST /payments/{id}/receipt/sms; abonement sotish to'lov bilan (`POST /members/{id}/memberships`) | M |
| Kassa | POST /cash-shifts/open, POST /cash-shifts/{id}/close, GET /cash-shifts/current?locationId=, GET /cash-shifts, GET /cash-shifts/{id} | M |
| Do'kon | GET/POST /shop/products, GET/PATCH /shop/products/{id}, GET /shop/stock/movements, POST /shop/stock/receipts, /shop/stock/write-offs, /shop/stock/counts, GET/POST /shop/sales, GET /shop/sales/{id}, POST /shop/sales/{id}/returns, GET /shop/reports/summary | 1 |
| Hisobotlar | GET /reports/daily | M |
| A'zo | GET /me, GET /me/memberships, GET /me/payments | M |
| Platforma | POST /platform/auth/login, /platform/auth/totp/setup, /platform/auth/totp/confirm, /platform/auth/logout, GET /platform/me; GET/POST /platform/organizations, GET/PATCH /platform/organizations/{id}, POST /platform/organizations/{id}/staff/{staffId}/reset-password, .../reset-totp; GET/POST /platform/saas-plans, PATCH /platform/saas-plans/{id} | M |
| Jadval, CRM, Agent, Webhooks | TZ ning v1 qismida | 1 |

`POST /access/verify`: QR tokenni qabul qiladi, imzo va muddatni, abonement, vaqt cheklovi, kunlik limit, muzlatish va qarzni tekshiradi, `check_ins` ga yozadi, `{ allowed, reason, member, membership }` qaytaradi. Javob 500 ms dan tez.

## 8. Integratsiyalar

Har biri interfeys (port) va drayverlar (adapter). MVP da har biri uchun `dev` drayveri bo'lishi shart.

| Yo'nalish | Provayderlar | Bosqich |
| --- | --- | --- |
| SMS | Eskiz, Play Mobile; dev: konsol | M |
| Fayl saqlash | S3 mos (MinIO) | M |
| Onlayn to'lov (UZ) | Payme, Click, Uzum | 1 |
| Onlayn to'lov (xalqaro) | Stripe | 2 |
| Fiskal chek | interfeys M da, drayver keyin | 1 |
| Telegram bot, WhatsApp, email, push | — | 1 |
| Turniket, RFID, qulflar | Wiegand, rele, ZKTeco, Hikvision (agent orqali) | 1 |
| Yuzni tanish | Terminal ichida | 2 |
| Buxgalteriya | 1C, QuickBooks, Xero | 2 |

MVP qurilmasiz ishlaydi: planshet kamerasi yoki USB skaner yetarli.

## 9. Xavfsizlik

- Parollar Argon2id. OTP kodlari xeshlangan, 5 urinish, 5 daqiqa.
- Ruxsatlar serverda har so'rovda.
- RLS avtomatik testlar bilan tekshiriladi.
- TLS 1.2+; zaxira nusxalar shifrlangan.
- Karta ma'lumotlari saqlanmaydi.
- Fayllarga kirish vaqtinchalik imzolangan havola orqali.
- Audit: 5-qoidaga qarang (`CLAUDE.md`). Super-adminning mijoz hisobiga kirishi alohida yoziladi.
- GDPR: rozilikni qayd etish, ma'lumotni eksport va o'chirish oqimi (v1), saqlash muddatlari.
- O'zbekiston: shaxsiy ma'lumotlar mamlakat ichidagi serverda (hozir o'z serverimiz).
- Biometriya (v2): alohida rozilik, shablon qurilmada, 30 kunda o'chirish, mamlakat bo'yicha o'chirib qo'yish.
- CI da bog'liqliklar zaifligi skaneri; OWASP Top 10 bo'yicha tekshiruv ro'yxati har relizda.

## 10. Bosqichlar

| Bosqich | Tarkibi | Tugash mezoni |
| --- | --- | --- |
| 0. Tayyorgarlik | Monorepo, Docker, CI, baza, auth, tenancy, RLS, i18n karkasi | Ikki sinov tashkiloti bir-birining ma'lumotini ko'rmaydi (test) |
| MVP | A'zolar, tariflar, abonementlar, muzlatish, QR kirish, qabulxona ekrani, naqd va terminal to'lovlari, kassa smenasi, kunlik hisobot, SMS, a'zo PWA, super-admin | 11-bo'lim mezonlari |
| v1 | Onlayn to'lov, jadval, shaxsiy mashg'ulotlar, komissiya, CRM, agent va oflayn, kengaytirilgan hisobotlar, o'z-o'zidan ro'yxatdan o'tish | 20+ zal |
| v2 | Native ilova, white-label, yuzni tanish, tarmoq abonementi, Stripe, buxgalteriya | Xorijiy mijozlar |

MVP ga kirmaydi: turniket, yuzni tanish, onlayn to'lov, jadval, CRM.

## 11. MVP qabul mezonlari

Har biri avtomatik test (integratsiya yoki e2e) bilan qoplanadi.

1. Yangi tashkilot va filial 30 daqiqada sozlanadi: tariflar, xodimlar, 500 a'zo importi.
2. Qabulxona 60 soniyada a'zo qo'shib, abonement sotadi va to'lov qabul qiladi.
3. A'zo SMS-kod bilan kiradi va QR-kodini ko'radi.
4. Faol abonementli a'zo QR bilan 1 soniyada o'tadi; muddati tugagan, muzlatilgan yoki vaqt cheklovidan tashqari a'zo sababi bilan rad etiladi.
5. Eski QR skrinshoti 60 soniyadan keyin ishlamaydi.
6. Abonement filial vaqt mintaqasi bo'yicha yarim tunda tugaydi, holat avtomatik o'zgaradi.
7. Muzlatish tugash sanasini to'g'ri suradi.
8. Kassa smenasi yopilganda naqd hisobot to'lovlar yig'indisiga teng.
9. Qaytarish faqat ruxsati bor xodimda ishlaydi va auditga yoziladi.
10. A tashkilot foydalanuvchisi B tashkilotning hech bir yozuvini ola olmaydi.
11. Internet 10 daqiqa uzilganda qabulxona ekrani kirishni tekshiradi va keyin sinxronlaydi.
12. Zaxira nusxadan to'liq tiklash bajarilgan.
13. Interfeys uz, ru, en tillarida to'liq.
14. 100 bir vaqtdagi foydalanuvchi bilan yuklama testi 4-bo'lim talablariga javob beradi.

## 12. SaaS tariflari

Uchta qat'iy tarif, to'lov har filial uchun oylik, har tarifda faol a'zolar limiti. Narx va limitlar kodda emas, `saas_plans` jadvalida va super-admin panelida.

| Tarif | Faol a'zolar (bir filialda) | Modullar |
| --- | --- | --- |
| Start | 200 gacha | A'zolar, abonementlar, QR kirish, to'lovlar, kassa, do'kon, kunlik hisobot, a'zo PWA |
| Standard | 1 000 gacha | Start + onlayn to'lov, jadval, shaxsiy mashg'ulotlar, CRM, kengaytirilgan hisobotlar |
| Pro | Cheklanmagan | Standard + turniket, tarmoq abonementi, API va vebhuklar |

- Sinov 14 kun, karta talab qilinmaydi. Yillik to'lovda 2 oy bepul.
- Faol a'zo: joriy oyda amal qiluvchi abonementi bor a'zo.
- Limit oshsa tizim bloklamaydi: ogohlantiradi va 7 kun ichida tarifni oshirishni so'raydi.
- Har so'rovda modul yoqilganini tekshiruvchi guard (`@RequireModule('schedule')`).
- Narx summalari hali tasdiqlanmagan, seed da taxminiy qiymat.

## 13. Qabul qilingan qarorlar

- Backend NestJS, ORM Prisma, monorepo pnpm + Turborepo.
- Birinchi bozor O'zbekiston: valyuta UZS, tillar uz va ru, en ham boshidan.
- Server: o'z serverimiz, Docker Compose. Ko'chirish oson bo'lishi shart.
- Fiskal chek MVP da yo'q, faqat interfeys.
- Eski Yii2 tizimidan ko'chirish yo'q, faqat Excel/CSV import.
- Jamoa: bir dasturchi va Claude Code.
- Demo ma'lumotli sinov tashkiloti seed da bo'ladi (sotuv namoyishi uchun).
- Ro'yxatdan o'tishda ofertaga rozilik `consents` ga yoziladi.
