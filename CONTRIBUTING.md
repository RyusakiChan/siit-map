# Help with SIIT Map

[ภาษาไทยอยู่ด้านล่าง](#ช่วยทำ-siit-map)

SIIT Map shows the Main Building at Rangsit: https://ryusakichan.github.io/siit-map/

Anyone can help. Many rooms still have no opening hours, photo or Thai name, and those jobs need a visit to the building. The other jobs can be done from anywhere. All you need is a free GitHub account.

## Pick a job

1. Open the [job list](https://github.com/RyusakiChan/siit-map/issues). Jobs marked `good first issue` are a good start. `visit` means you need to be in the building, `code` means the job needs programming, and `room info` can be done from home without code.
2. Write "I'll take this" under the job, so two people don't do the same one.
3. Seen something that isn't on the list? Fix it, or report it with **New issue**.

## Change room information in your browser

All rooms are in one file: [`src/data/building.json`](src/data/building.json).

1. Open the file and press the pencil. GitHub makes your own copy of the project (a fork).
2. Press `Ctrl+F` and search for the room id from the job, for example `f1-coffee-buddy`. The first hit is the room.
3. Add or change a line inside that room. Every line ends with a comma:

   ```json
   "nameTh": "ศูนย์ถ่ายเอกสาร",
   "hours": "Mon–Fri 8:00–17:00",
   "contact": "copy@example.com",
   "description": "Printing and copying. Pay in cash or by QR.",
   ```

4. Press **Commit changes**, then **Propose changes**, then **Create pull request**.
5. Answer the short questions. Tests start by themselves or after we approve the run. If one turns red, open it to read what is wrong, or ask us in the pull request.

We read every change, and may ask a question before we add it. Once it is added, the website updates by itself.

## Add a photo

1. Take it from the corridor, phone sideways, with the door and its number easy to see.
2. Crop it to twice as wide as high (1200 × 600), and save it as WebP under 100 KB. [Squoosh](https://squoosh.app) does both in the browser.
3. Name it like the others: `1-312-entrance.webp`.
4. In your fork, open `public/photos`, press **Add file**, then **Upload files**. Commit to the same branch as your other change.
5. Add the line `"photo": "photos/1-312-entrance.webp",` to the room.

## Rules

- **Only write what you have seen or checked.** Leave out what you don't know.
- **No people in photos,** not even in a reflection. No staff names, private notices or SIIT logos.
- **Don't go into rooms or staff areas you may not enter.** Ask first at an office desk.
- **No private phone numbers or personal email addresses.** Office contacts that SIIT publishes are fine.
- **Use your own words.** Don't copy text from the SIIT website.
- **Never change or reuse a QR id.** Those codes are printed on signs.
- **One job in one pull request.** That makes it quick to check.

## Change the code

You need Node.js 22 or newer.

```bash
npm install
npm run dev      # http://localhost:5173
npm test
npm run lint
npm run build
```

Check every change at phone width. To move rooms or doors, use the trace tool: [TRACING.md](TRACING.md).

## License

What you add is shared under the project's licenses: code under MIT, building data under ODbL 1.0, photos under CC BY 4.0. See [LICENSE](LICENSE) and [DATA-LICENSE.md](DATA-LICENSE.md). Only send work you made yourself.

---

# ช่วยทำ SIIT Map

SIIT Map คือแผนที่ตึกหลัก SIIT ที่รังสิต: https://ryusakichan.github.io/siit-map/

ใครก็ช่วยได้ ตอนนี้หลายห้องยังไม่มีเวลาเปิดปิด รูป หรือชื่อภาษาไทย งานพวกนี้ต้องไปดูที่ตึก ส่วนงานอื่นทำจากที่ไหนก็ได้ แค่มีบัญชี GitHub (สมัครฟรี)

## เลือกงาน

1. เปิด[รายการงาน](https://github.com/RyusakiChan/siit-map/issues) งานที่ติดป้าย `good first issue` เหมาะกับการเริ่ม ป้าย `visit` คือต้องไปดูที่ตึก ป้าย `code` คือต้องเขียนโค้ด ส่วน `room info` ทำจากที่บ้านได้โดยไม่ต้องเขียนโค้ด
2. พิมพ์ใต้งานนั้นว่า "ขอทำงานนี้" จะได้ไม่ทำซ้ำกับคนอื่น
3. เจออะไรผิดที่ไม่มีในรายการ แก้ได้เลย หรือกด **New issue** เพื่อแจ้งเรา

## แก้ข้อมูลห้องในเบราว์เซอร์

ข้อมูลทุกห้องอยู่ในไฟล์เดียว คือ [`src/data/building.json`](src/data/building.json)

1. เปิดไฟล์แล้วกดรูปดินสอ GitHub จะสร้างสำเนาของโปรเจกต์ให้คุณ (เรียกว่า fork)
2. กด `Ctrl+F` แล้วค้นหา id ของห้องที่บอกไว้ในงาน เช่น `f1-coffee-buddy` ผลแรกที่เจอคือห้องนั้น
3. เพิ่มหรือแก้บรรทัดในห้องนั้น ทุกบรรทัดต้องลงท้ายด้วยจุลภาค ดูตัวอย่างจากส่วนภาษาอังกฤษด้านบน
4. กด **Commit changes** ต่อด้วย **Propose changes** แล้วกด **Create pull request**
5. ตอบคำถามสั้น ๆ ระบบจะตรวจให้เอง หรือเริ่มตรวจหลังจากเรากดอนุญาต ถ้าขึ้นสีแดง กดเข้าไปดูได้ว่าผิดตรงไหน หรือถามเราใน pull request ก็ได้

เราอ่านทุกอันก่อนเพิ่มลงแผนที่ และอาจถามกลับบ้าง พอเพิ่มแล้วเว็บจะอัปเดตเอง

## เพิ่มรูป

1. ถ่ายจากทางเดิน ถือมือถือแนวนอน ให้เห็นประตูกับเลขห้องชัด ๆ
2. ครอปให้กว้างเป็นสองเท่าของความสูง (1200 × 600) แล้วบันทึกเป็น WebP ไม่เกิน 100 KB ทำได้ในเว็บ [Squoosh](https://squoosh.app)
3. ตั้งชื่อไฟล์ให้เหมือนรูปอื่น เช่น `1-312-entrance.webp`
4. ใน fork ของคุณ เปิดโฟลเดอร์ `public/photos` กด **Add file** แล้วเลือก **Upload files** และ commit ลง branch เดียวกับที่แก้ข้อมูลไว้
5. เพิ่มบรรทัด `"photo": "photos/1-312-entrance.webp",` ในห้องนั้น

## กติกา

- **เขียนเฉพาะสิ่งที่เห็นหรือเช็กมาแล้ว** ถ้าไม่รู้ให้เว้นไว้
- **รูปต้องไม่มีคน** รวมถึงเงาสะท้อน และไม่มีชื่อเจ้าหน้าที่ ประกาศภายใน หรือโลโก้ SIIT
- **อย่าเข้าห้องหรือพื้นที่ของเจ้าหน้าที่ถ้าไม่ได้รับอนุญาต** ถามที่เคาน์เตอร์ก่อน
- **ไม่ใส่เบอร์หรืออีเมลส่วนตัว** ใส่ได้เฉพาะช่องทางติดต่อของสำนักงานที่ SIIT เผยแพร่อยู่แล้ว
- **เขียนด้วยคำของตัวเอง** ไม่คัดลอกจากเว็บ SIIT
- **ห้ามแก้หรือใช้ id ของ QR ซ้ำ** เพราะพิมพ์ติดป้ายไปแล้ว
- **หนึ่ง pull request ต่อหนึ่งงาน** จะได้ตรวจเร็ว

## สัญญาอนุญาต

สิ่งที่คุณเพิ่มจะเผยแพร่ภายใต้สัญญาอนุญาตของโปรเจกต์ คือโค้ดใช้ MIT ข้อมูลตึกใช้ ODbL 1.0 และรูปใช้ CC BY 4.0 กรุณาส่งเฉพาะงานที่คุณทำเอง
