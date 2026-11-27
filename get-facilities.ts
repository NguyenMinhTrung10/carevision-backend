import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './src/generated/prisma/client';

async function main() {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString: process.env.DATABASE_URL!,
    }),
  });

  try {
    const facilities = await prisma.facility.findMany({
      include: { organization: true },
    });

    console.log(JSON.stringify(
      facilities.map(f => ({
        id: f.id,
        name: f.name,
        organization: f.organization.name,
      })),
      null,
      2
    ));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch(console.error);
