import { BadRequestException, Body, Controller, Get, NotFoundException, Patch } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IsInt, Max, Min } from 'class-validator';
import { PrismaService } from '../../database/prisma.service';
import { Auth, ClientIp, CurrentUser } from '../../common/decorators/auth.decorator';
import { AuthUser } from '../../common/types';
import { ConfigShape } from '../../config/configuration';
import { AuditService } from '../audit-logs/audit.service';
import { Role } from '../../generated/prisma/client';

class UpdateSettingsDto {
  /** 0 = tắt leo thang; nếu bật thì từ 30 đến 3600 giây. */
  @IsInt() @Min(0) @Max(3600) escalation_seconds: number;
}

@Controller('settings')
export class SettingsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<ConfigShape, true>,
  ) {}

  @Get()
  @Auth(Role.ADMIN, Role.NURSE)
  async get(@CurrentUser() user: AuthUser) {
    const org = await this.prisma.organization.findUnique({ where: { id: user.organizationId } });
    if (!org) throw new NotFoundException();
    return { escalation_seconds: org.escalationSeconds, timezone: this.config.get('app', { infer: true }).timezone };
  }

  @Patch()
  @Auth(Role.ADMIN)
  async update(@CurrentUser() user: AuthUser, @Body() dto: UpdateSettingsDto, @ClientIp() ip?: string) {
    if (dto.escalation_seconds !== 0 && dto.escalation_seconds < 30) {
      throw new BadRequestException('Thời gian leo thang tối thiểu 30 giây (hoặc 0 để tắt)');
    }
    await this.prisma.organization.update({ where: { id: user.organizationId }, data: { escalationSeconds: dto.escalation_seconds } });
    await this.audit.log({
      organizationId: user.organizationId, actorType: 'user', actorId: user.id,
      action: 'settings.update', resource: 'organization', resourceId: user.organizationId, ip,
    });
    return { escalation_seconds: dto.escalation_seconds };
  }
}
