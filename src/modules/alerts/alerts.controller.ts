import {
  Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Query,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { PrismaService } from '../../database/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AuditService } from '../audit-logs/audit.service';
import { Auth, ClientIp, CurrentUser } from '../../common/decorators/auth.decorator';
import { AuthUser } from '../../common/types';
import { ALERT_INCLUDE, presentAlert } from '../../common/presenters';
import { AlertStatus, Role } from '../../generated/prisma/client';

const STATUS_VALUES = ['pending', 'acknowledged', 'false_alarm', 'resolved'] as const;

class ListAlertsDto {
  @IsOptional() @IsIn(STATUS_VALUES) status?: (typeof STATUS_VALUES)[number];
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}

class UpdateStatusDto {
  @IsIn(['acknowledged', 'false_alarm', 'resolved']) status: 'acknowledged' | 'false_alarm' | 'resolved';
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

// Trạng thái được phép chuyển TỪ: acknowledged chỉ từ pending; các trạng thái kết thúc từ pending/acknowledged.
const ALLOWED_FROM: Record<UpdateStatusDto['status'], AlertStatus[]> = {
  acknowledged: ['PENDING'],
  false_alarm: ['PENDING', 'ACKNOWLEDGED'],
  resolved: ['PENDING', 'ACKNOWLEDGED'],
};

@Controller('alerts')
@Auth(Role.ADMIN, Role.NURSE)
export class AlertsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  async list(@CurrentUser() user: AuthUser, @Query() q: ListAlertsDto) {
    const rows = await this.prisma.alert.findMany({
      where: {
        organizationId: user.organizationId,
        status: q.status ? (q.status.toUpperCase() as AlertStatus) : undefined,
      },
      include: ALERT_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: q.limit ?? 50,
    });
    return rows.map(presentAlert);
  }

  @Get(':id')
  async get(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string) {
    const a = await this.prisma.alert.findFirst({
      where: { id, organizationId: user.organizationId },
      include: ALERT_INCLUDE,
    });
    if (!a) throw new NotFoundException();
    return presentAlert(a);
  }

  @Patch(':id/status')
  async updateStatus(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateStatusDto,
    @ClientIp() ip?: string,
  ) {
    const next = dto.status.toUpperCase() as AlertStatus;
    // Cập nhật nguyên tử theo trạng thái hiện tại: hai điều dưỡng bấm cùng lúc thì chỉ một người thành công.
    const r = await this.prisma.alert.updateMany({
      where: { id, organizationId: user.organizationId, status: { in: ALLOWED_FROM[dto.status] } },
      data: { status: next, handledAt: new Date(), handledById: user.id },
    });
    if (r.count === 0) {
      const exists = await this.prisma.alert.findFirst({ where: { id, organizationId: user.organizationId } });
      if (!exists) throw new NotFoundException();
      throw new ConflictException('Cảnh báo đã được xử lý hoặc không thể chuyển sang trạng thái này');
    }
    await this.prisma.careLog.create({
      data: {
        organizationId: user.organizationId, alertId: id, userId: user.id,
        action: `alert.${dto.status}`, note: dto.note,
      },
    });
    await this.audit.log({
      organizationId: user.organizationId, actorType: 'user', actorId: user.id,
      action: `alert.${dto.status}`, resource: 'alert', resourceId: id, ip,
    });
    const full = await this.prisma.alert.findUniqueOrThrow({ where: { id }, include: ALERT_INCLUDE });
    const presented = presentAlert(full);
    this.notifications.notifyOrganization(user.organizationId, 'status', presented);
    return presented;
  }
}
