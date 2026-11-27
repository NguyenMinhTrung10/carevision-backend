import { Controller, Get, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { Auth, CurrentUser } from '../../common/decorators/auth.decorator';
import { AuthUser } from '../../common/types';

@Controller('organizations')
export class OrganizationsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('me')
  @Auth()
  async me(@CurrentUser() user: AuthUser) {
    const org = await this.prisma.organization.findUnique({ where: { id: user.organizationId } });
    if (!org) throw new NotFoundException();
    return { id: org.id, name: org.name, created_at: org.createdAt };
  }
}
