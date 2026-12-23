import { Body, Controller, Get, Headers, Param, Patch, Post, Query, UnauthorizedException } from '@nestjs/common';
import { PetshopPortalService } from './petshop-portal.service';

@Controller('petshop/public')
export class PetshopPortalController {
  constructor(private readonly portal: PetshopPortalService) {}

  private token(header?: string) {
    const token = String(header || '').trim();
    if (!token) throw new UnauthorizedException('Token do portal não informado.');
    return token;
  }

  @Get(':shopId/booking-info')
  getPublicBookingInfo(@Param('shopId') shopId: string) {
    return this.portal.getPublicBookingInfo(shopId);
  }

  @Get(':shopId/slots')
  getAvailableSlots(
    @Param('shopId') shopId: string,
    @Query('date') date?: string,
    @Query('durationMinutes') durationMinutes?: string,
  ) {
    return this.portal.getAvailableSlots(shopId, date, durationMinutes);
  }

  @Post(':shopId/identify')
  identifyPublicTutor(@Param('shopId') shopId: string, @Body() body: any) {
    return this.portal.identifyPublicTutor(shopId, body);
  }

  @Post(':shopId/register')
  registerPublicTutor(@Param('shopId') shopId: string, @Body() body: any) {
    return this.portal.registerPublicTutor(shopId, body);
  }

  @Get(':shopId')
  getPortal(@Param('shopId') shopId: string, @Headers('x-pet-portal-token') header?: string) {
    return this.portal.getPortal(shopId, this.token(header));
  }

  @Post(':shopId/pets')
  createPortalPet(
    @Param('shopId') shopId: string,
    @Headers('x-pet-portal-token') header: string | undefined,
    @Body() body: any,
  ) {
    return this.portal.createPortalPet(shopId, this.token(header), body);
  }

  @Post(':shopId/appointments')
  requestAppointment(@Param('shopId') shopId: string, @Headers('x-pet-portal-token') header: string | undefined, @Body() body: any) {
    return this.portal.requestAppointment(shopId, this.token(header), body);
  }

  @Patch(':shopId/appointments/:id/cancel')
  cancelAppointment(
    @Param('shopId') shopId: string,
    @Param('id') id: string,
    @Headers('x-pet-portal-token') header: string | undefined,
    @Body() body: any,
  ) {
    return this.portal.cancelAppointment(shopId, this.token(header), id, body?.reason);
  }

  @Patch(':shopId/appointments/:id/reschedule')
  rescheduleAppointment(
    @Param('shopId') shopId: string,
    @Param('id') id: string,
    @Headers('x-pet-portal-token') header: string | undefined,
    @Body() body: any,
  ) {
    return this.portal.rescheduleAppointment(shopId, this.token(header), id, body);
  }
}
