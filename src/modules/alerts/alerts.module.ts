import { Module } from '@nestjs/common';
import { AlertsController } from './alerts.controller';
import { EscalationService } from './escalation.service';

@Module({ controllers: [AlertsController], providers: [EscalationService], exports: [EscalationService] })
export class AlertsModule {}
