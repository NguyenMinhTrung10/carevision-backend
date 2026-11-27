import { applyDecorators, createParamDecorator, ExecutionContext, SetMetadata, UseGuards } from '@nestjs/common';
import { Role } from '../../generated/prisma/client';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { RolesGuard } from '../guards/roles.guard';
import { DeviceAuthGuard } from '../guards/device-auth.guard';

export const ROLES_KEY = 'roles';

/** Yêu cầu đăng nhập người dùng; truyền role để giới hạn quyền. */
export const Auth = (...roles: Role[]) =>
  applyDecorators(SetMetadata(ROLES_KEY, roles), UseGuards(JwtAuthGuard, RolesGuard));

/** Yêu cầu thiết bị Edge đã đăng ký (header X-Device-Token). */
export const DeviceAuth = () => UseGuards(DeviceAuthGuard);

export const CurrentUser = createParamDecorator((_d: unknown, ctx: ExecutionContext) =>
  ctx.switchToHttp().getRequest().user,
);

export const CurrentDevice = createParamDecorator((_d: unknown, ctx: ExecutionContext) =>
  ctx.switchToHttp().getRequest().device,
);

export const ClientIp = createParamDecorator(
  (_d: unknown, ctx: ExecutionContext): string | undefined => ctx.switchToHttp().getRequest().ip,
);
