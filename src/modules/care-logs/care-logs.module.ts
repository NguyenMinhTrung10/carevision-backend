import { Module } from '@nestjs/common';
import { CareLogsController } from './care-logs.controller';

@Module({ controllers: [CareLogsController] })
export class CareLogsModule {}
