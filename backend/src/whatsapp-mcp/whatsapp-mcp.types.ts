export type McpToolScope = 'owner' | 'public_catalog';

export interface WhatsappAiCredentials {
  instanceName: string;
  mcpTokenHash?: string;
  mcpTokenPrefix?: string;
  mcpTokenExpiresAt?: string;
  mcpTokenRevokedAt?: string;
  mcpTokenUpdatedAt?: string;
}

export interface WhatsappAiSettings {
  ownerPhones: string[];
  allowCustomerCatalog: boolean;
  allowCommissionWrites?: boolean;
  allowPortalWrites?: boolean;
  allowOwnerWriteTools?: boolean;
  storePromptContext?: string;
}

export interface McpToolPropertySchema {
  type: 'string' | 'integer' | 'number' | 'boolean' | 'array' | 'object';
  description: string;
  enum?: readonly string[];
  items?: { type: 'string' | 'integer' | 'number' | 'boolean' | 'object' };
}

export interface McpToolDefinition {
  name: string;
  description: string;
  scope: McpToolScope;
  isWrite?: boolean;
  inputSchema: {
    type: 'object';
    required?: readonly string[];
    properties: Record<string, McpToolPropertySchema>;
  };
}

export interface McpJsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, any>;
}

export interface McpJsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: any;
  error?: {
    code: number;
    message: string;
    data?: any;
  };
}

export interface EvolutionWebhookPayload {
  event?: string;
  instance?: string;
  apikey?: string;
  data?: {
    key?: {
      remoteJid?: string;
      remoteJidAlt?: string;
      fromMe?: boolean;
      id?: string;
      participant?: string;
    };
    pushName?: string;
    messageType?: string;
    message?: {
      conversation?: string;
      extendedTextMessage?: { text?: string };
      imageMessage?: { caption?: string };
      videoMessage?: { caption?: string };
      audioMessage?: Record<string, any>;
      documentMessage?: { caption?: string };
      ephemeralMessage?: { message?: any };
      viewOnceMessage?: { message?: any };
    };
  };
}
