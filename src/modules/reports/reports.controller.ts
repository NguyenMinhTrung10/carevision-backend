import { BadRequestException, Controller, Get, Header, Query, Res, StreamableFile } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Matches, Max, Min } from 'class-validator';
import type { Response } from 'express';
import { PrismaService } from '../../database/prisma.service';
import { Auth, ClientIp, CurrentUser } from '../../common/decorators/auth.decorator';
import { AuthUser } from '../../common/types';
import { ConfigShape } from '../../config/configuration';
import { AuditService } from '../audit-logs/audit.service';
import { Prisma, Role } from '../../generated/prisma/client';

class OverviewDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(90) days?: number;
}

class RangeDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/) from: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) to: string;
}

const MAX_CSV_ROWS = 50_000;

/** Ô CSV: bỏ ký tự đầu có thể bị Excel hiểu là công thức (CSV injection) và escape dấu nháy. */
function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s = v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

@Controller()
@Auth(Role.ADMIN, Role.NURSE)
export class ReportsController {
  private readonly tz: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    config: ConfigService<ConfigShape, true>,
  ) {
    this.tz = config.get('app', { infer: true }).timezone;
  }

  /**
   * Thống kê N ngày gần nhất theo múi giờ của hệ thống. Cột createdAt là giờ UTC không kèm múi giờ nên
   * luôn đổi: (cột AT TIME ZONE 'UTC') AT TIME ZONE tz  -> giờ địa phương.
   */
  @Get('stats/overview')
  async overview(@CurrentUser() user: AuthUser, @Query() q: OverviewDto) {
    const days = q.days ?? 7;
    const org = user.organizationId;
    const tz = this.tz;
    const from = Prisma.sql`(((date_trunc('day', now() AT TIME ZONE ${tz}) - make_interval(days => ${days - 1}::int)) AT TIME ZONE ${tz}) AT TIME ZONE 'UTC')`;
    const local = Prisma.sql`((a."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz})`;

    const [totals, byDay, byHour, byRoom, byCamera, response] = await Promise.all([
      this.prisma.$queryRaw<any[]>`
        SELECT count(*)::int AS total,
          count(*) FILTER (WHERE a.status = 'PENDING')::int AS pending,
          count(*) FILTER (WHERE a.status = 'ACKNOWLEDGED')::int AS acknowledged,
          count(*) FILTER (WHERE a.status = 'RESOLVED')::int AS resolved,
          count(*) FILTER (WHERE a.status = 'FALSE_ALARM')::int AS false_alarm,
          count(*) FILTER (WHERE e.severity = 'CRITICAL')::int AS critical,
          count(*) FILTER (WHERE a."escalatedAt" IS NOT NULL)::int AS escalated
        FROM "Alert" a JOIN "BehaviorEvent" e ON e.id = a."behaviorEventId"
        WHERE a."organizationId" = ${org} AND a."createdAt" >= ${from}`,
      this.prisma.$queryRaw<any[]>`
        SELECT to_char(date_trunc('day', ${local}), 'YYYY-MM-DD') AS day, count(*)::int AS total,
          count(*) FILTER (WHERE e.severity = 'CRITICAL')::int AS critical,
          count(*) FILTER (WHERE a.status = 'FALSE_ALARM')::int AS false_alarm
        FROM "Alert" a JOIN "BehaviorEvent" e ON e.id = a."behaviorEventId"
        WHERE a."organizationId" = ${org} AND a."createdAt" >= ${from} GROUP BY 1 ORDER BY 1`,
      this.prisma.$queryRaw<any[]>`
        SELECT extract(hour FROM ${local})::int AS hour, count(*)::int AS total
        FROM "Alert" a WHERE a."organizationId" = ${org} AND a."createdAt" >= ${from} GROUP BY 1 ORDER BY 1`,
      this.prisma.$queryRaw<any[]>`
        SELECT r.id AS room_id, r.code, r.name, count(*)::int AS total,
          count(*) FILTER (WHERE a.status = 'FALSE_ALARM')::int AS false_alarm
        FROM "Alert" a JOIN "BehaviorEvent" e ON e.id = a."behaviorEventId" JOIN "Room" r ON r.id = e."roomId"
        WHERE a."organizationId" = ${org} AND a."createdAt" >= ${from}
        GROUP BY r.id, r.code, r.name ORDER BY total DESC, r.code LIMIT 20`,
      this.prisma.$queryRaw<any[]>`
        SELECT c.id AS camera_id, c.code, c.name, r.code AS room_code, count(*)::int AS total,
          count(*) FILTER (WHERE a.status <> 'PENDING')::int AS handled,
          count(*) FILTER (WHERE a.status = 'FALSE_ALARM')::int AS false_alarm
        FROM "Alert" a JOIN "BehaviorEvent" e ON e.id = a."behaviorEventId"
        JOIN "Camera" c ON c.id = e."cameraId" JOIN "Room" r ON r.id = c."roomId"
        WHERE a."organizationId" = ${org} AND a."createdAt" >= ${from}
        GROUP BY c.id, c.code, c.name, r.code ORDER BY total DESC, c.code LIMIT 20`,
      // Thời gian phản hồi = từ lúc hệ thống nhận cảnh báo đến thao tác ĐẦU TIÊN của một người (không tính leo thang tự động).
      this.prisma.$queryRaw<any[]>`
        SELECT count(*)::int AS n,
          percentile_cont(0.5) WITHIN GROUP (ORDER BY secs) AS median,
          percentile_cont(0.9) WITHIN GROUP (ORDER BY secs) AS p90
        FROM (
          SELECT EXTRACT(EPOCH FROM (f.first_at - a."createdAt"))::float8 AS secs
          FROM "Alert" a
          JOIN (SELECT "alertId", min("createdAt") AS first_at FROM "CareLog"
                WHERE "organizationId" = ${org} AND "userId" IS NOT NULL GROUP BY "alertId") f ON f."alertId" = a.id
          WHERE a."organizationId" = ${org} AND a."createdAt" >= ${from}
        ) s`,
    ]);

    const t = totals[0];
    const handled = t.total - t.pending;
    const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    const dayMap = new Map<string, { total: number; critical: number; false_alarm: number }>(byDay.map((r) => [r.day, r]));
    const daily = Array.from({ length: days }, (_v, i) => {
      const date = fmt.format(new Date(Date.now() - (days - 1 - i) * 86_400_000));
      const r = dayMap.get(date);
      return { date, total: r?.total ?? 0, critical: r?.critical ?? 0, false_alarm: r?.false_alarm ?? 0 };
    });
    const hourMap = new Map<number, number>(byHour.map((r) => [r.hour, r.total]));
    const rate = (fa: number, h: number) => (h > 0 ? fa / h : null);

    return {
      days,
      timezone: tz,
      totals: t,
      false_alarm_rate: rate(t.false_alarm, handled),
      response_seconds: { count: response[0].n, median: response[0].median, p90: response[0].p90 },
      by_day: daily,
      by_hour: Array.from({ length: 24 }, (_v, h) => ({ hour: h, total: hourMap.get(h) ?? 0 })),
      by_room: byRoom.map((r) => ({ ...r })),
      by_camera: byCamera.map((c) => ({ ...c, false_alarm_rate: rate(c.false_alarm, c.handled) })),
    };
  }

  /** Xuất CSV (mở được bằng Excel). Khoảng thời gian theo ngày địa phương, tối đa 366 ngày. */
  @Get('reports/alerts.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async csv(@CurrentUser() user: AuthUser, @Query() q: RangeDto, @Res({ passthrough: true }) res: Response, @ClientIp() ip?: string) {
    const f = Date.parse(q.from + 'T00:00:00Z');
    const t = Date.parse(q.to + 'T00:00:00Z');
    if (Number.isNaN(f) || Number.isNaN(t) || f > t) throw new BadRequestException('Khoảng ngày không hợp lệ');
    if ((t - f) / 86_400_000 > 366) throw new BadRequestException('Tối đa 366 ngày mỗi lần xuất');

    const tz = this.tz;
    const org = user.organizationId;
    const rows = await this.prisma.$queryRaw<any[]>`
      SELECT a.id AS alert_id, e."eventId" AS event_id, e."occurredAt" AS occurred_at, a."createdAt" AS received_at,
        r.code AS room_code, r.name AS room_name, c.code AS camera_code, e."eventType" AS event_type,
        e.severity::text AS severity, e.confidence, (e."modelName" || ' ' || e."modelVersion") AS model,
        a.status::text AS status, a."escalatedAt" AS escalated_at,
        (SELECT EXTRACT(EPOCH FROM (min(cl."createdAt") - a."createdAt"))::float8 FROM "CareLog" cl
          WHERE cl."alertId" = a.id AND cl."userId" IS NOT NULL) AS first_response_seconds
      FROM "Alert" a JOIN "BehaviorEvent" e ON e.id = a."behaviorEventId"
      JOIN "Room" r ON r.id = e."roomId" JOIN "Camera" c ON c.id = e."cameraId"
      WHERE a."organizationId" = ${org}
        AND a."createdAt" >= (((${q.from}::date)::timestamp AT TIME ZONE ${tz}) AT TIME ZONE 'UTC')
        AND a."createdAt" < ((((${q.to}::date + 1))::timestamp AT TIME ZONE ${tz}) AT TIME ZONE 'UTC')
      ORDER BY a."createdAt" DESC LIMIT ${MAX_CSV_ROWS + 1}`;
    if (rows.length > MAX_CSV_ROWS) throw new BadRequestException('Quá nhiều bản ghi, hãy chọn khoảng ngày ngắn hơn');

    const cols = ['alert_id', 'event_id', 'occurred_at', 'received_at', 'room_code', 'room_name', 'camera_code', 'event_type',
      'severity', 'confidence', 'model', 'status', 'escalated_at', 'first_response_seconds'];
    const lines = [cols.join(',')].concat(rows.map((r) => cols.map((c) => csvCell(r[c])).join(',')));
    await this.audit.log({
      organizationId: org, actorType: 'user', actorId: user.id, action: 'report.export',
      resource: 'alerts_csv', resourceId: `${q.from}..${q.to}`, ip,
    });
    res.setHeader('Content-Disposition', `attachment; filename="alerts_${q.from}_${q.to}.csv"`);
    return new StreamableFile(Buffer.from('\uFEFF' + lines.join('\r\n') + '\r\n', 'utf8'));
  }
}
