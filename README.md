# carevision-backend

NestJS + PostgreSQL + Prisma, theo hồ sơ kiến trúc CareVision AI (Phần 5, 6.3, 10).
Nhận sự kiện từ AI Engine → lưu PostgreSQL → tạo cảnh báo → đẩy realtime tới app → điều dưỡng xác nhận.

## Yêu cầu
Node.js 22 LTS (tối thiểu 20.19), Docker (để chạy PostgreSQL), Git.

## Chạy lần đầu
```bash
docker compose up -d                 # PostgreSQL 16
cp .env.example .env                 # Windows: copy .env.example .env  -> rồi SỬA JWT_SECRET (>= 32 ký tự)
npm install
npx prisma migrate dev --name init   # tạo bảng + thư mục prisma/migrations (nên commit thư mục này)
npm run db:seed                      # tạo dữ liệu demo, IN RA mật khẩu + DEVICE_TOKEN (chỉ hiện một lần)
npm run start:dev                    # http://localhost:8000
```
**Đã chạy bản cũ rồi?** Schema có thêm cột (leo thang, bật/tắt camera). Chạy `npx prisma migrate dev --name phase_b` để cập nhật
database, dữ liệu cũ được giữ nguyên.

Kiểm tra: `http://localhost:8000/health` → `"status":"healthy"`.

Nối AI Engine: copy `DEVICE_TOKEN` từ bước seed vào `.env` của `carevision-ai-engine`
(hoặc tạo thiết bị mới bằng API rồi `python -m gateway.register ...`).

## Test e2e (cần PostgreSQL thật)
```bash
docker compose exec postgres createdb -U carevision carevision_test
# macOS/Linux
DATABASE_URL=postgresql://carevision:carevision@localhost:5432/carevision_test npx prisma db push
DATABASE_URL=postgresql://carevision:carevision@localhost:5432/carevision_test npm run test:e2e
# Windows PowerShell: $env:DATABASE_URL="postgresql://..."; rồi chạy hai lệnh npx / npm không có tiền tố
```
Test tự tạo tổ chức riêng mỗi lần chạy, không xoá dữ liệu có sẵn.

## API (prefix `/api/v1`, trừ `/health`)

**Người dùng (header `Authorization: Bearer <access_token>`)**
| Method | Endpoint | Quyền | Ghi chú |
|---|---|---|---|
| POST | /auth/login | công khai | `{email, password}` → access_token (15 phút) + refresh_token (7 ngày) |
| POST | /auth/refresh | công khai | `{refresh_token}`; token xoay vòng, dùng lại token cũ sẽ thu hồi cả phiên |
| POST | /auth/logout | công khai | `{refresh_token}` |
| GET | /auth/me, /organizations/me | mọi role | |
| GET | /alerts?status=&limit= | admin, nurse | status: pending / acknowledged / false_alarm / resolved |
| GET | /alerts/:id | admin, nurse | |
| PATCH | /alerts/:id/status | admin, nurse | `{status: acknowledged\|false_alarm\|resolved, note?}`; chuyển sai trạng thái → 409 |
| GET | /alerts/:id/care-logs | admin, nurse | nhật ký xử lý |
| GET | /events?limit= | admin, nurse | |
| GET | /events/:eventId/snapshot | admin, nurse | ảnh JPEG, cần token, có ghi audit log |
| GET/POST/PATCH | /facilities, /rooms, /cameras | GET: admin,nurse · POST, PATCH: admin | PATCH camera: tên, phòng, Edge Box, `enabled` |
| DELETE | /rooms/:id, /cameras/:id | admin | 409 nếu còn camera/bệnh nhân/lịch sử cảnh báo (tắt camera thay vì xoá) |
| GET/POST/PATCH | /patients | admin, nurse | chỉ mã giả danh `^[A-Za-z0-9_-]{2,32}$`, gán/bỏ gán phòng |
| DELETE | /patients/:id | admin | |
| GET | /stats/overview?days=7 | admin, nurse | tổng, tỉ lệ báo sai, thời gian phản hồi trung vị/P90, theo ngày/giờ/phòng/camera |
| GET | /reports/alerts.csv?from=YYYY-MM-DD&to=YYYY-MM-DD | admin, nurse | CSV UTF-8 (có BOM, mở được bằng Excel), tối đa 366 ngày, ghi audit log |
| GET/PATCH | /settings | GET: admin,nurse · PATCH: admin | `escalation_seconds`: 0 (tắt) hoặc 30 đến 3600 |
| POST/GET | /edge-devices | admin | tạo thiết bị → trả `registration_code` (một lần, hạn 24 giờ) |
| POST | /edge-devices/:id/revoke | admin | thu hồi token thiết bị |
| GET/POST | /users | admin | |
| PATCH | /users/:id | admin | đổi tên/vai trò, khoá/mở khoá; có hiệu lực NGAY (thu hồi phiên, ngắt realtime). Không tự khoá/hạ quyền mình |
| POST | /users/:id/reset-password | admin | `{password}` (≥ 10 ký tự), thu hồi mọi phiên của người đó |
| GET | /audit-logs?limit= | admin | |

