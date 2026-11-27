import { Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { PrismaService } from '../../database/prisma.service';
import { Auth, CurrentUser } from '../../common/decorators/auth.decorator';
import { AuthUser } from '../../common/types';
import { Role } from '../../generated/prisma/client';

class FacilityDto {
  @IsString() @MinLength(1) @MaxLength(120) name: string;
}

@Controller('facilities')
export class FacilitiesController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @Auth(Role.ADMIN, Role.NURSE)
  async list(@CurrentUser() user: AuthUser) {
    const rows = await this.prisma.facility.findMany({
      where: { organizationId: user.organizationId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((f) => ({ id: f.id, name: f.name }));
  }

  @Post()
  @Auth(Role.ADMIN)
  async create(@CurrentUser() user: AuthUser, @Body() dto: FacilityDto) {
    const f = await this.prisma.facility.create({ data: { organizationId: user.organizationId, name: dto.name } });
    return { id: f.id, name: f.name };
  }

  @Patch(':id')
  @Auth(Role.ADMIN)
  async rename(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: FacilityDto) {
    const r = await this.prisma.facility.updateMany({ where: { id, organizationId: user.organizationId }, data: { name: dto.name } });
    if (r.count === 0) throw new NotFoundException();
    return { id, name: dto.name };
  }
}
