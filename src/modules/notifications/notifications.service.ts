import { Injectable } from '@nestjs/common';
import { EventsGateway } from '../../websocket/events.gateway';

export type NotificationType = 'alert' | 'snapshot' | 'status' | 'escalation';

@Injectable()
export class NotificationsService {
  constructor(private readonly gateway: EventsGateway) {}

  /** Đẩy realtime tới app của đúng tổ chức. Push (FCM/APNs) sẽ bổ sung tại đây. */
  notifyOrganization(organizationId: string, type: NotificationType, data: unknown) {
    this.gateway.broadcast(organizationId, { type, data });
  }

  /** Đóng mọi kết nối realtime của một người dùng (khi bị khoá hoặc đổi quyền). */
  disconnectUser(userId: string) {
    this.gateway.disconnectUser(userId);
  }
}
