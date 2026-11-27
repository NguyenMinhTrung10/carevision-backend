import { Global, Module } from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { WebsocketModule } from '../../websocket/websocket.module';

@Global()
@Module({ imports: [WebsocketModule], providers: [NotificationsService], exports: [NotificationsService] })
export class NotificationsModule {}
