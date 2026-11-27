import {
  Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post,
} from '@nestjs/common';
import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { PrismaService } from '../../database/prisma.service';
import { Auth, ClientIp, CurrentDevice, CurrentUser, DeviceAuth } from '../../common/decorators/auth.decorator';
import { AuthDevice, AuthUser, ID_REGEX, isUniqueViolation } from '../../common/types';
import { AuditService } from '../audit-logs/audit.service';
import { Role } from '../../generated/prisma/client';

class CreateCameraDto {
  @IsUUID() room_id: string;
  @Matches(ID_REGEX) code: string;
  @IsString() @MinLength(1) @MaxLength(120) name: string;
  @IsOptional() @IsUUID() edge_device_id?: string;
}

class UpdateCameraDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(120) name?: string;
  @IsOptional() @IsUUID() room_id?: string;
  @ValidateIf((_o, v) => v !== null) @IsOptional() @IsUUID() edge_device_id?: string | null;
  @IsOptional() @IsBoolean() enabled?: boolean;
}

class CameraStatusDto {
  @Matches(ID_REGEX) camera_id: string;
  @IsIn(['online', 'offline']) status: 'online' | 'offline';
}

@Controller('cameras')
export class CamerasController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @Auth(Role.ADMIN, Role.NURSE)
  async list(@CurrentUser() user: AuthUser) {
    const rows = await this.prisma.camera.findMany({
      where: { organizationId: user.organizationId },
      include: { room: true, edgeDevice: true },
      orderBy: { code: 'asc' },
    });
    return rows.map((c) => ({
      id: c.id, code: c.code, name: c.name, room_id: c.roomId, room_code: c.room.code,
      status: c.status.toLowerCase(), enabled: c.enabled, last_seen_at: c.lastSeenAt,
      edge_device_id: c.edgeDeviceId, edge_device_code: c.edgeDevice?.deviceCode ?? null,
    }));
  }

  @Post()
  @Auth(Role.ADMIN)
  async create(@CurrentUser() user: AuthUser, @Body() dto: CreateCameraDto) {
    const room = await this.prisma.room.findFirst({ where: { id: dto.room_id, organizationId: user.organizationId } });
    if (!room) throw new NotFoundException('Phòng không tồn tại');
    if (dto.edge_device_id) await this.assertDevice(user.organizationId, dto.edge_device_id);
    try {
      const c = await this.prisma.camera.create({
        data: {
          organizationId: user.organizationId, facilityId: room.facilityId, roomId: room.id,
          code: dto.code, name: dto.name, edgeDeviceId: dto.edge_device_id,
        },
      });
      return { id: c.id, code: c.code, name: c.name, room_id: c.roomId };
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('Mã camera đã tồn tại');
      throw e;
    }
  }

  @Patch(':id')
  @Auth(Role.ADMIN)
  async update(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateCameraDto,
    @ClientIp() ip?: string,
  ) {
    const cam = await this.prisma.camera.findFirst({ where: { id, organizationId: user.organizationId } });
    if (!cam) throw new NotFoundException();
    let roomData: { roomId: string; facilityId: string } | undefined;
    if (dto.room_id) {
      const room = await this.prisma.room.findFirst({ where: { id: dto.room_id, organizationId: user.organizationId } });
      if (!room) throw new NotFoundException('Phòng không tồn tại');
      roomData = { roomId: room.id, facilityId: room.facilityId };
    }
    if (dto.edge_device_id) await this.assertDevice(user.organizationId, dto.edge_device_id);
    await this.prisma.camera.update({
      where: { id },
      data: { name: dto.name, enabled: dto.enabled, edgeDeviceId: dto.edge_device_id, ...roomData },
    });
    await this.audit.log({
      organizationId: user.organizationId, actorType: 'user', actorId: user.id,
      action: 'camera.update', resource: 'camera', resourceId: id, ip,
    });
    return { id, ok: true };
  }

  /** Camera đã có lịch sử sự kiện không được xoá; hãy tắt (enabled=false) để giữ hồ sơ. */
  @Delete(':id')
  @Auth(Role.ADMIN)
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string, @ClientIp() ip?: string) {
    const cam = await this.prisma.camera.findFirst({ where: { id, organizationId: user.organizationId } });
    if (!cam) throw new NotFoundException();
    if (await this.prisma.behaviorEvent.count({ where: { cameraId: id } })) {
      throw new ConflictException('Camera đã có lịch sử cảnh báo nên không thể xoá. Hãy tắt camera thay vì xoá.');
    }
    await this.prisma.camera.delete({ where: { id } });
    await this.audit.log({
      organizationId: user.organizationId, actorType: 'user', actorId: user.id,
      action: 'camera.delete', resource: 'camera', resourceId: id, ip,
    });
  }

  /** Edge Box báo trạng thái camera (hồ sơ: POST /api/v1/cameras/status). */
  @Post('status')
  @HttpCode(200)
  @DeviceAuth()
  async status(@CurrentDevice() device: AuthDevice, @Body() dto: CameraStatusDto) {
    const r = await this.prisma.camera.updateMany({
      where: {
        organizationId: device.organizationId,
        code: dto.camera_id,
        OR: [{ edgeDeviceId: null }, { edgeDeviceId: device.id }],
      },
      data: {
        status: dto.status === 'online' ? 'ONLINE' : 'OFFLINE',
        lastSeenAt: dto.status === 'online' ? new Date() : undefined,
      },
    });
    if (r.count === 0) throw new NotFoundException('Camera không tồn tại');
    return { ok: true };
  }

  private async assertDevice(organizationId: string, deviceId: string) {
    const dev = await this.prisma.edgeDevice.findFirst({ where: { id: deviceId, organizationId } });
    if (!dev) throw new NotFoundException('Thiết bị không tồn tại');
  }
}
