import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { ConfigShape } from '../../config/configuration';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { DeviceAuthGuard } from '../../common/guards/device-auth.guard';

@Global()
@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<ConfigShape, true>) => ({
        secret: config.get('app', { infer: true }).jwtSecret,
        signOptions: { algorithm: 'HS256' },
      }),
    }),
  ],
  providers: [AuthService, JwtAuthGuard, RolesGuard, DeviceAuthGuard],
  controllers: [AuthController],
  exports: [JwtModule, JwtAuthGuard, RolesGuard, DeviceAuthGuard],
})
export class AuthModule {}
