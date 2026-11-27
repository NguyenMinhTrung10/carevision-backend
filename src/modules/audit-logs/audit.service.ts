import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';

export interface AuditEntry {
  organizationId?: string | null;
  actorType: 'user' | 'device' | 'system';
  actorId?: string | null;
  action: string;
  resource?: string;
  resourceId?: string;
  ip?: string;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async log(entry: AuditEntry): Promise<void> {
    try {
      await this.prisma.auditLog.create({ data: entry });
    } catch (err) {
      // Không làm hỏng request chính, nhưng phải ghi lỗi để không mất dấu vết.
      this.logger.error(`Không ghi được audit log ${entry.action}`, err as Error);
    }
  }
}
