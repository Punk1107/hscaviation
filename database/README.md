# HSC Aviation — Database (`TiDB / MySQL`)

โฟลเดอร์นี้เก็บโครงสร้างฐานข้อมูล (Schema) และสคริปต์สำหรับสร้างตารางบน **TiDB Cloud (MySQL-compatible)** หรือ **MySQL 8.0+**

## ตารางในฐานข้อมูล (`schema.sql`)

1. **`inquiries`** — เก็บข้อมูลลูกค้าที่ติดต่อผ่านหน้า `ติดต่อเรา` (`contact.html`)
   - `ticket_code` (รหัสอ้างอิง เช่น `HSC-20261208-4F8A`)
   - `full_name`, `organization`, `email`, `phone`, `topic`, `message`
   - `status` (`new` | `in_progress` | `replied` | `closed`)
   - `created_at`, `updated_at`
2. **`inquiry_replies`** — เก็บประวัติการตอบกลับลูกค้าจากทีมงานผ่านระบบ Admin Dashboard และรหัสอ้างอิงจาก Resend (`resend_email_id`)
3. **`email_logs`** — เก็บประวัติการส่งอีเมลทุกฉบับ (`customer_confirmation`, `admin_notification`, `staff_reply`) พร้อมสถานะ `sent` / `failed` / `skipped`

## วิธีเชื่อมต่อกับ TiDB Cloud Serverless

1. สร้าง Cluster ฟรีที่ [TiDB Cloud](https://tidbcloud.com/) (เลือก Serverless Tier)
2. กดปุ่ม **Connect** → เลือก **Node.js** → คัดลอกค่า `HOST`, `PORT` (`4000`), `USER`, และสร้าง `PASSWORD`
3. คัดลอกไฟล์ `backend/.env.example` เป็น `backend/.env` แล้วใส่ค่า TiDB:
   ```env
   TIDB_HOST=gateway01.ap-southeast-1.prod.aws.tidbcloud.com
   TIDB_PORT=4000
   TIDB_USER=your_tidb_user
   TIDB_PASSWORD=your_tidb_password
   TIDB_DATABASE=hsc_aviation
   TIDB_SSL=true
   ```
4. รันคำสั่งสร้างตารางอัตโนมัติ:
   ```bash
   cd backend
   npm install
   npm run db:init
   ```
   หรือคัดลอก SQL ใน `database/schema.sql` ไปรันใน **TiDB Cloud SQL Editor** ได้โดยตรงครับ
