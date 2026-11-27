import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';

async function main() {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString: process.env.DATABASE_URL ?? 'postgresql://carevision:carevision@localhost:5432/carevision',
    }),
  });
  const r = await prisma.organization.deleteMany({ where: { name: 'Demo Hospital' } });
  console.log('Đã xoá', r.count, 'tổ chức demo');
  await prisma.$disconnect();
}
main();