**Thiết bị Edge (header `X-Device-Token`)**
| Method | Endpoint | Ghi chú |
|---|---|---|
| POST | /devices/register | công khai, `{device_id, registration_code}` → `device_token` (một lần) |
| POST | /devices/heartbeat | `{firmware_version?}` |
| GET | /devices/config | danh sách camera của thiết bị (không chứa mật khẩu RTSP) |
| POST | /events | event chuẩn hồ sơ 5.3; trùng `event_id` → 200 `{duplicate:true}` |
| POST | /events/:eventId/snapshot | multipart field `file`, chỉ JPEG ≤ 5MB |
| POST | /cameras/status | `{camera_id, status: online\|offline}` |
| GET | /models/manifest | model được phép triển khai |

Server lấy `organization_id`, `facility_id`, phòng từ thiết bị và cấu hình camera, **không tin** giá trị client gửi lên.
`confidence` là điểm của model, chưa hiệu chỉnh, không phải xác suất.

## WebSocket `ws://HOST:8000/ws` (cho Flutter)
1. Kết nối, trong 5 giây gửi `{"type":"auth","token":"<access_token>"}`.
2. Nhận `{"type":"auth_ok"}`.
3. Sau đó nhận `{"type":"alert"|"snapshot"|"status"|"escalation","data":{...}}` — cùng cấu trúc với `GET /alerts/:id`, chỉ của tổ chức mình.
4. Gửi `{"type":"ping"}` để giữ kết nối (nhận `pong`).
5. Khi access token hết hạn server đóng kết nối (code 4401): gọi `/auth/refresh` rồi kết nối lại.

Ảnh: `GET <snapshot_url>` kèm header Authorization (với Flutter dùng `Image.network(url, headers: {...})`).

## Leo thang cảnh báo
Cảnh báo `critical` ở trạng thái `pending` quá `escalation_seconds` (cài theo tổ chức, mặc định 120) sẽ được đánh dấu `escalated_at`,
ghi care-log `alert.escalated`, và phát `{"type":"escalation"}` tới mọi Dashboard/app. Mỗi cảnh báo chỉ leo thang một lần, kể cả khi chạy
nhiều bản backend. Gọi điện/SMS cho điều dưỡng trưởng cần nhà cung cấp bên ngoài, chưa tích hợp.

## Múi giờ
Cột thời gian lưu giờ UTC không kèm múi giờ. Thống kê/báo cáo đổi sang `APP_TIMEZONE` một cách tường minh nên kết quả **không phụ thuộc**
múi giờ của PostgreSQL (đã chạy test với UTC, America/Los_Angeles và Asia/Ho_Chi_Minh).

## Đã làm / chưa làm so với hồ sơ
Đã có: organizations, facilities, users (quản lý đầy đủ), patients (mã giả danh), rooms, cameras, edge-devices (đăng ký + heartbeat + config),
ai-models (manifest), behavior-events, alerts, care-logs, notifications (WebSocket), audit-logs, settings, stats/reports (CSV), leo thang cảnh báo;
multi-tenant theo `organizationId` ở mọi truy vấn; JWT + refresh token xoay vòng, kiểm tra tài khoản còn hoạt động ở MỌI request;
token riêng từng thiết bị (không dùng API key chung); rate limit đăng nhập/đăng ký; chống CSV injection.

Chưa có (nên làm trước khi dùng thật): PostgreSQL Row-Level Security; bảng roles/permissions chi tiết (hiện dùng 3 role
ADMIN/NURSE/FAMILY); wards/subscriptions (schema có Ward, chưa có API); đăng nhập hai lớp (2FA) và refresh token qua cookie httpOnly;
gọi điện/SMS khi leo thang; role FAMILY chưa dùng được
(chưa có quy tắc gắn người nhà với bệnh nhân nên bị chặn khỏi dữ liệu cảnh báo); Redis/BullMQ; lưu ảnh lên S3 (đang lưu ổ đĩa
qua `StorageService`); push notification FCM/APNs; mã hoá dữ liệu lưu trữ; chính sách xoá dữ liệu theo thời hạn;
HTTPS (đặt sau reverse proxy có TLS, và cấu hình `trust proxy` nếu muốn rate limit theo IP thật).
Backend không thay thế chuông gọi y tá hay quy trình cấp cứu.
