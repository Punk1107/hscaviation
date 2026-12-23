# HSC Aviation — Website, Backend API & TiDB Database

เว็บไซต์และระบบจัดการการติดต่อลูกค้าสำหรับ **HSC Aviation (Human Systems Corporation)** รองรับ **Light / Dark Mode**, บันทึกข้อมูลลูกค้าลงฐานข้อมูล **TiDB (MySQL)** และส่งอีเมลยืนยัน/ตอบกลับลูกค้าผ่าน **Resend**

## โครงสร้างโปรเจกต์

```text
.
├── frontend/               # หน้าเว็บทั้งหมด (HTML, CSS, JS, รูปภาพ)
│   ├── index.html          # หน้าแรก (Home)
│   ├── consultancy.html    # บริการให้คำปรึกษา
│   ├── compliance.html     # บริการจัดทำมาตรฐานตามข้อกำหนด
│   ├── training.html       # หลักสูตรฝึกอบรมของเรา (22 หลักสูตร)
│   ├── clients.html        # ลูกค้าของเรา (20 หน่วยงาน)
│   ├── contact.html        # ติดต่อเรา (เชื่อม API + TiDB + Resend)
│   ├── admin.html          # ระบบหลังบ้านสำหรับดูข้อความและตอบกลับลูกค้า
│   ├── css/style.css       # Design System (Light & Dark Mode)
│   ├── js/                 # main.js และ admin.js
│   └── images/             # โฟลเดอร์รูปภาพและโลโก้ทั้งหมด
├── backend/                # Node.js (Express) + mysql2 + Resend SDK
│   ├── .env                # ไฟล์ค่าตัวแปรจริง (ถูกกันไว้ใน .gitignore)
│   ├── .env.example        # ต้นแบบไฟล์ตั้งค่า
│   ├── server.js           # จุดเริ่มต้นเซิร์ฟเวอร์ (API + เสิร์ฟ frontend/)
│   ├── config/             # db.js (TiDB TLS) และ mailer.js (Resend)
│   ├── middleware/         # adminAuth.js และ rateLimit.js
│   └── routes/             # inquiries.js (REST API)
├── database/               # ฐานข้อมูล TiDB / MySQL
│   ├── schema.sql          # โครงสร้างตาราง inquiries, inquiry_replies, email_logs
│   ├── init-db.js          # สคริปต์สร้างตารางอัตโนมัติบน TiDB
│   └── README.md           # คู่มือเชื่อมต่อ TiDB Cloud
└── .gitignore              # ป้องกันไฟล์ .env และ node_modules ก่อนดันขึ้น GitHub
```

## วิธีเริ่มต้นใช้งาน

1. เปิดไฟล์ `backend/.env` แล้วกรอกข้อมูล **TiDB Cloud**, **Resend API Key**, และรหัสผ่าน `ADMIN_API_KEY`
2. ติดตั้งแพ็กเกจและสร้างตารางฐานข้อมูล:
   ```bash
   cd backend
   npm install
   npm run db:init
   ```
3. รันเซิร์ฟเวอร์:
   ```bash
   npm start
   ```
   - เว็บไซต์: `http://localhost:3000/`
   - หน้าติดต่อเรา: `http://localhost:3000/contact.html`
   - ระบบหลังบ้าน: `http://localhost:3000/admin.html`
   - สถานะระบบ: `http://localhost:3000/api/health`
