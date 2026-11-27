/**
 * E2E chạy trên PostgreSQL thật. Mỗi lần chạy tự tạo tổ chức riêng (không xoá dữ liệu có sẵn).
 * Chuẩn bị: tạo DB test, `DATABASE_URL=... npx prisma db push`, rồi `DATABASE_URL=... npm run test:e2e`.
 */
process.env.JWT_SECRET ??= 'test-secret-test-secret-test-secret-123456';
process.env.STORAGE_DIR = require('os').tmpdir() + '/cv-e2e-' + Date.now();

import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes } from 'crypto';
import request from 'supertest';
import WebSocket from 'ws';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PrismaService } from '../src/database/prisma.service';

const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const uid = () => randomBytes(4).toString('hex');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);

describe('CareVision backend (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let http: ReturnType<typeof request>;
  let port: number;
  const run = uid();
  const PASSWORD = 'Str0ng-Passw0rd!';

  const ids: Record<string, string> = {};
  let adminToken: string, nurseToken: string, otherNurseToken: string, familyToken: string;
  let refreshToken: string;
  let deviceToken: string;
  let regCode: string;
  let alertId: string;
  const eventId = `EVT-${run}01`;

  const eventBody = (id: string, extra: object = {}) => ({
    event_id: id, device_id: `EDGE-${run}`, camera_id: `CAM-${run}`, room_id: `ROOM-${run}`,
    event_type: 'fall_detected', severity: 'critical', confidence: 0.91,
    model: { name: 'fall_rule', version: '0.1.0' }, occurred_at: new Date().toISOString(), ...extra,
  });
  const login = (email: string) => http.post('/api/v1/auth/login').send({ email, password: PASSWORD });

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    configureApp(app);
    await app.listen(0);
    port = app.getHttpServer().address().port;
    http = request(app.getHttpServer());
    prisma = app.get(PrismaService);

    const hash = await bcrypt.hash(PASSWORD, 4);
    const mkOrg = async (tag: string) => {
      const org = await prisma.organization.create({ data: { name: `Org ${tag} ${run}` } });
      const fac = await prisma.facility.create({ data: { organizationId: org.id, name: 'F' } });
      return { org, fac };
    };
    const a = await mkOrg('A');
    const b = await mkOrg('B');
    ids.orgA = a.org.id; ids.orgB = b.org.id; ids.facA = a.fac.id;
    const room = await prisma.room.create({ data: { organizationId: a.org.id, facilityId: a.fac.id, code: `ROOM-${run}`, name: 'Phòng test' } });
    regCode = 'TESTCODE23';
    const dev = await prisma.edgeDevice.create({
      data: {
        organizationId: a.org.id, facilityId: a.fac.id, deviceCode: `EDGE-${run}`,
        registrationCodeHash: sha(regCode), registrationExpiresAt: new Date(Date.now() + 3600_000),
      },
    });
    ids.devA = dev.id;
    await prisma.camera.create({
      data: { organizationId: a.org.id, facilityId: a.fac.id, roomId: room.id, edgeDeviceId: dev.id, code: `CAM-${run}`, name: 'Cam test' },
    });
    await prisma.aiModel.upsert({
      where: { name_version: { name: 'fall_rule', version: '0.1.0' } }, update: {}, create: { name: 'fall_rule', version: '0.1.0' },
    });
    const mkUser = (org: string, email: string, role: 'ADMIN' | 'NURSE' | 'FAMILY') =>
      prisma.user.create({ data: { organizationId: org, email: `${email}.${run}@t.local`, passwordHash: hash, fullName: email, role } });
    await mkUser(a.org.id, 'admin', 'ADMIN');
    await mkUser(a.org.id, 'nurse', 'NURSE');
    await mkUser(a.org.id, 'family', 'FAMILY');
    await mkUser(b.org.id, 'othernurse', 'NURSE');

    adminToken = (await login(`admin.${run}@t.local`)).body.access_token;
    const nurseLogin = await login(`nurse.${run}@t.local`);
    nurseToken = nurseLogin.body.access_token;
    refreshToken = nurseLogin.body.refresh_token;
    otherNurseToken = (await login(`othernurse.${run}@t.local`)).body.access_token;
    familyToken = (await login(`family.${run}@t.local`)).body.access_token;
  });

  afterAll(async () => {
    const orgIds = [ids.orgA, ids.orgB].filter(Boolean);
    if (orgIds.length) await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    await app.close();
  });

  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

  it('health ok', async () => {
    const r = await http.get('/health').expect(200);
    expect(r.body.status).toBe('healthy');
  });

  describe('auth', () => {
    it('sai mật khẩu -> 401', async () => {
      await login(`nurse.${run}@t.local`).send({ email: `nurse.${run}@t.local`, password: 'wrong-wrong-wrong' }).expect(401);
    });
    it('không token -> 401, token rác -> 401', async () => {
      await http.get('/api/v1/alerts').expect(401);
      await http.get('/api/v1/alerts').set(bearer('abc.def.ghi')).expect(401);
    });
    it('device token không dùng được như user token (và ngược lại)', async () => {
      await http.get('/api/v1/alerts').set('X-Device-Token', 'cvd_xxxxxxxxxxxxxxxxxxxxxxxxxxxx').expect(401);
      await http.post('/api/v1/devices/heartbeat').set(bearer(nurseToken)).send({}).expect(401);
    });
    it('refresh xoay vòng; dùng lại token cũ -> 401 và thu hồi cả phiên', async () => {
      const r1 = await http.post('/api/v1/auth/refresh').send({ refresh_token: refreshToken }).expect(200);
      expect(r1.body.refresh_token).not.toBe(refreshToken);
      await http.post('/api/v1/auth/refresh').send({ refresh_token: refreshToken }).expect(401); // reuse
      await http.post('/api/v1/auth/refresh').send({ refresh_token: r1.body.refresh_token }).expect(401); // đã bị thu hồi
    });
    it('/auth/me', async () => {
      const r = await http.get('/api/v1/auth/me').set(bearer(nurseToken)).expect(200);
      expect(r.body.role).toBe('nurse');
    });
  });

  describe('thiết bị', () => {
    it('đăng ký sai mã -> 401', async () => {
      await http.post('/api/v1/devices/register').send({ device_id: `EDGE-${run}`, registration_code: 'WRONGCODE1' }).expect(401);
    });
    it('đăng ký đúng mã -> cấp token; dùng lại mã -> 401', async () => {
      const r = await http.post('/api/v1/devices/register').send({ device_id: `EDGE-${run}`, registration_code: regCode, firmware_version: '1.0.0' }).expect(200);
      deviceToken = r.body.device_token;
      expect(deviceToken).toMatch(/^cvd_/);
      expect(r.body.organization_id).toBe(ids.orgA);
      await http.post('/api/v1/devices/register').send({ device_id: `EDGE-${run}`, registration_code: regCode }).expect(401);
    });
    it('heartbeat, config, manifest', async () => {
      await http.post('/api/v1/devices/heartbeat').set('X-Device-Token', deviceToken).send({ firmware_version: '1.0.1' }).expect(200);
      const cfg = await http.get('/api/v1/devices/config').set('X-Device-Token', deviceToken).expect(200);
      expect(cfg.body.cameras[0].camera_id).toBe(`CAM-${run}`);
      expect(JSON.stringify(cfg.body)).not.toMatch(/rtsp/i);
      const man = await http.get('/api/v1/models/manifest').set('X-Device-Token', deviceToken).expect(200);
      expect(man.body.models.length).toBeGreaterThan(0);
      await http.post('/api/v1/cameras/status').set('X-Device-Token', deviceToken).send({ camera_id: `CAM-${run}`, status: 'online' }).expect(200);
    });
  });

  describe('events', () => {
    it('thiếu token -> 401; payload sai -> 400', async () => {
      await http.post('/api/v1/events').send(eventBody(eventId)).expect(401);
      await http.post('/api/v1/events').set('X-Device-Token', deviceToken).send(eventBody(eventId, { confidence: 5 })).expect(400);
      await http.post('/api/v1/events').set('X-Device-Token', deviceToken).send(eventBody('../evil')).expect(400);
    });
    it('camera lạ -> 404; org giả mạo -> 403; tương lai -> 400', async () => {
      await http.post('/api/v1/events').set('X-Device-Token', deviceToken).send(eventBody(`EVT-${run}x`, { camera_id: 'NOPE' })).expect(404);
      await http.post('/api/v1/events').set('X-Device-Token', deviceToken).send(eventBody(`EVT-${run}y`, { organization_id: ids.orgB })).expect(403);
      await http.post('/api/v1/events').set('X-Device-Token', deviceToken).send(eventBody(`EVT-${run}z`, { occurred_at: new Date(Date.now() + 3600_000).toISOString() })).expect(400);
    });
    it('hợp lệ -> 201 + tạo alert; gửi lại -> 200 duplicate', async () => {
      const r = await http.post('/api/v1/events').set('X-Device-Token', deviceToken).send(eventBody(eventId)).expect(201);
      expect(r.body.alert_id).toBeTruthy();
      alertId = r.body.alert_id;
      const d = await http.post('/api/v1/events').set('X-Device-Token', deviceToken).send(eventBody(eventId)).expect(200);
      expect(d.body.duplicate).toBe(true);
    });
    it('severity info -> không tạo alert', async () => {
      const r = await http.post('/api/v1/events').set('X-Device-Token', deviceToken).send(eventBody(`EVT-${run}02`, { severity: 'info' })).expect(201);
      expect(r.body.alert_id).toBeNull();
    });
    it('snapshot: không phải JPEG -> 415; JPEG -> 201; xem cần đăng nhập, đúng tổ chức', async () => {
      await http.post(`/api/v1/events/${eventId}/snapshot`).set('X-Device-Token', deviceToken).attach('file', Buffer.from('not a jpeg'), 'a.jpg').expect(415);
      await http.post(`/api/v1/events/${eventId}/snapshot`).set('X-Device-Token', deviceToken).attach('file', JPEG, 'a.jpg').expect(201);
      await http.get(`/api/v1/events/${eventId}/snapshot`).expect(401);
      const ok = await http.get(`/api/v1/events/${eventId}/snapshot`).set(bearer(nurseToken)).buffer(true).parse((res, cb) => {
        const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
      }).expect(200);
      expect(Buffer.compare(ok.body, JPEG)).toBe(0);
      await http.get(`/api/v1/events/${eventId}/snapshot`).set(bearer(otherNurseToken)).expect(404);
      await http.get(`/api/v1/events/${eventId}/snapshot`).set(bearer(familyToken)).expect(403);
    });
  });

  describe('alerts + phân quyền + tách tổ chức', () => {
    it('nurse thấy alert, tổ chức khác không thấy, family bị chặn', async () => {
      const mine = await http.get('/api/v1/alerts?status=pending').set(bearer(nurseToken)).expect(200);
      expect(mine.body.some((a: any) => a.alert_id === alertId)).toBe(true);
      const a = mine.body.find((x: any) => x.alert_id === alertId);
      expect(a.event.snapshot_url).toBe(`/api/v1/events/${eventId}/snapshot`);
      expect(a.event.room.code).toBe(`ROOM-${run}`);
      const other = await http.get('/api/v1/alerts').set(bearer(otherNurseToken)).expect(200);
      expect(other.body.some((x: any) => x.alert_id === alertId)).toBe(false);
      await http.get(`/api/v1/alerts/${alertId}`).set(bearer(otherNurseToken)).expect(404);
      await http.get('/api/v1/alerts').set(bearer(familyToken)).expect(403);
    });
    it('tổ chức khác không đổi được trạng thái alert', async () => {
      await http.patch(`/api/v1/alerts/${alertId}/status`).set(bearer(otherNurseToken)).send({ status: 'acknowledged' }).expect(404);
    });
    it('luồng trạng thái: ack -> ack lại 409 -> resolved -> resolved lại 409', async () => {
      const r = await http.patch(`/api/v1/alerts/${alertId}/status`).set(bearer(nurseToken)).send({ status: 'acknowledged', note: 'Đã đến phòng' }).expect(200);
      expect(r.body.status).toBe('acknowledged');
      await http.patch(`/api/v1/alerts/${alertId}/status`).set(bearer(nurseToken)).send({ status: 'acknowledged' }).expect(409);
      await http.patch(`/api/v1/alerts/${alertId}/status`).set(bearer(nurseToken)).send({ status: 'resolved' }).expect(200);
      await http.patch(`/api/v1/alerts/${alertId}/status`).set(bearer(nurseToken)).send({ status: 'false_alarm' }).expect(409);
      await http.patch(`/api/v1/alerts/${alertId}/status`).set(bearer(nurseToken)).send({ status: 'hack' }).expect(400);
    });
    it('care-logs ghi lại 2 thao tác', async () => {
      const r = await http.get(`/api/v1/alerts/${alertId}/care-logs`).set(bearer(nurseToken)).expect(200);
      expect(r.body.map((l: any) => l.action)).toEqual(['alert.acknowledged', 'alert.resolved']);
      await http.get(`/api/v1/alerts/${alertId}/care-logs`).set(bearer(otherNurseToken)).expect(404);
    });
    it('audit log: admin xem được, nurse bị chặn', async () => {
      const r = await http.get('/api/v1/audit-logs?limit=200').set(bearer(adminToken)).expect(200);
      const actions = r.body.map((x: any) => x.action);
      expect(actions).toEqual(expect.arrayContaining(['auth.login', 'auth.login_failed', 'device.register', 'snapshot.view', 'alert.acknowledged']));
      await http.get('/api/v1/audit-logs').set(bearer(nurseToken)).expect(403);
    });
  });

  describe('quản trị', () => {
    it('admin tạo thiết bị -> nhận mã đăng ký; nurse không được', async () => {
      await http.post('/api/v1/edge-devices').set(bearer(nurseToken)).send({ facility_id: ids.facA, device_code: `NEW-${run}` }).expect(403);
      const r = await http.post('/api/v1/edge-devices').set(bearer(adminToken)).send({ facility_id: ids.facA, device_code: `NEW-${run}` }).expect(201);
      expect(r.body.registration_code).toHaveLength(10);
      await http.post('/api/v1/edge-devices').set(bearer(adminToken)).send({ facility_id: ids.facA, device_code: `NEW-${run}` }).expect(409);
      const list = await http.get('/api/v1/edge-devices').set(bearer(adminToken)).expect(200);
      expect(JSON.stringify(list.body)).not.toMatch(/hash|token/i);
    });
    it('không tạo thiết bị trong facility của tổ chức khác', async () => {
      const orgBFac = await prisma.facility.findFirstOrThrow({ where: { organizationId: ids.orgB } });
      await http.post('/api/v1/edge-devices').set(bearer(adminToken)).send({ facility_id: orgBFac.id, device_code: `X-${run}` }).expect(404);
    });
    it('admin tạo user (email trùng -> 409, mật khẩu yếu -> 400)', async () => {
      await http.post('/api/v1/users').set(bearer(adminToken)).send({ email: `n2.${run}@t.local`, password: PASSWORD, full_name: 'N2', role: 'NURSE' }).expect(201);
      await http.post('/api/v1/users').set(bearer(adminToken)).send({ email: `n2.${run}@t.local`, password: PASSWORD, full_name: 'N2', role: 'NURSE' }).expect(409);
      await http.post('/api/v1/users').set(bearer(adminToken)).send({ email: `n3.${run}@t.local`, password: '123', full_name: 'N3', role: 'NURSE' }).expect(400);
      const list = await http.get('/api/v1/users').set(bearer(adminToken)).expect(200);
      expect(JSON.stringify(list.body)).not.toMatch(/passwordHash|password_hash/);
    });
  });

  describe('websocket', () => {
    const connect = () => new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const nextMsg = (ws: WebSocket, ms = 3000) =>
      new Promise<any>((res, rej) => {
        const t = setTimeout(() => rej(new Error('timeout')), ms);
        ws.once('message', (d) => { clearTimeout(t); res(JSON.parse(d.toString())); });
      });
    const closeCode = (ws: WebSocket) => new Promise<number>((res) => ws.once('close', (c) => res(c)));

    it('token sai -> bị đóng 4401', async () => {
      const ws = connect();
      await new Promise((r) => ws.once('open', r));
      const closed = closeCode(ws);
      ws.send(JSON.stringify({ type: 'auth', token: 'bad' }));
      expect(await closed).toBe(4401);
    });
    it('chưa auth mà gửi dữ liệu -> bị đóng', async () => {
      const ws = connect();
      await new Promise((r) => ws.once('open', r));
      const closed = closeCode(ws);
      ws.send(JSON.stringify({ type: 'ping' }));
      expect(await closed).toBe(4401);
    });
    it('chỉ nhận cảnh báo của tổ chức mình', async () => {
      const mine = connect(); const other = connect();
      await Promise.all([new Promise((r) => mine.once('open', r)), new Promise((r) => other.once('open', r))]);
      mine.send(JSON.stringify({ type: 'auth', token: nurseToken }));
      other.send(JSON.stringify({ type: 'auth', token: otherNurseToken }));
      expect((await nextMsg(mine)).type).toBe('auth_ok');
      expect((await nextMsg(other)).type).toBe('auth_ok');

      const gotMine = nextMsg(mine);
      let otherGot = false;
      other.on('message', () => { otherGot = true; });
      await http.post('/api/v1/events').set('X-Device-Token', deviceToken).send(eventBody(`EVT-${run}ws`)).expect(201);
      const msg = await gotMine;
      expect(msg.type).toBe('alert');
      expect(msg.data.event.event_id).toBe(`EVT-${run}ws`);
      await new Promise((r) => setTimeout(r, 400));
      expect(otherGot).toBe(false);
      mine.close(); other.close();
    });
  });

  describe('thu hồi thiết bị', () => {
    it('revoke -> token thiết bị không còn dùng được', async () => {
      await http.post(`/api/v1/edge-devices/${ids.devA}/revoke`).set(bearer(adminToken)).expect(200);
      await http.post('/api/v1/events').set('X-Device-Token', deviceToken).send(eventBody(`EVT-${run}99`)).expect(401);
    });
  });
});
