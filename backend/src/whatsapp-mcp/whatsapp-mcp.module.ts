import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { ReportsModule } from '../reports/reports.module';
import { ProductsModule } from '../products/products.module';
import { PayablesModule } from '../payables/payables.module';
import { CashRegistersModule } from '../cash-registers/cash-registers.module';
import { PetshopModule } from '../petshop/petshop.module';
import { McpToolsService } from './mcp-tools.service';
import { EvolutionApiService } from './evolution-api.service';
import { WhatsappAiService } from './whatsapp-ai.service';
import { McpController } from './mcp.controller';
import { WhatsappMcpSetupController } from './whatsapp-mcp-setup.controller';
import { WhatsappWebhookController } from './whatsapp-webhook.controller';

@Module({
  imports: [
    PrismaModule,
    ReportsModule,
    ProductsModule,
    PayablesModule,
    CashRegistersModule,
    PetshopModule,
  ],
  controllers: [
    McpController,
    WhatsappMcpSetupController,
    WhatsappWebhookController,
  ],
  providers: [
    McpToolsService,
    EvolutionApiService,
    WhatsappAiService,
  ],
  exports: [
    McpToolsService,
    EvolutionApiService,
    WhatsappAiService,
  ],
})
export class WhatsappMcpModule {}
