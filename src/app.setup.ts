import { INestApplication, ValidationPipe } from '@nestjs/common';
import { WsAdapter } from '@nestjs/platform-ws';

/** Cấu hình dùng chung cho main.ts và e2e test để hai nơi hành xử giống nhau. */
export function configureApp(app: INestApplication, corsOrigins: string[] = []) {
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.useWebSocketAdapter(new WsAdapter(app));
  if (corsOrigins.length > 0) app.enableCors({ origin: corsOrigins });
}
