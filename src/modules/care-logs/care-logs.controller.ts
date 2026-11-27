import { Controller, Get, NotFoundException, Param, ParseUUIDPipe } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { Auth, CurrentUser } from '../../common/decorators/auth.decorator';
import { AuthUser } from '../../common/types';
import { Role } from '../../generated/prisma/client';

@Controller('alerts/:alertId/care-logs')
@Auth(Role.ADMIN, Role.NURSE)
export class CareLogsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@CurrentUser() user: AuthUser, @Param('alertId', new ParseUUIDPipe()) alertId: string) {
    const alert = await this.prisma.alert.findFirst({ where: { id: alertId, organizationId: user.organizationId } });
    if (!alert) throw new NotFoundException();
    const logs = await this.prisma.careLog.findMany({
      where: { alertId, organizationId: user.organizationId },
      orderBy: { createdAt: 'asc' },
    });
    return logs.map((l) => ({
      id: l.id, action: l.action, note: l.note, user_id: l.userId, created_at: l.createdAt,
    }));
  }
}
