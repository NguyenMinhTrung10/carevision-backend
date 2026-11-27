import { Controller, Get, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { PrismaService } from '../../database/prisma.service';
import { Auth, CurrentUser } from '../../common/decorators/auth.decorator';
import { AuthUser } from '../../common/types';
import { Role } from '../../generated/prisma/client';

class ListAuditDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200)
  limit?: number;
}

@Controller('audit-logs')
@Auth(Role.ADMIN)
export class AuditLogsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@CurrentUser() user: AuthUser, @Query() q: ListAuditDto) {
    const rows = await this.prisma.auditLog.findMany({
      where: { organizationId: user.organizationId },
      orderBy: { createdAt: 'desc' },
      take: q.limit ?? 50,
    });
    return rows.map((r) => ({
      id: r.id,
      actor_type: r.actorType,
      actor_id: r.actorId,
      action: r.action,
      resource: r.resource,
      resource_id: r.resourceId,
      ip: r.ip,
      created_at: r.createdAt,
    }));
  }
}
