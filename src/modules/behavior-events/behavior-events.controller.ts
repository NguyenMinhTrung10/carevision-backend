import {
  BadRequestException, Body, Controller, ForbiddenException, Get, HttpException, NotFoundException, Param,
  Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors, Header,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Type } from 'class-transformer';
import {
  IsIn, IsISO8601, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';
import type { Response } from 'express';
import { PrismaService } from '../../database/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AuditService } from '../audit-logs/audit.service';
import { Auth, ClientIp, CurrentDevice, CurrentUser, DeviceAuth } from '../../common/decorators/auth.decorator';
import { AuthDevice, AuthUser, ID_REGEX, isUniqueViolation } from '../../common/types';
import { ALERT_INCLUDE, presentAlert } from '../../common/presenters';
import { EventSeverity, Role } from '../../generated/prisma/client';

const MAX_SNAPSHOT_BYTES = 5 * 1024 * 1024;
const MAX_FUTURE_SKEW_MS = 10 * 60 * 1000;

class ModelDto {
  @IsString() @MaxLength(64) name: string;
  @IsString() @MaxLength(32) version: string;
}

/** Event chuẩn của hồ sơ (Phần 5.3). Các id tổ chức/cơ sở do server suy ra từ thiết bị, không tin client. */
class CreateEventDto {
  @Matches(ID_REGEX) event_id: string;
  @IsOptional() @IsString() @MaxLength(64) device_id?: string;
  @IsOptional() @IsString() @MaxLength(64) organization_id?: string;
  @IsOptional() @IsString() @MaxLength(64) facility_id?: string;
  @IsOptional() @IsString() @MaxLength(64) room_id?: string;
  @Matches(ID_REGEX) camera_id: string;
  @Matches(/^[a-z][a-z0-9_]{1,63}$/) event_type: string;
  @IsIn(['info', 'warning', 'critical']) severity: 'info' | 'warning' | 'critical';
  @IsNumber() @Min(0) @Max(1) confidence: number;
  @ValidateNested() @Type(() => ModelDto) model: ModelDto;
  @IsISO8601() occurred_at: string;
}

class ListEventsDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}

@Controller('events')
export class BehaviorEventsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  @Post()
  @DeviceAuth()
  async create(
    @CurrentDevice() device: AuthDevice,
    @Body() dto: CreateEventDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (dto.organization_id && dto.organization_id !== device.organizationId) throw new ForbiddenException();
    if (dto.facility_id && dto.facility_id !== device.facilityId) throw new ForbiddenException();
    if (dto.device_id && dto.device_id !== device.deviceCode) throw new ForbiddenException();

    const occurredAt = new Date(dto.occurred_at);
    if (occurredAt.getTime() > Date.now() + MAX_FUTURE_SKEW_MS) {
      throw new BadRequestException('occurred_at nằm ở tương lai');
    }

    const camera = await this.prisma.camera.findUnique({
      where: { organizationId_code: { organizationId: device.organizationId, code: dto.camera_id } },
    });
    if (!camera) throw new NotFoundException('Camera không tồn tại');
    if (camera.edgeDeviceId && camera.edgeDeviceId !== device.id) throw new ForbiddenException();

    const existing = await this.prisma.behaviorEvent.findUnique({
      where: { organizationId_eventId: { organizationId: device.organizationId, eventId: dto.event_id } },
    });
    if (existing) {
      res.status(200);
      return { duplicate: true, event_id: dto.event_id };
    }

    const severity = dto.severity.toUpperCase() as EventSeverity;
    let alertId: string | null = null;
    try {
      const created = await this.prisma.behaviorEvent.create({
        data: {
          eventId: dto.event_id,
          organizationId: device.organizationId,
          facilityId: camera.facilityId,
          roomId: camera.roomId, // phòng lấy theo cấu hình camera, không theo client
          cameraId: camera.id,
          deviceId: device.id,
          eventType: dto.event_type,
          severity,
          confidence: dto.confidence,
          modelName: dto.model.name,
          modelVersion: dto.model.version,
          occurredAt,
          alert: severity !== 'INFO' ? { create: { organizationId: device.organizationId } } : undefined,
        },
        include: { alert: true },
      });
      alertId = created.alert?.id ?? null;
    } catch (e) {
      if (isUniqueViolation(e)) {
        res.status(200);
        return { duplicate: true, event_id: dto.event_id };
      }
      throw e;
    }

    if (alertId) {
      const full = await this.prisma.alert.findUniqueOrThrow({ where: { id: alertId }, include: ALERT_INCLUDE });
      this.notifications.notifyOrganization(device.organizationId, 'alert', presentAlert(full));
    }
    return { duplicate: false, event_id: dto.event_id, alert_id: alertId };
  }

  @Post(':eventId/snapshot')
  @DeviceAuth()
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_SNAPSHOT_BYTES, files: 1 } }))
  async uploadSnapshot(
    @CurrentDevice() device: AuthDevice,
    @Param('eventId') eventId: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!ID_REGEX.test(eventId)) throw new BadRequestException();
    if (!file) throw new BadRequestException('Thiếu file');
    if (file.buffer.length < 4 || !(file.buffer[0] === 0xff && file.buffer[1] === 0xd8 && file.buffer[2] === 0xff)) {
      throw new HttpException('Chỉ chấp nhận ảnh JPEG', 415);
    }
    const event = await this.prisma.behaviorEvent.findFirst({
      where: { organizationId: device.organizationId, eventId, deviceId: device.id },
    });
    if (!event) throw new NotFoundException();

    const key = `${device.organizationId}/snapshots/${event.id}.jpg`;
    await this.storage.save(key, file.buffer);
    await this.prisma.behaviorEvent.update({ where: { id: event.id }, data: { snapshotKey: key } });

    const alert = await this.prisma.alert.findUnique({ where: { behaviorEventId: event.id }, include: ALERT_INCLUDE });
    if (alert) this.notifications.notifyOrganization(device.organizationId, 'snapshot', presentAlert(alert));
    return { ok: true };
  }

  @Get(':eventId/snapshot')
  @Auth(Role.ADMIN, Role.NURSE)
  @Header('Content-Type', 'image/jpeg')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async viewSnapshot(@CurrentUser() user: AuthUser, @Param('eventId') eventId: string, @ClientIp() ip?: string) {
    if (!ID_REGEX.test(eventId)) throw new BadRequestException();
    const event = await this.prisma.behaviorEvent.findFirst({
      where: { organizationId: user.organizationId, eventId },
    });
    if (!event?.snapshotKey) throw new NotFoundException();
    await this.audit.log({
      organizationId: user.organizationId, actorType: 'user', actorId: user.id,
      action: 'snapshot.view', resource: 'behavior_event', resourceId: event.id, ip,
    });
    return new StreamableFile(await this.storage.read(event.snapshotKey));
  }

  @Get()
  @Auth(Role.ADMIN, Role.NURSE)
  async list(@CurrentUser() user: AuthUser, @Query() q: ListEventsDto) {
    const rows = await this.prisma.behaviorEvent.findMany({
      where: { organizationId: user.organizationId },
      include: { room: true, camera: true },
      orderBy: { occurredAt: 'desc' },
      take: q.limit ?? 50,
    });
    return rows.map((e) => ({
      event_id: e.eventId,
      event_type: e.eventType,
      severity: e.severity.toLowerCase(),
      confidence: e.confidence,
      occurred_at: e.occurredAt,
      room: { id: e.room.id, code: e.room.code, name: e.room.name },
      camera: { id: e.camera.id, code: e.camera.code },
    }));
  }
}
