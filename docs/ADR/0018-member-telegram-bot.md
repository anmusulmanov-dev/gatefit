# ADR 0018: A'zolar uchun Telegram bot

Sana: 2026-12-09. Holat: qabul qilingan.

## Kontekst

A'zolar o'z abonementi (qolgan kunlar va tashriflar, mashg'ulot kunlari), tashriflari, to'lovlari va do'kondagi xaridlarini Telegram'da ko'rishni xohlaydi. Keyingi qadamlarda QR kod (Mini App), kirish kodi va eslatmalar ham shu bot orqali keladi.

## Qaror

1. **Xodimlar boti bilan bitta bot** (ADR 0017). Chat yoki xodimniki, yoki a'zoniki, ikkalasi birga emas: xodim chatiga telefon yuborilsa rad etiladi, a'zo chatida xodim kodi ishlamaydi.
2. **Ulash telefon raqam bilan.** A'zo "Telefon raqamni yuborish" tugmasini bosadi, Telegram raqamni tasdiqlaydi. Faqat `contact.user_id` yuboruvchining o'zi bo'lsa qabul qilinadi: boshqaning kontakti yoki qo'lda yozilgan raqam hech narsani ulamaydi.
3. **Raqam bo'yicha zallar.** SECURITY DEFINER `telegram_member_organizations_by_phone` shu raqamli a'zo bor tashkilotlar id sini qaytaradi. Har birida RLS ostida tarifda `member_telegram` moduli (Standard) bormi tekshiriladi va `telegram_member_links` ga yoziladi.
4. **Bir necha zal:** bitta chat, har zalda alohida bog'lanish, bittasi "tanlangan" (`selected`, chat bo'yicha unique). "Zal: …" tugmasi bilan almashtiriladi. Ro'yxat `telegram_member_links_of_chat` dan.
5. **Har javobda qayta tekshiruv:** modul hali bormi, a'zo arxivlanmaganmi va telefoni bog'lanishdagi bilan bir xilmi. Raqam o'zgargan yoki a'zo arxivlangan bo'lsa, bog'lanish bekor qilinadi va raqam qayta so'raladi.
6. **Ma'lumot egasi bo'lgan modullardan:** `MembershipsService.listOfMember`, `PaymentsService.listOfMember` (a'zo ilovasi bilan umumiy), `InvoicesService.purchasesOfMember`, `AccessService.memberVisits`, `MembersService.findByPhone` / `findForBot`. Sanalar a'zoning asosiy filiali soatida.
7. **Uzish:** `/stop` barcha zallardagi bog'lanishlarni bekor qiladi.
8. **QR kod Mini App orqali** (PR-B). "QR kodim" tugmasi a'zo ilovasini (`https://<slug>-my.<domen>/telegram`) Telegram ichida ochadi. Telegram sahifaga imzolangan ishga tushirish ma'lumotini beradi (`#tgWebAppData`); ilova uni `POST /auth/telegram` ga yuboradi. API imzoni bot tokeni bilan tekshiradi (Telegram hujjatidagi HMAC, vaqt bo'yicha xavfsiz solishtirish), 1 soatdan eskisini rad etadi; shaxsiy chat id si foydalanuvchi id si bilan bir xil, shuning uchun shu chat bog'langan a'zo uchun a'zo sessiyasi ochiladi (OTP kirishi bilan bir xil: `auth_find_or_create_user`, `linkUser`). Har qanday xatoda bitta javob: `TELEGRAM_SIGN_IN_FAILED`. Ma'lumot manzildan darhol o'chiriladi.
9. **Kirish kodi Telegram'ga.** Bog'langan a'zo kod so'rasa, kod SMS o'rniga botga keladi (bepul); Telegram rad etsa, SMS yuboriladi. API javobi o'zgarmaydi: raqam ma'lum yoki yo'qligini bildirmaydi.
10. **Modul chegarasi:** a'zo bog'lanishlari alohida `TelegramMembersModule` da (`TelegramMemberAccessService`), shunda `AuthModule` butun botga bog'lanmaydi.
11. **Eslatma va cheklar Telegram'ga** (PR-C). Bildirishnomalar navbati (ADR 0011) xabarni yuborish paytida a'zoning faol bog'lanishini tekshiradi: bor bo'lsa (va modul yoqilgan bo'lsa) matn Telegram'ga ketadi, aks holda yoki Telegram rad etsa (masalan a'zo botni bloklagan) o'sha urinishda SMS. Matn shablondan bir xil, HTML belgilari qochiriladi. Qaysi kanal ishlatilgani `notifications.channel` da (`sms` | `telegram`). Bog'lanish yuborish paytida izlanadi: xabar navbatga tushgandan keyin uzilgan a'zoga SMS boradi.
