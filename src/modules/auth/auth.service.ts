import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../../database/prisma.service';
import { AppConfig, ConfigShape } from '../../config/configuration';
import { randomToken, sha256 } from '../../common/crypto.util';
import { AuditService } from '../audit-logs/audit.service';
import { User } from '../../generated/prisma/client';

// Hash giả để thời gian phản hồi giống nhau khi email không tồn tại.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);

@Injectable()
export class AuthService {
  private readonly cfg: AppConfig;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
    config: ConfigService<ConfigShape, true>,
  ) {
    this.cfg = config.get('app', { infer: true });
  }

  async login(email: string, password: string, ip?: string) {
    const user = await this.prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
    const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !user.active || !ok) {
      await this.audit.log({
        organizationId: user?.organizationId,
        actorType: 'user',
        actorId: user?.id,
        action: 'auth.login_failed',
        ip,
      });
      throw new UnauthorizedException('Email hoặc mật khẩu không đúng');
    }
    await this.audit.log({
      organizationId: user.organizationId,
      actorType: 'user',
      actorId: user.id,
      action: 'auth.login',
      ip,
    });
    return this.issueTokens(user);
  }

  async refresh(refreshToken: string, ip?: string) {
    const record = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: sha256(refreshToken) },
      include: { user: true },
    });
    if (!record) throw new UnauthorizedException();

    if (record.revokedAt) {
      // Token đã bị thu hồi mà vẫn được dùng lại: nghi bị đánh cắp -> thu hồi toàn bộ phiên của user.
      await this.prisma.refreshToken.updateMany({
        where: { userId: record.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.audit.log({
        organizationId: record.user.organizationId,
        actorType: 'user',
        actorId: record.userId,
        action: 'auth.refresh_reuse_detected',
        ip,
      });
      throw new UnauthorizedException();
    }
    if (record.expiresAt < new Date() || !record.user.active) throw new UnauthorizedException();

    // Xoay vòng: thu hồi token cũ theo kiểu nguyên tử, chống hai request cùng dùng một token.
    const revoked = await this.prisma.refreshToken.updateMany({
      where: { id: record.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (revoked.count !== 1) throw new UnauthorizedException();
    return this.issueTokens(record.user);
  }

  async logout(refreshToken: string) {
    await this.prisma.refreshToken.updateMany({
      where: { tokenHash: sha256(refreshToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async issueTokens(user: User) {
    const accessToken = await this.jwt.signAsync(
      { sub: user.id, org: user.organizationId, role: user.role, typ: 'user' },
      { expiresIn: this.cfg.accessTtlSeconds },
    );
    const refreshToken = randomToken(48);
    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: sha256(refreshToken),
        expiresAt: new Date(Date.now() + this.cfg.refreshTtlDays * 86_400_000),
      },
    });
    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      token_type: 'Bearer',
      expires_in: this.cfg.accessTtlSeconds,
    };
  }
}
