import {
  Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query,
} from '@nestjs/common';
import { IsOptional, IsUUID, Matches, ValidateIf } from 'class-validator';
import { PrismaService } from '../../database/prisma.service';
import { Auth, ClientIp, CurrentUser } from '../../common/decorators/auth.decorator';
import { AuthUser, isUniqueViolation } from '../../common/types';
import { AuditService } from '../audit-logs/audit.service';
import { Role } from '../../generated/prisma/client';

// Chỉ mã giả danh, KHÔNG nhập tên, ngày sinh, số hồ sơ thật (hồ sơ Phần 5.2).
const PSEUDONYM = /^[A-Za-z0-9_-]{2,32}$/;

class CreatePatientDto {
  @Matches(PSEUDONYM) pseudonym_code: string;
  @IsOptional() @IsUUID() room_id?: string;
}

class UpdatePatientDto {
  @IsOptional() @Matches(PSEUDONYM) pseudonym_code?: string;
  @ValidateIf((_o, v) => v !== null) @IsOptional() @IsUUID() room_id?: string | null;
}

class ListPatientsDto {
  @IsOptional() @IsUUID() room_id?: string;
}

type PatientRow = { id: string; pseudonymCode: string; roomId: string | null; room?: { code: string; name: string } | null; createdAt: Date };
const present = (p: PatientRow) => ({
  id: p.id,
  pseudonym_code: p.pseudonymCode,
  room_id: p.roomId,
  room_code: p.room?.code ?? null,
  room_name: p.room?.name ?? null,
  created_at: p.createdAt,
});

@Controller('patients')
@Auth(Role.ADMIN, Role.NURSE)
export class PatientsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  async list(@CurrentUser() user: AuthUser, @Query() q: ListPatientsDto) {
    const rows = await this.prisma.patient.findMany({
      where: { organizationId: user.organizationId, roomId: q.room_id },
      include: { room: true },
      orderBy: { pseudonymCode: 'asc' },
    });
    return rows.map(present);
  }

  @Post()
  async create(@CurrentUser() user: AuthUser, @Body() dto: CreatePatientDto, @ClientIp() ip?: string) {
    await this.assertRoom(user.organizationId, dto.room_id);
    try {
      const p = await this.prisma.patient.create({
        data: { organizationId: user.organizationId, pseudonymCode: dto.pseudonym_code, roomId: dto.room_id },
        include: { room: true },
      });
      await this.audit.log({
        organizationId: user.organizationId, actorType: 'user', actorId: user.id,
        action: 'patient.create', resource: 'patient', resourceId: p.id, ip,
      });
      return present(p);
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('Mã bệnh nhân đã tồn tại');
      throw e;
    }
  }

  @Patch(':id')
  async update(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdatePatientDto,
    @ClientIp() ip?: string,
  ) {
    const existing = await this.prisma.patient.findFirst({ where: { id, organizationId: user.organizationId } });
    if (!existing) throw new NotFoundException();
    if (dto.room_id) await this.assertRoom(user.organizationId, dto.room_id);
    try {
      const p = await this.prisma.patient.update({
        where: { id },
        data: { pseudonymCode: dto.pseudonym_code, roomId: dto.room_id },
        include: { room: true },
      });
      await this.audit.log({
        organizationId: user.organizationId, actorType: 'user', actorId: user.id,
        action: 'patient.update', resource: 'patient', resourceId: id, ip,
      });
      return present(p);
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('Mã bệnh nhân đã tồn tại');
      throw e;
    }
  }

  @Delete(':id')
  @Auth(Role.ADMIN)
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string, @ClientIp() ip?: string) {
    const r = await this.prisma.patient.deleteMany({ where: { id, organizationId: user.organizationId } });
    if (r.count === 0) throw new NotFoundException();
    await this.audit.log({
      organizationId: user.organizationId, actorType: 'user', actorId: user.id,
      action: 'patient.delete', resource: 'patient', resourceId: id, ip,
    });
  }

  private async assertRoom(organizationId: string, roomId?: string) {
    if (!roomId) return;
    const room = await this.prisma.room.findFirst({ where: { id: roomId, organizationId } });
    if (!room) throw new NotFoundException('Phòng không tồn tại');
  }
}
