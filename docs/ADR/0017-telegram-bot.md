# ADR 0017: Egasi uchun Telegram bot

Sana: 2026-12-09. Holat: qabul qilingan.

## Kontekst

Zal egasi hisobotlarni (davomat, tariflar, kassa, qarzlar) panelga kirmasdan, Telegram'da ko'rishni xohlaydi: alohida yoki hammasini birdaniga, istasa har kuni.

## Qaror

1. **Barcha zallar uchun bitta Gatefit boti.** Token, nom va webhook siri `.env` da (`TELEGRAM_*`). Adapter `TelegramProvider`: `console` (dev) va Bot API (`fetch`, yangi paket yo'q). Token xatolarga va loglarga tushmaydi.
2. **Ulash bir martalik kod bilan.** Panelda (Sozlamalar → Telegram) `t.me/<bot>?start=<kod>` havolasi: 16 tasodifiy bayt, bazada faqat SHA-256, 15 daqiqa. Bitta chat — bitta faol bog'lanish (barcha tashkilotlar bo'yicha), bitta xodim — bitta chat. Uzish: paneldan yoki `/stop`.
3. **`telegram_links` tashkilot jadvali, RLS bilan.** Telegram xabarida tashkilot yo'q, shuning uchun chat yoki kod bo'yicha faqat tashkilot id sini qaytaradigan SECURITY DEFINER funksiyalar (`telegram_organization_of_chat`, `telegram_organization_of_code`, `jobs_organizations_with_telegram_digests`). Qolgan ish shu tashkilot ichida, RLS ostida.
4. **Bot xodimning o'z ruxsatlari bilan ishlaydi.** Har so'rovda xodim yozuvi qayta o'qiladi (`StaffAccessService.loadByStaffId` → `staffCallerOf`), tarifda `reports_extended` bormi tekshiriladi va hisobot panel endpointi talab qiladigan ruxsat bilan olinadi (`ReportsService`, `MoneyReportsService`). Xodim faol bo'lmasa bog'lanish bekor qilinadi.
5. **Webhook `@Public`**, `X-Telegram-Bot-Api-Secret-Token` vaqt bo'yicha xavfsiz solishtiriladi. Faqat shaxsiy chatlar. Xato bo'lsa ham 200 (Telegram qayta yubormasin).
6. **Kunlik xulosa** soatlik BullMQ vazifasi: filial zonasida tanlangan soat kelgan va bugun hali yuborilmagan bog'lanishlar. `last_digest_on` ni yuborishdan oldin shartli yangilash takror yuborishni yo'q qiladi (yuborish xato bersa, o'sha kuni qayta urinilmaydi).
7. **Matnlar** `@gatefit/i18n` (`telegram.*`), til bog'lanishda saqlanadi; hali bog'lanmagan chatga Telegram ilovasining tili bilan javob beriladi.
