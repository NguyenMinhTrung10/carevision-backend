import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { sha256 } from '../crypto.util';

@Injectable()
export class DeviceAuthGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const token = req.headers['x-device-token'];
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) {
      throw new UnauthorizedException();
    }
    const device = await this.prisma.edgeDevice.findUnique({ where: { tokenHash: sha256(token) } });
    if (!device || device.status === 'REVOKED' || device.status === 'PENDING') {
      throw new UnauthorizedException();
    }
    req.device = {
      id: device.id,
      deviceCode: device.deviceCode,
      organizationId: device.organizationId,
      facilityId: device.facilityId,
    };
    return true;
  }
}
