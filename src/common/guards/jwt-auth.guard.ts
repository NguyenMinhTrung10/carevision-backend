import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../../database/prisma.service';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const header: string | undefined = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedException();
    try {
      const payload = await this.jwt.verifyAsync(header.slice(7), { algorithms: ['HS256'] });
      if (payload.typ !== 'user') throw new Error('wrong token type');
      // Kiểm tra DB mỗi request: khoá tài khoản hoặc đổi vai trò có hiệu lực ngay, không phải chờ token hết hạn.
      const u = await this.prisma.user.findUnique({
        where: { id: payload.sub },
        select: { active: true, role: true, organizationId: true },
      });
      if (!u || !u.active) throw new Error('inactive');
      req.user = { id: payload.sub, organizationId: u.organizationId, role: u.role };
      return true;
    } catch {
      throw new UnauthorizedException();
    }
  }
}
