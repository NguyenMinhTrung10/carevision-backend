import 'dotenv/config';
import * as bcrypt from 'bcryptjs';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './src/generated/prisma/client';

async function main() {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error('Không tìm thấy DATABASE_URL trong file .env');
  }

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
  });

  try {
    const email = 'admin@carevision.local';
    const password = 'CareVision@2026';

    const user = await prisma.user.findUnique({
      where: { email },
    });

    if (!user) {
      throw new Error(`Không tìm thấy tài khoản ${email}`);
    }

    const passwordHash = await bcrypt.hash(password, 12);

    await prisma.user.update({
      where: { email },
      data: { passwordHash },
    });

    console.log('Reset mật khẩu thành công!');
    console.log('Email:', email);
    console.log('Password:', password);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error('Lỗi:', error);
  process.exitCode = 1;
});
