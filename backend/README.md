# HSC Aviation — Backend API (Node.js + Express + TiDB + Resend)

ระบบหลังบ้านสำหรับรับข้อมูลติดต่อลูกค้าจากหน้า `contact.html`, บันทึกลงฐานข้อมูล **TiDB (MySQL)** และส่งอีเมลยืนยัน/แจ้งเตือน/ตอบกลับลูกค้าผ่าน **Resend**

## ขั้นตอนการติดตั้งและใช้งาน

### 1. ติดตั้ง Dependencies
```bash
cd backend
npm install
```

### 2. ตั้งค่าไฟล์ `.env`
คัดลอก `.env.example` เป็น `.env` แล้วใส่ค่าจริง:
```bash
copy .env.example .env
```
ค่าที่ต้องกรอกใน `backend/.env`:
- **TiDB Cloud:** `TIDB_HOST`, `TIDB_PORT` (`4000`), `TIDB_USER`, `TIDB_PASSWORD`, `TIDB_DATABASE`, `TIDB_SSL=true`
- **Resend:** `RESEND_API_KEY` (รับฟรีได้ที่ https://resend.com/api-keys), `RESEND_FROM_EMAIL`, `ADMIN_NOTIFY_EMAIL`
- **Admin Dashboard:** `ADMIN_API_KEY` (ตั้งรหัสผ่านที่ต้องการใช้เข้าหน้า `admin.html`)

### 3. สร้างตารางในฐานข้อมูล TiDB
```bash
npm run db:init
```

### 4. รันเซิร์ฟเวอร์
```bash
npm start
# หรือโหมดพัฒนา (auto-reload):
npm run dev
```

เปิดใช้งานได้ที่:
- เว็บไซต์หลัก: `http://localhost:3000/`
- หน้าติดต่อเรา: `http://localhost:3000/contact.html`
- ระบบหลังบ้าน (ดูข้อมูลและตอบกลับลูกค้า): `http://localhost:3000/admin.html`
- ตรวจสอบสถานะการเชื่อมต่อ TiDB & Resend: `http://localhost:3000/api/health`

## API Endpoints

| Method | Endpoint | สิทธิ์ | รายละเอียด |
|---|---|---|---|
| `GET` | `/api/health` | Public | ตรวจสอบสถานะ Server, TiDB และ Resend |
| `POST` | `/api/inquiries` | Public | รับข้อมูลจากฟอร์มติดต่อ บันทึกลง TiDB + ส่งอีเมลยืนยันลูกค้าและแจ้งเตือนทีมงานผ่าน Resend |
| `GET` | `/api/inquiries` | Admin (`Bearer`) | ดูรายการลูกค้าทั้งหมด กรองด้วย `?status=` และ `?q=` |
| `GET` | `/api/inquiries/:id` | Admin (`Bearer`) | ดูรายละเอียดลูกค้ารายบุคคล พร้อมประวัติตอบกลับและ Email Logs |
| `PATCH` | `/api/inquiries/:id/status` | Admin (`Bearer`) | อัปเดตสถานะ (`new`, `in_progress`, `replied`, `closed`) |
| `POST` | `/api/inquiries/:id/reply` | Admin (`Bearer`) | ส่งอีเมลตอบกลับลูกค้าผ่าน Resend และบันทึกประวัติลง TiDB |
