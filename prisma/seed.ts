/* Tạo dữ liệu demo: 1 tổ chức, 1 cơ sở, 1 phòng, 1 camera, 1 Edge Box đã có token, 2 tài khoản. */
import 'dotenv/config';
import { createHash, randomBytes } from 'crypto';
import * as bcrypt from 'bcryptjs';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const token = (n: number) => randomBytes(n).toString('base64url');

async function main() {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString:
        process.env.DATABASE_URL ?? 'postgresql://carevision:carevision@localhost:5432/carevision',
    }),
  });

  if (await prisma.organization.findFirst({ where: { name: 'Demo Hospital' } })) {
    console.log('Đã có dữ liệu demo, bỏ qua. (Tạo thiết bị mới bằng POST /api/v1/edge-devices)');
    await prisma.$disconnect();
    return;
  }

  const adminPassword = process.env.SEED_PASSWORD ?? token(9);
  const hash = await bcrypt.hash(adminPassword, 12);
  const deviceToken = 'cvd_' + token(32);

  const org = await prisma.organization.create({ data: { name: 'Demo Hospital' } });
  const facility = await prisma.facility.create({ data: { organizationId: org.id, name: 'Cơ sở chính' } });
  const room = await prisma.room.create({
    data: { organizationId: org.id, facilityId: facility.id, code: 'ROOM-101', name: 'Phòng 101' },
  });
  const device = await prisma.edgeDevice.create({
    data: {
      organizationId: org.id, facilityId: facility.id, deviceCode: 'EDGE-HCM-001',
      status: 'ONLINE', tokenHash: sha256(deviceToken),
    },
  });
  await prisma.camera.create({
    data: {
      organizationId: org.id, facilityId: facility.id, roomId: room.id, edgeDeviceId: device.id,
      code: 'CAM-001', name: 'Camera phòng 101',
    },
  });
  await prisma.user.createMany({
    data: [
      { organizationId: org.id, email: 'admin@carevision.local', passwordHash: hash, fullName: 'Quản trị viên', role: 'ADMIN' },
      { organizationId: org.id, email: 'nurse@carevision.local', passwordHash: hash, fullName: 'Điều dưỡng trực', role: 'NURSE' },
    ],
  });
  await prisma.aiModel.upsert({
    where: { name_version: { name: 'fall_rule', version: '0.1.0' } },
    update: {},
    create: { name: 'fall_rule', version: '0.1.0', description: 'Luật té ngã trên keypoints (prototype)' },
  });

  console.log('\n=== Seed xong (chỉ dùng cho DEV) ===');
  console.log('Admin : admin@carevision.local');
  console.log('Nurse : nurse@carevision.local');
  console.log('Mật khẩu (cả hai):', adminPassword);
  console.log('Device token cho AI Engine (đặt vào DEVICE_TOKEN trong .env của engine):');
  console.log(deviceToken);
  console.log('Token chỉ hiện một lần. Mất thì tạo thiết bị mới hoặc seed lại DB.\n');
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
