import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import axios from 'axios';

export interface EvolutionServerStatus {
  evolutionConfigured: boolean;
  geminiConfigured: boolean;
  mcpServerEnabled: boolean;
  whatsappAiEnabled: boolean;
  geminiModel: string;
  webhookSecretConfigured: boolean;
  suggestedWebhookUrl: string | null;
}

@Injectable()
export class EvolutionApiService {
  private readonly logger = new Logger(EvolutionApiService.name);

  private getBaseUrl(): string {
    return (process.env.EVOLUTION_API_URL || '').trim().replace(/\/+$/, '');
  }

  private getApiKey(): string {
    return (process.env.EVOLUTION_API_KEY || '').trim();
  }

  isConfigured(): boolean {
    return Boolean(this.getBaseUrl() && this.getApiKey());
  }

  getServerStatus(): EvolutionServerStatus {
    const publicAppUrl = (process.env.PUBLIC_APP_URL || '').trim().replace(/\/+$/, '');
    const explicitWebhook = (process.env.EVOLUTION_WEBHOOK_URL || '').trim();
    const baseUrl = this.getBaseUrl();
    const port = process.env.PORT || '3530';
    let suggestedWebhookUrl: string | null = null;
    if (explicitWebhook) {
      suggestedWebhookUrl = explicitWebhook;
    } else if (/^https?:\/\/(evolution-api|practpet_evolution|7bar_evolution)/i.test(baseUrl)) {
      suggestedWebhookUrl = `http://backend:${port}/api/whatsapp-ai/webhook/evolution`;
    } else if (publicAppUrl) {
      suggestedWebhookUrl = `${publicAppUrl}/api/whatsapp-ai/webhook/evolution`;
    }

    return {
      evolutionConfigured: this.isConfigured(),
      geminiConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
      mcpServerEnabled: process.env.MCP_SERVER_ENABLED !== 'false',
      whatsappAiEnabled: process.env.WHATSAPP_AI_ENABLED !== 'false',
      geminiModel: (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim(),
      webhookSecretConfigured: Boolean((process.env.EVOLUTION_WEBHOOK_SECRET || '').trim()),
      suggestedWebhookUrl,
    };
  }

  private buildHeaders() {
    const apiKey = this.getApiKey();
    if (!this.isConfigured()) {
      throw new ServiceUnavailableException(
        'Evolution API não configurada no servidor (defina EVOLUTION_API_URL e EVOLUTION_API_KEY no .env).',
      );
    }
    return {
      apikey: apiKey,
      'Content-Type': 'application/json',
    };
  }

  private extractQrPayload(data: any): { qrcodeBase64: string | null; pairingCode: string | null; state: string } {
    const qrcodeBase64 =
      data?.base64 ||
      data?.qrcode?.base64 ||
      data?.qr ||
      null;
    const pairingCode =
      data?.pairingCode ||
      data?.qrcode?.pairingCode ||
      data?.code ||
      null;
    const state =
      data?.instance?.state ||
      data?.state ||
      (qrcodeBase64 ? 'connecting' : 'unknown');

    return {
      qrcodeBase64: typeof qrcodeBase64 === 'string' && qrcodeBase64.length > 0 ? qrcodeBase64 : null,
      pairingCode: typeof pairingCode === 'string' && pairingCode.length > 0 ? pairingCode : null,
      state: String(state),
    };
  }

  async getConnectionState(instanceName: string): Promise<{ instanceName: string; state: string; connected: boolean }> {
    const baseUrl = this.getBaseUrl();
    const headers = this.buildHeaders();
    try {
      const { data } = await axios.get(
        `${baseUrl}/instance/connectionState/${encodeURIComponent(instanceName)}`,
        { headers, timeout: 15_000 },
      );
      const state = String(data?.instance?.state || data?.state || 'close');
      return {
        instanceName,
        state,
        connected: state === 'open',
      };
    } catch (err: any) {
      if (err?.response?.status === 404) {
        return { instanceName, state: 'not_created', connected: false };
      }
      const msg = err?.response?.data?.message || err.message || 'Erro ao consultar Evolution API';
      throw new BadRequestException(`Evolution API: ${msg}`);
    }
  }

  async connectOrCreateInstance(instanceName: string, webhookUrl?: string | null) {
    const baseUrl = this.getBaseUrl();
    const headers = this.buildHeaders();
    let createData: any = null;

    const currentState = await this.getConnectionState(instanceName).catch(() => null);
    if (currentState?.connected) {
      if (webhookUrl) {
        await this.configureWebhook(instanceName, webhookUrl).catch(err =>
          this.logger.warn(`Webhook não atualizado para ${instanceName}: ${err.message}`),
        );
      }
      return {
        instanceName,
        state: 'open',
        connected: true,
        qrcodeBase64: null,
        pairingCode: null,
      };
    }

    if (!currentState || currentState.state === 'not_created') {
      try {
        const res = await axios.post(
          `${baseUrl}/instance/create`,
          {
            instanceName,
            integration: 'WHATSAPP-BAILEYS',
            qrcode: true,
          },
          { headers, timeout: 20_000 },
        );
        createData = res.data;
      } catch (err: any) {
        const msg = String(err?.response?.data?.message || err?.response?.data?.error || err.message || '');
        if (!/already|exist|in use/i.test(msg) && err?.response?.status !== 403 && err?.response?.status !== 409) {
          throw new BadRequestException(`Erro ao criar instância na Evolution API: ${msg}`);
        }
      }
    }

    if (webhookUrl) {
      await this.configureWebhook(instanceName, webhookUrl).catch(err =>
        this.logger.warn(`Aviso ao configurar webhook de ${instanceName}: ${err.message}`),
      );
    }

    const fromCreate = this.extractQrPayload(createData);
    if (fromCreate.qrcodeBase64 || fromCreate.state === 'open') {
      return {
        instanceName,
        state: fromCreate.state,
        connected: fromCreate.state === 'open',
        qrcodeBase64: fromCreate.qrcodeBase64,
        pairingCode: fromCreate.pairingCode,
      };
    }

    try {
      const { data } = await axios.get(
        `${baseUrl}/instance/connect/${encodeURIComponent(instanceName)}`,
        { headers, timeout: 20_000 },
      );
      const parsed = this.extractQrPayload(data);
      return {
        instanceName,
        state: parsed.state,
        connected: parsed.state === 'open',
        qrcodeBase64: parsed.qrcodeBase64,
        pairingCode: parsed.pairingCode,
      };
    } catch (err: any) {
      const msg = err?.response?.data?.message || err.message || 'Erro ao gerar QR Code';
      throw new BadRequestException(`Evolution API: ${msg}`);
    }
  }

  async configureWebhook(instanceName: string, webhookUrl: string) {
    const baseUrl = this.getBaseUrl();
    const headers = this.buildHeaders();
    const webhookSecret = (process.env.EVOLUTION_WEBHOOK_SECRET || '').trim();
    const customHeaders: Record<string, string> = {};
    if (webhookSecret) {
      customHeaders['x-webhook-secret'] = webhookSecret;
    }

    await axios.post(
      `${baseUrl}/webhook/set/${encodeURIComponent(instanceName)}`,
      {
        webhook: {
          enabled: true,
          url: webhookUrl,
          webhookByEvents: false,
          webhookBase64: false,
          events: ['MESSAGES_UPSERT'],
          ...(Object.keys(customHeaders).length ? { headers: customHeaders } : {}),
        },
      },
      { headers, timeout: 15_000 },
    );
  }

  async disconnectInstance(instanceName: string) {
    const baseUrl = this.getBaseUrl();
    const headers = this.buildHeaders();
    try {
      await axios.delete(
        `${baseUrl}/instance/logout/${encodeURIComponent(instanceName)}`,
        { headers, timeout: 15_000 },
      );
      return { instanceName, disconnected: true };
    } catch (err: any) {
      const msg = err?.response?.data?.message || err.message || 'Erro ao desconectar instância';
      throw new BadRequestException(`Evolution API: ${msg}`);
    }
  }

  async sendText(instanceName: string, numberDigits: string, text: string) {
    const baseUrl = this.getBaseUrl();
    const headers = this.buildHeaders();
    const safeText = String(text || '').trim().slice(0, 3800);
    if (!safeText) return;

    await axios.post(
      `${baseUrl}/message/sendText/${encodeURIComponent(instanceName)}`,
      {
        number: numberDigits,
        text: safeText,
        delay: 400,
      },
      { headers, timeout: 15_000 },
    );
  }
}
