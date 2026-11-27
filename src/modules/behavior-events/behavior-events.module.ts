import { Module } from '@nestjs/common';
import { BehaviorEventsController } from './behavior-events.controller';

@Module({ controllers: [BehaviorEventsController] })
export class BehaviorEventsModule {}
