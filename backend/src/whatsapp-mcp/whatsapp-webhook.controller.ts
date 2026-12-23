import { Body, Controller, HttpCode, HttpStatus, Post, Query, Req } from '@nestjs/common';
import { WhatsappAiService } from './whatsapp-ai.service';
import type { EvolutionWebhookPayload } from './whatsapp-mcp.types';

@Controller('whatsapp-ai/webhook')
export class WhatsappWebhookController {
  constructor(private readonly whatsappAi: WhatsappAiService) {}

  @Post('evolution')
  @HttpCode(HttpStatus.OK)
  async handleEvolutionWebhook(
    @Req() req: any,
    @Query('secret') querySecret: string | undefined,
    @Body() body: EvolutionWebhookPayload,
  ) {
    const headerSecret =
      (req.headers?.['x-webhook-secret'] as string | undefined) ||
      (req.headers?.['apikey'] as string | undefined) ||
      querySecret;

    return this.whatsappAi.handleEvolutionWebhook(body, headerSecret);
  }
}
