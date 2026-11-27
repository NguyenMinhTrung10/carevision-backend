import { Module } from '@nestjs/common';
import { DevicesController, EdgeDevicesAdminController } from './edge-devices.controller';

@Module({ controllers: [EdgeDevicesAdminController, DevicesController] })
export class EdgeDevicesModule {}
