# ADR 0016: Kalendar oyi bo'yicha tariflar

Sana: 2026-11-29. Holat: qabul qilingan.

## Kontekst

Brothers zali abonementni "sotilgan kundan 30 kun" emas, kalendar oyi bo'yicha sotadi: oy boshida ulangan to'liq to'laydi, oy o'rtasida ulangan yarmini, oy oxirida kelgan kunlik oladi va keyingi oydan yangi oylik boshlaydi.

## Qaror

1. **Tarifda `term` ustuni** (`plan_term`: `rolling` | `calendar_month`, standart `rolling`). Eski tariflar va sotilgan abonementlar o'zgarmaydi.
2. **Hisob bitta joyda:** `calendarMonthTerm` (`packages/shared/src/calendar-month.ts`). API sotishda, veb sotish oynasi oldindan ko'rsatishda ishlatadi. Faqat butun son (`bigint`) arifmetikasi.
3. **Ulush kalendar kunlari bo'yicha** (qolgan kunlar / oydagi kunlar), mashg'ulot kunlari emas. Narx 1000 so'mgacha (yarmidan yuqoriga), tashriflar butun songacha, eng kamida 1 ta.
4. **Abonementda sotilgan narx va tashriflar saqlanadi** (`price_minor`, `visit_limit`), hisob-faktura shu narxda. Auditda tarifning to'liq narxi ham yoziladi (`planPriceMinor`).
5. **Oxirgi 10 kun** faqat ogohlantirish (taqiq emas). Keyingi oyning 1-sanasidan boshlash tugmasi bor.
6. **Oy xulosasi** (`GET /reports/monthly`, `reports.daily` ruxsati): yangi jadval yo'q, raqamlar egasi bo'lgan modullardan olinadi.

## Ochiq savollar (Anvar bilan aniqlashtiriladi)

- Narx jadvalidagi "370 000 / 420 000" kabi ikki narx nimani bildiradi.
- Ulush mashg'ulot kunlari (masalan, yakshanbasiz) bo'yicha bo'lishi kerakmi.
- Qabulxona narxni qo'lda o'zgartira olishi (chegirma) kerakmi va qaysi ruxsat bilan.
