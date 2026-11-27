import { Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { OnGatewayConnection, WebSocketGateway } from '@nestjs/websockets';
import { RawData, WebSocket } from 'ws';
import { PrismaService } from '../database/prisma.service';

const AUTH_TIMEOUT_MS = 5000;
const MAX_TIMER_MS = 2_147_483_000;

/**
 * WebSocket /ws. Giao thức:
 *  1. Client kết nối, trong 5 giây phải gửi {"type":"auth","token":"<access_token>"}.
 *  2. Server trả {"type":"auth_ok"}; sau đó nhận {"type":"alert"|"snapshot"|"status"|"escalation","data":{...}} của tổ chức mình.
 *  3. Khi access token hết hạn (hoặc tài khoản bị khoá) server đóng kết nối (code 4401): app refresh token rồi kết nối lại.
 * Token gửi trong message (không đặt trên URL) để không lọt vào log.
 */
@Injectable()
@WebSocketGateway({ path: '/ws' })
export class EventsGateway implements OnGatewayConnection {
  private readonly logger = new Logger(EventsGateway.name);
  private readonly clients = new Map<WebSocket, { orgId: string; userId: string }>();

  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  handleConnection(client: WebSocket) {
    let expTimer: NodeJS.Timeout | undefined;
    const authTimer = setTimeout(() => client.close(4401, 'auth timeout'), AUTH_TIMEOUT_MS);

    client.on('message', async (raw: RawData) => {
      let msg: { type?: string; token?: string };
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return client.close(4400, 'bad message');
      }

      if (!this.clients.has(client)) {
        if (msg.type !== 'auth' || typeof msg.token !== 'string') return client.close(4401, 'auth required');
        try {
          const p = await this.jwt.verifyAsync(msg.token, { algorithms: ['HS256'] });
          const u = await this.prisma.user.findUnique({
            where: { id: p.sub },
            select: { active: true, role: true, organizationId: true },
          });
          if (p.typ !== 'user' || !u || !u.active) return client.close(4401, 'invalid token');
          if (!['ADMIN', 'NURSE'].includes(u.role)) return client.close(4403, 'forbidden');
          clearTimeout(authTimer);
          this.clients.set(client, { orgId: u.organizationId, userId: p.sub });
          const ms = Math.min(Math.max(p.exp * 1000 - Date.now(), 0), MAX_TIMER_MS);
          expTimer = setTimeout(() => client.close(4401, 'token expired'), ms);
          client.send(JSON.stringify({ type: 'auth_ok' }));
        } catch {
          client.close(4401, 'invalid token');
        }
        return;
      }
      if (msg.type === 'ping') client.send(JSON.stringify({ type: 'pong' }));
    });

    client.on('close', () => {
      clearTimeout(authTimer);
      if (expTimer) clearTimeout(expTimer);
      this.clients.delete(client);
    });
    client.on('error', (e) => this.logger.warn(`ws error: ${e.message}`));
  }

  /** Chỉ gửi cho client thuộc đúng tổ chức. */
  broadcast(organizationId: string, message: unknown) {
    const payload = JSON.stringify(message);
    for (const [socket, info] of this.clients) {
      if (info.orgId === organizationId && socket.readyState === WebSocket.OPEN) socket.send(payload);
    }
  }

  disconnectUser(userId: string) {
    for (const [socket, info] of this.clients) {
      if (info.userId === userId) socket.close(4401, 'session revoked');
    }
  }
}
