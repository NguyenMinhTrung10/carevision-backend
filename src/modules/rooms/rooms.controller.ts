import {
  Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query,
} from '@nestjs/common';
import { IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import { PrismaService } from '../../database/prisma.service';
import { Auth, ClientIp, CurrentUser } from '../../common/decorators/auth.decorator';
import { AuthUser, ID_REGEX, isUniqueViolation } from '../../common/types';
import { AuditService } from '../audit-logs/audit.service';
import { Role } from '../../generated/prisma/client';

class CreateRoomDto {
  @IsUUID() facility_id: string;
  @Matches(ID_REGEX) code: string;
  @IsString() @MinLength(1) @MaxLength(120) name: string;
}

class UpdateRoomDto {
  @IsOptional() @Matches(ID_REGEX) code?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(120) name?: string;
}

class ListRoomsDto {
  @IsOptional() @IsUUID() facility_id?: string;
}

const present = (r: { id: string; facilityId: string; code: string; name: string }) => ({
  id: r.id, facility_id: r.facilityId, code: r.code, name: r.name,
});

@Controller('rooms')
export class RoomsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @Auth(Role.ADMIN, Role.NURSE)
  async list(@CurrentUser() user: AuthUser, @Query() q: ListRoomsDto) {
    const rows = await this.prisma.room.findMany({
      where: { organizationId: user.organizationId, facilityId: q.facility_id },
      orderBy: { code: 'asc' },
    });
    return rows.map(present);
  }

  @Post()
  @Auth(Role.ADMIN)
  async create(@CurrentUser() user: AuthUser, @Body() dto: CreateRoomDto) {
    const facility = await this.prisma.facility.findFirst({ where: { id: dto.facility_id, organizationId: user.organizationId } });
    if (!facility) throw new NotFoundException('Facility không tồn tại');
    try {
      return present(await this.prisma.room.create({
        data: { organizationId: user.organizationId, facilityId: facility.id, code: dto.code, name: dto.name },
      }));
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('Mã phòng đã tồn tại');
      throw e;
    }
  }

  @Patch(':id')
  @Auth(Role.ADMIN)
  async update(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: UpdateRoomDto) {
    const room = await this.prisma.room.findFirst({ where: { id, organizationId: user.organizationId } });
    if (!room) throw new NotFoundException();
    try {
      return present(await this.prisma.room.update({ where: { id }, data: { code: dto.code, name: dto.name } }));
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('Mã phòng đã tồn tại');
      throw e;
    }
  }

  /** Không xoá phòng còn camera, bệnh nhân hoặc lịch sử sự kiện (xoá sẽ làm mất hồ sơ cảnh báo). */
  @Delete(':id')
  @Auth(Role.ADMIN)
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string, @ClientIp() ip?: string) {
    const room = await this.prisma.room.findFirst({ where: { id, organizationId: user.organizationId } });
    if (!room) throw new NotFoundException();
    const [cams, pats, evs] = await Promise.all([
      this.prisma.camera.count({ where: { roomId: id } }),
      this.prisma.patient.count({ where: { roomId: id } }),
      this.prisma.behaviorEvent.count({ where: { roomId: id } }),
    ]);
    if (cams || pats || evs) {
      throw new ConflictException('Phòng còn camera, bệnh nhân hoặc lịch sử cảnh báo nên không thể xoá');
    }
    await this.prisma.room.delete({ where: { id } });
    await this.audit.log({
      organizationId: user.organizationId, actorType: 'user', actorId: user.id,
      action: 'room.delete', resource: 'room', resourceId: id, ip,
    });
  }
}
