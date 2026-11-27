import {
  BadRequestException, Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param,
  ParseUUIDPipe, Patch, Post,
} from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { IsBoolean, IsEmail, IsEnum, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { PrismaService } from '../../database/prisma.service';
import { Auth, ClientIp, CurrentUser } from '../../common/decorators/auth.decorator';
import { AuthUser, isUniqueViolation } from '../../common/types';
import { AuditService } from '../audit-logs/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { Role } from '../../generated/prisma/client';

class CreateUserDto {
  @IsEmail() @MaxLength(254) email: string;
  @IsString() @MinLength(10) @MaxLength(128) password: string;
  @IsString() @MinLength(1) @MaxLength(120) full_name: string;
  @IsEnum(Role) role: Role;
}

class UpdateUserDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(120) full_name?: string;
  @IsOptional() @IsEnum(Role) role?: Role;
  @IsOptional() @IsBoolean() active?: boolean;
}

class ResetPasswordDto {
  @IsString() @MinLength(10) @MaxLength(128) password: string;
}

const present = (u: { id: string; email: string; fullName: string; role: Role; active: boolean; createdAt: Date }) => ({
  id: u.id,
  email: u.email,
  full_name: u.fullName,
  role: u.role.toLowerCase(),
  active: u.active,
  created_at: u.createdAt,
});

@Controller('users')
@Auth(Role.ADMIN)
export class UsersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  @Post()
  async create(@CurrentUser() admin: AuthUser, @Body() dto: CreateUserDto, @ClientIp() ip?: string) {
    try {
      const user = await this.prisma.user.create({
        data: {
          organizationId: admin.organizationId,
          email: dto.email.trim().toLowerCase(),
          passwordHash: await bcrypt.hash(dto.password, 12),
          fullName: dto.full_name,
          role: dto.role,
        },
      });
      await this.audit.log({
        organizationId: admin.organizationId, actorType: 'user', actorId: admin.id,
        action: 'user.create', resource: 'user', resourceId: user.id, ip,
      });
      return present(user);
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('Email đã tồn tại');
      throw e;
    }
  }

  @Get()
  async list(@CurrentUser() admin: AuthUser) {
    const users = await this.prisma.user.findMany({
      where: { organizationId: admin.organizationId },
      orderBy: { createdAt: 'asc' },
    });
    return users.map(present);
  }

  @Patch(':id')
  async update(
    @CurrentUser() admin: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateUserDto,
    @ClientIp() ip?: string,
  ) {
    const target = await this.prisma.user.findFirst({ where: { id, organizationId: admin.organizationId } });
    if (!target) throw new NotFoundException();

    const changesAccess =
      (dto.role !== undefined && dto.role !== target.role) || (dto.active !== undefined && dto.active !== target.active);
    if (id === admin.id && changesAccess) {
      throw new BadRequestException('Không thể tự đổi vai trò hoặc khoá chính tài khoản của bạn');
    }
    const losesAdmin = target.role === 'ADMIN' && target.active && (dto.role === 'NURSE' || dto.role === 'FAMILY' || dto.active === false);
    if (losesAdmin) {
      const others = await this.prisma.user.count({
        where: { organizationId: admin.organizationId, role: 'ADMIN', active: true, id: { not: id } },
      });
      if (others === 0) throw new ConflictException('Phải còn ít nhất một quản trị viên đang hoạt động');
    }

    const user = await this.prisma.user.update({
      where: { id },
      data: { fullName: dto.full_name, role: dto.role, active: dto.active },
    });
    if (changesAccess) {
      // Thu hồi phiên và ngắt realtime để thay đổi có hiệu lực ngay.
      await this.prisma.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      this.notifications.disconnectUser(id);
    }
    await this.audit.log({
      organizationId: admin.organizationId, actorType: 'user', actorId: admin.id,
      action: 'user.update', resource: 'user', resourceId: id, ip,
    });
    return present(user);
  }

  @Post(':id/reset-password')
  @HttpCode(204)
  async resetPassword(
    @CurrentUser() admin: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ResetPasswordDto,
    @ClientIp() ip?: string,
  ) {
    const target = await this.prisma.user.findFirst({ where: { id, organizationId: admin.organizationId } });
    if (!target) throw new NotFoundException();
    await this.prisma.user.update({ where: { id }, data: { passwordHash: await bcrypt.hash(dto.password, 12) } });
    await this.prisma.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
    this.notifications.disconnectUser(id);
    await this.audit.log({
      organizationId: admin.organizationId, actorType: 'user', actorId: admin.id,
      action: 'user.reset_password', resource: 'user', resourceId: id, ip,
    });
  }
}
