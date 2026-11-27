/** E2E cho các tính năng quản trị, bệnh nhân, cài đặt, leo thang, thống kê và xuất CSV. */
process.env.JWT_SECRET ??= 'test-secret-test-secret-test-secret-123456';
process.env.STORAGE_DIR = require('os').tmpdir() + '/cv-e2e-f-' + Date.now();
process.env.ESCALATION_CHECK_MS = '0'; // test tự gọi runOnce()

import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes } from 'crypto';
import request from 'supertest';
import WebSocket from 'ws';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PrismaService } from '../src/database/prisma.service';
import { EscalationService } from '../src/modules/alerts/escalation.service';

const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const uid = () => randomBytes(4).toString('hex');
const TZ = 'Asia/Ho_Chi_Minh';
const localDate = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const localHour = (d: Date) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hour12: false }).format(d)) % 24;

describe('Tính năng mở rộng (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let http: ReturnType<typeof request>;
  let jwt: JwtService;
  let esc: EscalationService;
  let port: number;
  const run = uid();
  const PASSWORD = 'Str0ng-Passw0rd!';
  const ids: Record<string, string> = {};
  const tok: Record<string, string> = {};
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const DEVICE_TOKEN = `cvd_${randomBytes(24).toString('base64url')}`;
  const login = (email: string, password = PASSWORD) => http.post('/api/v1/auth/login').send({ email, password });
  const sign = (u: { id: string; organizationId: string; role: string }) => jwt.signAsync({ sub: u.id, org: u.organizationId, role: u.role, typ: 'user' }, { expiresIn: 900 });

  const eventBody = (id: string, extra: object = {}) => ({
    event_id: id, camera_id: `CAM-${run}`, event_type: 'fall_detected', severity: 'critical', confidence: 0.9,
    model: { name: 'fall_rule', version: '0.1.0' }, occurred_at: new Date().toISOString(), ...extra,
  });
  const postEvent = (id: string, extra: object = {}) => http.post('/api/v1/events').set('X-Device-Token', DEVICE_TOKEN).send(eventBody(id, extra));

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    configureApp(app);
    await app.listen(0);
    port = app.getHttpServer().address().port;
    http = request(app.getHttpServer());
    prisma = app.get(PrismaService);
    jwt = app.get(JwtService);
    esc = app.get(EscalationService);

    const hash = await bcrypt.hash(PASSWORD, 4);
    const orgA = await prisma.organization.create({ data: { name: `FA ${run}` } });
    const orgB = await prisma.organization.create({ data: { name: `FB ${run}` } });
    ids.orgA = orgA.id; ids.orgB = orgB.id;
    const fac = await prisma.facility.create({ data: { organizationId: orgA.id, name: 'F' } });
    ids.fac = fac.id;
    const room = await prisma.room.create({ data: { organizationId: orgA.id, facilityId: fac.id, code: `R1-${run}`, name: '=HYPERLINK("http://evil","x")' } });
    const room2 = await prisma.room.create({ data: { organizationId: orgA.id, facilityId: fac.id, code: `R2-${run}`, name: 'Phòng 2' } });
    ids.room = room.id; ids.room2 = room2.id;
    const dev = await prisma.edgeDevice.create({
      data: { organizationId: orgA.id, facilityId: fac.id, deviceCode: `EDGE-${run}`, status: 'ONLINE', tokenHash: sha(DEVICE_TOKEN) },
    });
    ids.dev = dev.id;
    const cam = await prisma.camera.create({ data: { organizationId: orgA.id, facilityId: fac.id, roomId: room.id, edgeDeviceId: dev.id, code: `CAM-${run}`, name: 'Cam' } });
    ids.cam = cam.id;
    const spare = await prisma.camera.create({ data: { organizationId: orgA.id, facilityId: fac.id, roomId: room2.id, code: `CAM2-${run}`, name: 'Cam trống' } });
    ids.spareCam = spare.id;

    const mk = (org: string, name: string, role: 'ADMIN' | 'NURSE' | 'FAMILY') =>
      prisma.user.create({ data: { organizationId: org, email: `${name}.${run}@t.local`, passwordHash: hash, fullName: name, role } });
    const admin = await mk(orgA.id, 'admin', 'ADMIN');
    const nurse = await mk(orgA.id, 'nurse', 'NURSE');
    const nurse2 = await mk(orgA.id, 'nurse2', 'NURSE');
    const family = await mk(orgA.id, 'family', 'FAMILY');
    const adminB = await mk(orgB.id, 'adminb', 'ADMIN');
    Object.assign(ids, { admin: admin.id, nurse: nurse.id, nurse2: nurse2.id });
    tok.admin = await sign(admin); tok.nurse = await sign(nurse); tok.nurse2 = await sign(nurse2);
    tok.family = await sign(family); tok.adminB = await sign(adminB);
  });

  afterAll(async () => {
    await prisma.organization.deleteMany({ where: { id: { in: [ids.orgA, ids.orgB].filter(Boolean) } } });
    await app.close();
  });

  describe('quản lý người dùng', () => {
    it('đổi tên/vai trò; không tự khoá hay tự hạ quyền; tổ chức khác không đụng được', async () => {
      const r = await http.patch(`/api/v1/users/${ids.nurse2}`).set(bearer(tok.admin)).send({ full_name: 'Nurse Hai' }).expect(200);
      expect(r.body.full_name).toBe('Nurse Hai');
      await http.patch(`/api/v1/users/${ids.admin}`).set(bearer(tok.admin)).send({ active: false }).expect(400);
      await http.patch(`/api/v1/users/${ids.admin}`).set(bearer(tok.admin)).send({ role: 'NURSE' }).expect(400);
      await http.patch(`/api/v1/users/${ids.nurse2}`).set(bearer(tok.adminB)).send({ active: false }).expect(404);
      await http.patch(`/api/v1/users/${ids.nurse2}`).set(bearer(tok.nurse)).send({ active: false }).expect(403);
    });

    it('khoá tài khoản: token đang dùng bị từ chối NGAY, đăng nhập bị chặn, WebSocket bị đóng; mở khoá dùng lại được', async () => {
      const lg = await login(`nurse2.${run}@t.local`).expect(200);
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      await new Promise((r) => ws.once('open', r));
      ws.send(JSON.stringify({ type: 'auth', token: lg.body.access_token }));
      await new Promise((r) => ws.once('message', r));
      const closed = new Promise<number>((res) => ws.once('close', (c) => res(c)));

      await http.get('/api/v1/alerts').set(bearer(lg.body.access_token)).expect(200);
      await http.patch(`/api/v1/users/${ids.nurse2}`).set(bearer(tok.admin)).send({ active: false }).expect(200);
      await http.get('/api/v1/alerts').set(bearer(lg.body.access_token)).expect(401);
      expect(await closed).toBe(4401);
      await http.post('/api/v1/auth/refresh').send({ refresh_token: lg.body.refresh_token }).expect(401);
      await login(`nurse2.${run}@t.local`).expect(401);

      await http.patch(`/api/v1/users/${ids.nurse2}`).set(bearer(tok.admin)).send({ active: true }).expect(200);
      await login(`nurse2.${run}@t.local`).expect(200);
    });

    it('đặt lại mật khẩu: mật khẩu cũ và phiên cũ vô hiệu', async () => {
      const lg = await login(`nurse2.${run}@t.local`).expect(200);
      await http.post(`/api/v1/users/${ids.nurse2}/reset-password`).set(bearer(tok.admin)).send({ password: '123' }).expect(400);
      await http.post(`/api/v1/users/${ids.nurse2}/reset-password`).set(bearer(tok.admin)).send({ password: 'Mat-Khau-Moi-2026' }).expect(204);
      await http.post('/api/v1/auth/refresh').send({ refresh_token: lg.body.refresh_token }).expect(401);
      await login(`nurse2.${run}@t.local`, PASSWORD).expect(401);
      await login(`nurse2.${run}@t.local`, 'Mat-Khau-Moi-2026').expect(200);
    });
  });

  describe('bệnh nhân (mã giả danh)', () => {
    let patientId: string;
    it('chỉ nhận mã giả danh hợp lệ, không trùng, không gán phòng của tổ chức khác', async () => {
      await http.post('/api/v1/patients').set(bearer(tok.nurse)).send({ pseudonym_code: 'Nguyen Van A' }).expect(400);
      const r = await http.post('/api/v1/patients').set(bearer(tok.nurse)).send({ pseudonym_code: `BN-${run}`, room_id: ids.room }).expect(201);
      patientId = r.body.id;
      expect(r.body.room_code).toBe(`R1-${run}`);
      await http.post('/api/v1/patients').set(bearer(tok.nurse)).send({ pseudonym_code: `BN-${run}` }).expect(409);
      const orgBRoom = await prisma.room.create({ data: { organizationId: ids.orgB, facilityId: (await prisma.facility.create({ data: { organizationId: ids.orgB, name: 'FB' } })).id, code: `RB-${run}`, name: 'RB' } });
      await http.post('/api/v1/patients').set(bearer(tok.nurse)).send({ pseudonym_code: `BN2-${run}`, room_id: orgBRoom.id }).expect(404);
      await http.get('/api/v1/patients').set(bearer(tok.family)).expect(403);
    });
    it('chuyển phòng, bỏ gán phòng; cảnh báo hiển thị mã bệnh nhân trong phòng', async () => {
      const ev = await postEvent(`EVT-${run}p1`).expect(201);
      const a = await http.get(`/api/v1/alerts/${ev.body.alert_id}`).set(bearer(tok.nurse)).expect(200);
      expect(a.body.event.patients).toContain(`BN-${run}`);
      await http.patch(`/api/v1/patients/${patientId}`).set(bearer(tok.nurse)).send({ room_id: null }).expect(200);
      const b = await http.get(`/api/v1/alerts/${ev.body.alert_id}`).set(bearer(tok.nurse)).expect(200);
      expect(b.body.event.patients).toEqual([]);
    });
    it('chỉ admin được xoá', async () => {
      await http.delete(`/api/v1/patients/${patientId}`).set(bearer(tok.nurse)).expect(403);
      await http.delete(`/api/v1/patients/${patientId}`).set(bearer(tok.adminB)).expect(404);
      await http.delete(`/api/v1/patients/${patientId}`).set(bearer(tok.admin)).expect(204);
    });
  });

  describe('phòng và camera', () => {
    it('không xoá phòng/camera còn lịch sử; xoá được cái trống; tắt camera phản ánh vào config thiết bị', async () => {
      await http.delete(`/api/v1/rooms/${ids.room}`).set(bearer(tok.admin)).expect(409);
      await http.delete(`/api/v1/cameras/${ids.cam}`).set(bearer(tok.admin)).expect(409);
      await http.patch(`/api/v1/cameras/${ids.cam}`).set(bearer(tok.admin)).send({ enabled: false }).expect(200);
      const cfg = await http.get('/api/v1/devices/config').set('X-Device-Token', DEVICE_TOKEN).expect(200);
      expect(cfg.body.cameras.find((c: any) => c.camera_id === `CAM-${run}`).enabled).toBe(false);
      await http.patch(`/api/v1/cameras/${ids.cam}`).set(bearer(tok.admin)).send({ enabled: true }).expect(200);

      await http.patch(`/api/v1/cameras/${ids.spareCam}`).set(bearer(tok.admin)).send({ edge_device_id: ids.dev, room_id: ids.room2 }).expect(200);
      await http.patch(`/api/v1/cameras/${ids.spareCam}`).set(bearer(tok.admin)).send({ edge_device_id: null }).expect(200);
      await http.patch(`/api/v1/cameras/${ids.spareCam}`).set(bearer(tok.adminB)).send({ name: 'hack' }).expect(404);
      await http.delete(`/api/v1/cameras/${ids.spareCam}`).set(bearer(tok.admin)).expect(204);
      await http.delete(`/api/v1/rooms/${ids.room2}`).set(bearer(tok.admin)).expect(204);
    });
    it('đổi tên phòng, trùng mã -> 409; đổi tên cơ sở', async () => {
      await http.patch(`/api/v1/rooms/${ids.room}`).set(bearer(tok.admin)).send({ name: 'Phòng chính' }).expect(200);
      const r3 = await http.post('/api/v1/rooms').set(bearer(tok.admin)).send({ facility_id: ids.fac, code: `R3-${run}`, name: 'P3' }).expect(201);
      await http.patch(`/api/v1/rooms/${r3.body.id}`).set(bearer(tok.admin)).send({ code: `R1-${run}` }).expect(409);
      await http.patch(`/api/v1/facilities/${ids.fac}`).set(bearer(tok.admin)).send({ name: 'Cơ sở chính' }).expect(200);
      await http.patch(`/api/v1/facilities/${ids.fac}`).set(bearer(tok.adminB)).send({ name: 'x' }).expect(404);
      await http.patch(`/api/v1/rooms/${ids.room}`).set(bearer(tok.admin)).send({ name: '=HYPERLINK("http://evil","x")' }).expect(200);
    });
  });

  describe('cài đặt + leo thang', () => {
    it('nurse xem được, chỉ admin sửa; giá trị 1-29 bị từ chối', async () => {
      await http.get('/api/v1/settings').set(bearer(tok.nurse)).expect(200);
      await http.patch('/api/v1/settings').set(bearer(tok.nurse)).send({ escalation_seconds: 60 }).expect(403);
      await http.patch('/api/v1/settings').set(bearer(tok.admin)).send({ escalation_seconds: 10 }).expect(400);
      await http.patch('/api/v1/settings').set(bearer(tok.admin)).send({ escalation_seconds: 99999 }).expect(400);
      await http.patch('/api/v1/settings').set(bearer(tok.admin)).send({ escalation_seconds: 60 }).expect(200);
    });

    it('leo thang đúng một lần, chỉ cảnh báo nghiêm trọng chưa tiếp nhận và đã quá hạn; phát realtime', async () => {
      const mkAlert = async (id: string, severity: string, ageSec: number) => {
        const r = await postEvent(id, { severity }).expect(201);
        if (r.body.alert_id) await prisma.alert.update({ where: { id: r.body.alert_id }, data: { createdAt: new Date(Date.now() - ageSec * 1000) } });
        return r.body.alert_id as string | null;
      };
      const due = await mkAlert(`EVT-${run}e1`, 'critical', 120);       // quá hạn 60s -> leo thang
      const fresh = await mkAlert(`EVT-${run}e2`, 'critical', 10);      // chưa tới hạn
      const warn = await mkAlert(`EVT-${run}e3`, 'warning', 600);       // không nghiêm trọng
      const acked = await mkAlert(`EVT-${run}e4`, 'critical', 600);     // đã tiếp nhận
      await http.patch(`/api/v1/alerts/${acked}/status`).set(bearer(tok.nurse)).send({ status: 'acknowledged' }).expect(200);
      // dọn các cảnh báo pending quá hạn từ test trước (p1) để số đếm chính xác
      await prisma.alert.updateMany({ where: { organizationId: ids.orgA, id: { notIn: [due!, fresh!, warn!, acked!] } }, data: { status: 'RESOLVED' } });

      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      await new Promise((r) => ws.once('open', r));
      ws.send(JSON.stringify({ type: 'auth', token: tok.nurse }));
      await new Promise((r) => ws.once('message', r));
      const got = new Promise<any>((res) => ws.once('message', (d) => res(JSON.parse(d.toString()))));

      expect(await esc.runOnce()).toBe(1);
      const msg = await got;
      expect(msg.type).toBe('escalation');
      expect(msg.data.alert_id).toBe(due);
      expect(msg.data.escalated_at).toBeTruthy();
      expect(await esc.runOnce()).toBe(0); // không leo thang lần hai

      const logs = await http.get(`/api/v1/alerts/${due}/care-logs`).set(bearer(tok.nurse)).expect(200);
      expect(logs.body.map((l: any) => l.action)).toContain('alert.escalated');
      for (const id of [fresh, warn, acked]) {
        const a = await http.get(`/api/v1/alerts/${id}`).set(bearer(tok.nurse)).expect(200);
        expect(a.body.escalated_at).toBeNull();
      }
      await prisma.organization.update({ where: { id: ids.orgA }, data: { escalationSeconds: 0 } });
      await prisma.alert.update({ where: { id: fresh! }, data: { createdAt: new Date(Date.now() - 3600_000) } });
      expect(await esc.runOnce()).toBe(0); // tắt leo thang -> không làm gì
      ws.close();
    });
  });

  describe('thống kê + xuất CSV', () => {
    const mkStat = async (n: string, status: 'PENDING' | 'ACKNOWLEDGED' | 'RESOLVED' | 'FALSE_ALARM', createdAt: Date, responseSec?: number) => {
      const ev = await prisma.behaviorEvent.create({
        data: {
          eventId: `EVT-${run}s${n}`, organizationId: ids.orgA, facilityId: ids.fac, roomId: ids.room, cameraId: ids.cam, deviceId: ids.dev,
          eventType: 'fall_detected', severity: 'CRITICAL', confidence: 0.8, modelName: 'fall_rule', modelVersion: '0.1.0', occurredAt: createdAt,
        },
      });
      const al = await prisma.alert.create({ data: { organizationId: ids.orgA, behaviorEventId: ev.id, status, createdAt } });
      if (responseSec !== undefined) {
        await prisma.careLog.create({ data: { organizationId: ids.orgA, alertId: al.id, userId: ids.nurse, action: 'alert.' + status.toLowerCase(), createdAt: new Date(createdAt.getTime() + responseSec * 1000) } });
      }
    };
    const orgBDeviceCam = async () => {
      const fac = await prisma.facility.create({ data: { organizationId: ids.orgB, name: 'FS' } });
      const room = await prisma.room.create({ data: { organizationId: ids.orgB, facilityId: fac.id, code: `RS-${run}`, name: 'RS' } });
      const dev = await prisma.edgeDevice.create({ data: { organizationId: ids.orgB, facilityId: fac.id, deviceCode: `EB-${run}` } });
      const cam = await prisma.camera.create({ data: { organizationId: ids.orgB, facilityId: fac.id, roomId: room.id, edgeDeviceId: dev.id, code: `CB-${run}` , name: 'CB' } });
      const ev = await prisma.behaviorEvent.create({ data: { eventId: `EVT-${run}b1`, organizationId: ids.orgB, facilityId: fac.id, roomId: room.id, cameraId: cam.id, deviceId: dev.id, eventType: 'fall_detected', severity: 'CRITICAL', confidence: 0.5, modelName: 'm', modelVersion: '1', occurredAt: new Date() } });
      await prisma.alert.create({ data: { organizationId: ids.orgB, behaviorEventId: ev.id } });
    };

    beforeAll(async () => {
      // Xoá sạch cảnh báo của tổ chức A để số liệu chính xác
      await prisma.alert.deleteMany({ where: { organizationId: ids.orgA } });
      await prisma.behaviorEvent.deleteMany({ where: { organizationId: ids.orgA } });
      const t = Date.now() - 2 * 60_000;
      await mkStat('1', 'PENDING', new Date(Date.now() - 30_000));
      await mkStat('2', 'RESOLVED', new Date(t), 30);
      await mkStat('3', 'FALSE_ALARM', new Date(t), 90);
      await mkStat('4', 'ACKNOWLEDGED', new Date(t), 60);
      await mkStat('5', 'RESOLVED', new Date(Date.now() - 3 * 86_400_000), 45); // 3 ngày trước
      await orgBDeviceCam();
    });

    it('số liệu tổng, tỉ lệ báo sai, thời gian phản hồi, theo ngày/giờ/phòng/camera', async () => {
      const r = await http.get('/api/v1/stats/overview?days=7').set(bearer(tok.nurse)).expect(200);
      const b = r.body;
      expect(b.totals).toMatchObject({ total: 5, pending: 1, acknowledged: 1, resolved: 2, false_alarm: 1, critical: 5 });
      expect(b.false_alarm_rate).toBeCloseTo(1 / 4, 5);       // 1 báo sai / 4 đã xử lý
      expect(b.response_seconds.count).toBe(4);
      expect(b.response_seconds.median).toBeCloseTo(52.5, 3); // [30,45,60,90]
      expect(b.by_day).toHaveLength(7);
      expect(b.by_day[6].date).toBe(localDate(new Date()));
      expect(b.by_day.reduce((s: number, d: any) => s + d.total, 0)).toBe(5);
      expect(b.by_day[6].total).toBe(4);                      // 4 cảnh báo hôm nay (theo giờ địa phương)
      expect(b.by_hour).toHaveLength(24);
      const h = localHour(new Date(Date.now() - 2 * 60_000));
      expect(b.by_hour[h].total).toBeGreaterThanOrEqual(3);
      expect(b.by_room[0]).toMatchObject({ code: `R1-${run}`, total: 5 });
      expect(b.by_camera[0]).toMatchObject({ code: `CAM-${run}`, total: 5, handled: 4, false_alarm: 1 });
      expect(b.by_camera[0].false_alarm_rate).toBeCloseTo(0.25, 5);
    });
    it('days=1 chỉ tính hôm nay; tổ chức khác không lẫn số liệu; family bị chặn; days sai -> 400', async () => {
      const one = await http.get('/api/v1/stats/overview?days=1').set(bearer(tok.admin)).expect(200);
      expect(one.body.totals.total).toBe(4);
      const other = await http.get('/api/v1/stats/overview?days=7').set(bearer(tok.adminB)).expect(200);
      expect(other.body.totals.total).toBe(1);
      await http.get('/api/v1/stats/overview').set(bearer(tok.family)).expect(403);
      await http.get('/api/v1/stats/overview?days=500').set(bearer(tok.admin)).expect(400);
      await http.get('/api/v1/stats/overview').expect(401);
    });
    it('CSV: có BOM + tiêu đề, đúng khoảng ngày, chặn chèn công thức, ghi audit', async () => {
      const today = localDate(new Date());
      const res = await http.get(`/api/v1/reports/alerts.csv?from=${today}&to=${today}`).set(bearer(tok.nurse)).buffer(true)
        .parse((r, cb) => { const c: Buffer[] = []; r.on('data', (x: Buffer) => c.push(x)); r.on('end', () => cb(null, Buffer.concat(c))); }).expect(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.headers['content-disposition']).toContain(`alerts_${today}_${today}.csv`);
      const text = (res.body as Buffer).toString('utf8');
      expect(text.charCodeAt(0)).toBe(0xfeff);
      const lines = text.slice(1).trim().split('\r\n');
      expect(lines[0]).toBe('alert_id,event_id,occurred_at,received_at,room_code,room_name,camera_code,event_type,severity,confidence,model,status,escalated_at,first_response_seconds');
      expect(lines).toHaveLength(1 + 4);                               // 4 cảnh báo hôm nay
      expect(text).toContain(`"'=HYPERLINK(""http://evil"",""x"")"`);   // tên phòng bắt đầu bằng "=" bị vô hiệu hoá
      expect(text).not.toMatch(/,=HYPERLINK/);
      const logs = await http.get('/api/v1/audit-logs?limit=200').set(bearer(tok.admin)).expect(200);
      expect(logs.body.map((l: any) => l.action)).toContain('report.export');
    });
    it('CSV: khoảng ngày sai/quá dài/thiếu quyền bị từ chối', async () => {
      await http.get('/api/v1/reports/alerts.csv?from=2026-02-02&to=2026-01-01').set(bearer(tok.admin)).expect(400);
      await http.get('/api/v1/reports/alerts.csv?from=2024-01-01&to=2026-01-01').set(bearer(tok.admin)).expect(400);
      await http.get('/api/v1/reports/alerts.csv?from=abc&to=def').set(bearer(tok.admin)).expect(400);
      await http.get('/api/v1/reports/alerts.csv?from=2026-01-01&to=2026-01-02').set(bearer(tok.family)).expect(403);
      await http.get('/api/v1/reports/alerts.csv?from=2026-01-01&to=2026-01-02').expect(401);
    });
  });
});
