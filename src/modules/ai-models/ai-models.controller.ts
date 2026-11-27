import { Controller, Get } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { DeviceAuth } from '../../common/decorators/auth.decorator';

@Controller('models')
export class AiModelsController {
  constructor(private readonly prisma: PrismaService) {}

  /** Danh sách model được phép triển khai (hồ sơ: GET /api/v1/models/manifest). */
  @Get('manifest')
  @DeviceAuth()
  async manifest() {
    const models = await this.prisma.aiModel.findMany({
      where: { active: true },
      orderBy: [{ name: 'asc' }, { version: 'asc' }],
    });
    return { models: models.map((m) => ({ name: m.name, version: m.version, description: m.description })) };
  }
}
