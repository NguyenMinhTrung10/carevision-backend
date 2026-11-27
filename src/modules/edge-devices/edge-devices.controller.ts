import {
  Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post,
  UnauthorizedException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsEnum, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { PrismaService } from '../../database/prisma.service';
import { Auth, ClientIp, CurrentDevice, CurrentUser, DeviceAuth } from '../../common/decorators/auth.decorator';
import { AuthDevice, AuthUser, isUniqueViolation } from '../../common/types';
import { randomRegistrationCode, randomToken, sha256 } from '../../common/crypto.util';
import { AuditService } from '../audit-logs/audit.service';
import { DeviceType, Role } from '../../generated/prisma/client';

const REGISTRATION_TTL_MS = 24 * 3600 * 1000;

class CreateDeviceDto {
  @IsUUID() facility_id: string;
  @Matches(/^[A-Za-z0-9_-]{3,64}$/) device_code: string;
  @IsOptional() @IsEnum(DeviceType) device_type?: DeviceType;
}

class RegisterDto {
  @Matches(/^[A-Za-z0-9_-]{3,64}$/) device_id: string;
  @IsString() @MaxLength(32) registration_code: string;
  @IsOptional() @IsString() @MaxLength(32) firmware_version?: string;
}

class HeartbeatDto {
  @IsOptional() @IsString() @MaxLength(32) firmware_version?: string;
}

/** Quản trị thiết bị (Dashboard/Admin). */
@Controller('edge-devices')
@Auth(Role.ADMIN)
export class EdgeDevicesAdminController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Post()
  async create(@CurrentUser() admin: AuthUser, @Body() dto: CreateDeviceDto, @ClientIp() ip?: string) {
    const facility = await this.prisma.facility.findFirst({
      where: { id: dto.facility_id, organizationId: admin.organizationId },
    });
    if (!facility) throw new NotFoundException('Facility không tồn tại');

    const code = randomRegistrationCode();
    const expires = new Date(Date.now() + REGISTRATION_TTL_MS);
    try {
      const d = await this.prisma.edgeDevice.create({
        data: {
          organizationId: admin.organizationId,
          facilityId: facility.id,
          deviceCode: dto.device_code,
          deviceType: dto.device_type ?? DeviceType.EDGE_AI_BOX,
          registrationCodeHash: sha256(code),
          registrationExpiresAt: expires,
        },
      });
      await this.audit.log({
        organizationId: admin.organizationId, actorType: 'user', actorId: admin.id,
        action: 'device.create', resource: 'edge_device', resourceId: d.id, ip,
      });
      // Mã đăng ký chỉ hiển thị MỘT lần ở đây.
      return { id: d.id, device_code: d.deviceCode, registration_code: code, registration_expires_at: expires };
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('device_code đã tồn tại');
      throw e;
    }
  }

  @Get()
  async list(@CurrentUser() admin: AuthUser) {
    const rows = await this.prisma.edgeDevice.findMany({
      where: { organizationId: admin.organizationId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((d) => ({
      id: d.id,
      device_code: d.deviceCode,
      device_type: d.deviceType.toLowerCase(),
      status: d.status.toLowerCase(),
      firmware_version: d.firmwareVersion,
      last_heartbeat_at: d.lastHeartbeatAt,
    }));
  }

  @Post(':id/revoke')
  @HttpCode(200)
  async revoke(
    @CurrentUser() admin: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ClientIp() ip?: string,
  ) {
    const r = await this.prisma.edgeDevice.updateMany({
      where: { id, organizationId: admin.organizationId },
      data: { status: 'REVOKED', tokenHash: null, registrationCodeHash: null, registrationExpiresAt: null },
    });
    if (r.count === 0) throw new NotFoundException();
    await this.audit.log({
      organizationId: admin.organizationId, actorType: 'user', actorId: admin.id,
      action: 'device.revoke', resource: 'edge_device', resourceId: id, ip,
    });
    return { id, status: 'revoked' };
  }
}

/** API cho Edge Box (hồ sơ Phần 5.2). */
@Controller('devices')
export class DevicesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Post('register')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async register(@Body() dto: RegisterDto, @ClientIp() ip?: string) {
    const token = 'cvd_' + randomToken(32);
    // Một câu lệnh nguyên tử: mã đúng + chưa dùng + chưa hết hạn -> cấp token, huỷ mã.
    const r = await this.prisma.edgeDevice.updateMany({
      where: {
        deviceCode: dto.device_id,
        status: 'PENDING',
        registrationCodeHash: sha256(dto.registration_code.trim().toUpperCase()),
        registrationExpiresAt: { gt: new Date() },
      },
      data: {
        tokenHash: sha256(token),
        registrationCodeHash: null,
        registrationExpiresAt: null,
        status: 'ONLINE',
        firmwareVersion: dto.firmware_version,
        lastHeartbeatAt: new Date(),
      },
    });
    // Thông báo lỗi chung, không cho biết thiết bị có tồn tại hay không.
    if (r.count !== 1) throw new UnauthorizedException('Đăng ký không hợp lệ');
    const device = await this.prisma.edgeDevice.findUniqueOrThrow({ where: { deviceCode: dto.device_id } });
    await this.audit.log({
      organizationId: device.organizationId, actorType: 'device', actorId: device.id,
      action: 'device.register', resource: 'edge_device', resourceId: device.id, ip,
    });
    return {
      device_id: device.deviceCode,
      organization_id: device.organizationId,
      facility_id: device.facilityId,
      device_token: token, // chỉ trả một lần; Edge Box phải lưu an toàn
    };
  }

  @Post('heartbeat')
  @HttpCode(200)
  @DeviceAuth()
  async heartbeat(@CurrentDevice() device: AuthDevice, @Body() dto: HeartbeatDto) {
    await this.prisma.edgeDevice.update({
      where: { id: device.id },
      data: { lastHeartbeatAt: new Date(), status: 'ONLINE', firmwareVersion: dto.firmware_version },
    });
    return { ok: true, server_time: new Date().toISOString() };
  }

  /** Cấu hình camera gán cho thiết bị. Không trả thông tin đăng nhập RTSP: nó chỉ nằm trên Edge Box. */
  @Get('config')
  @DeviceAuth()
  async config(@CurrentDevice() device: AuthDevice) {
    const cams = await this.prisma.camera.findMany({
      where: { organizationId: device.organizationId, edgeDeviceId: device.id },
      include: { room: true },
      orderBy: { code: 'asc' },
    });
    return {
      device_id: device.deviceCode,
      heartbeat_interval_seconds: 30,
      cameras: cams.map((c) => ({
        camera_id: c.code, name: c.name, room_id: c.room.code, enabled: c.enabled,
      })),
    };
  }
}
