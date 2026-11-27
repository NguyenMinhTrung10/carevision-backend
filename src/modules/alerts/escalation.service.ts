import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../database/prisma.service';
import { ConfigShape } from '../../config/configuration';
import { ALERT_INCLUDE, presentAlert } from '../../common/presenters';
import { NotificationsService } from '../notifications/notifications.service';
import { AuditService } from '../audit-logs/audit.service';

/**
 * Leo thang: cảnh báo NGHIÊM TRỌNG chưa được tiếp nhận sau N giây (cài theo tổ chức) sẽ được đánh dấu
 * escalated_at và phát realtime {type:"escalation"} tới mọi Dashboard/app của tổ chức.
 * Việc gọi điện/SMS cho điều dưỡng trưởng cần nhà cung cấp bên ngoài, chưa tích hợp ở đây.
 * Chạy an toàn khi có nhiều bản backend: mỗi cảnh báo chỉ được "nhận" một lần nhờ cập nhật nguyên tử.
 */
@Injectable()
export class EscalationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EscalationService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<ConfigShape, true>,
  ) {}

  onModuleInit() {
    const ms = this.config.get('app', { infer: true }).escalationCheckMs;
    if (ms > 0) {
      this.timer = setInterval(() => void this.runOnce().catch((e) => this.logger.error('Escalation lỗi', e)), ms);
      this.timer.unref();
    }
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(): Promise<number> {
    // createdAt lưu giờ UTC không kèm múi giờ -> so với giờ UTC hiện tại, không phụ thuộc múi giờ của PostgreSQL.
    const due = await this.prisma.$queryRaw<{ id: string; organizationId: string; escalationSeconds: number }[]>`
      SELECT a.id, a."organizationId", o."escalationSeconds"
      FROM "Alert" a
      JOIN "BehaviorEvent" e ON e.id = a."behaviorEventId"
      JOIN "Organization" o ON o.id = a."organizationId"
      WHERE a.status = 'PENDING' AND a."escalatedAt" IS NULL AND e.severity = 'CRITICAL'
        AND o."escalationSeconds" > 0
        AND a."createdAt" <= (now() AT TIME ZONE 'UTC') - make_interval(secs => o."escalationSeconds"::int)
      LIMIT 100`;
    let escalated = 0;
    for (const row of due) {
      const claimed = await this.prisma.alert.updateMany({
        where: { id: row.id, status: 'PENDING', escalatedAt: null },
        data: { escalatedAt: new Date() },
      });
      if (claimed.count !== 1) continue;
      escalated++;
      await this.prisma.careLog.create({
        data: {
          organizationId: row.organizationId, alertId: row.id, action: 'alert.escalated',
          note: `Quá ${row.escalationSeconds} giây chưa được tiếp nhận`,
        },
      });
      await this.audit.log({
        organizationId: row.organizationId, actorType: 'system', action: 'alert.escalated',
        resource: 'alert', resourceId: row.id,
      });
      const full = await this.prisma.alert.findUniqueOrThrow({ where: { id: row.id }, include: ALERT_INCLUDE });
      this.notifications.notifyOrganization(row.organizationId, 'escalation', presentAlert(full));
    }
    return escalated;
  }
}
