import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { loadConfig } from './config/configuration';
import { DatabaseModule } from './database/database.module';
import { StorageModule } from './storage/storage.module';
import { AuthModule } from './modules/auth/auth.module';
import { AuditLogsModule } from './modules/audit-logs/audit-logs.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { UsersModule } from './modules/users/users.module';
import { OrganizationsModule } from './modules/organizations/organizations.module';
import { FacilitiesModule } from './modules/facilities/facilities.module';
import { RoomsModule } from './modules/rooms/rooms.module';
import { CamerasModule } from './modules/cameras/cameras.module';
import { EdgeDevicesModule } from './modules/edge-devices/edge-devices.module';
import { AiModelsModule } from './modules/ai-models/ai-models.module';
import { BehaviorEventsModule } from './modules/behavior-events/behavior-events.module';
import { AlertsModule } from './modules/alerts/alerts.module';
import { CareLogsModule } from './modules/care-logs/care-logs.module';
import { PatientsModule } from './modules/patients/patients.module';
import { SettingsModule } from './modules/settings/settings.module';
import { ReportsModule } from './modules/reports/reports.module';
import { HealthModule } from './modules/health/health.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [() => ({ app: loadConfig() })] }),
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 300 }]),
    DatabaseModule,
    StorageModule,
    AuthModule,
    AuditLogsModule,
    NotificationsModule,
    UsersModule,
    OrganizationsModule,
    FacilitiesModule,
    RoomsModule,
    CamerasModule,
    EdgeDevicesModule,
    AiModelsModule,
    BehaviorEventsModule,
    AlertsModule,
    CareLogsModule,
    PatientsModule,
    SettingsModule,
    ReportsModule,
    HealthModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
