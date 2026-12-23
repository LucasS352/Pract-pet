import { PetshopCommissionsService } from '../petshop/petshop-commissions.service';
import { McpToolsService } from './mcp-tools.service';
import { TenantContextService } from '../prisma/tenant-context.service';
import { createHash } from 'crypto';
import { McpController } from './mcp.controller';
import { WhatsappMcpSetupController } from './whatsapp-mcp-setup.controller';
import { WhatsappAiService } from './whatsapp-ai.service';
import { sanitized } from './mcp-messages';

function fixture() {
  const token = 'test-only-' + 'a'.repeat(48);
  const tenant = { id: 'a', name: 'Loja A', status: 'active', modulos: { whatsappAi: true, petshop: true } };
  const row = {
    tenant,
    status: 'active',
    settings: { allowOwnerWriteTools: true },
    credentials: {
      instanceName: 'loja',
      mcpTokenHash: createHash('sha256').update(token).digest('hex'),
      mcpTokenExpiresAt: new Date(Date.now() + 60000).toISOString(),
    },
  };
  const db: any = {
    tenantIntegration: { findMany: jest.fn().mockResolvedValue([row]), findUnique: async () => row },
    tenant: { findUnique: async () => tenant },
  };
  const tools: any = {
    getToolsForScope: () => [
      { name: 'petshop_update_appointment', isWrite: true, inputSchema: { properties: {} } },
      { name: 'petshop_commission_adjust', isWrite: true, inputSchema: { properties: {} } },
      { name: 'petshop_agenda_list', inputSchema: { properties: {} } },
    ],
    executeTool: jest.fn().mockResolvedValue({ phone: 'private', amount: 3 }),
  };
  const ctrl = new McpController(db, tools);
  const rpc = async (method: string, params = {}) =>
    (
      await ctrl.handleRpc({ headers: { authorization: 'Bearer ' + token } }, {} as any, {
        jsonrpc: '2.0',
        id: 1,
        method,
        params,
      })
    )?.result;
  const change = (args: object) => rpc('tools/call', { name: 'petshop_update_appointment', arguments: args });
  return { row, tenant, tools, rpc, change, db };
}

describe('Proteções do Muse', () => {
  it.each([
    ['2024-11-05', '2024-11-05'],
    ['2025-03-26', '2025-03-26'],
    ['2025-06-18', '2025-03-26'],
  ])('negocia %s', async (protocolVersion, expected) => {
    const result = await fixture().rpc('initialize', { protocolVersion });
    expect(result.protocolVersion).toBe(expected);
    expect(result.instructions).toContain('Loja A');
  });

  it('recusa credenciais vencidas ou sem validade', async () => {
    const { row, rpc } = fixture();
    for (const value of ['', '2020-01-01', 'invalid']) {
      row.credentials.mcpTokenExpiresAt = value;
      await expect(rpc('ping')).rejects.toMatchObject({ status: 401 });
    }
  });

  it('limita o token a 60 chamadas por minuto', async () => {
    const { rpc } = fixture();
    for (let i = 0; i < 60; i++) await rpc('ping');
    await expect(rpc('ping')).rejects.toMatchObject({ status: 429 });
  });

  it('separa comissões e agenda, respeita módulos', async () => {
    const { rpc, tenant } = fixture();
    expect((await rpc('tools/list')).tools).toHaveLength(2);
    tenant.modulos.petshop = false;
    expect((await rpc('tools/list')).tools).toHaveLength(0);
  });

  it('vincula a confirmação ao conteúdo e impede duas execuções simultâneas', async () => {
    const { change, tools } = fixture();
    const args = { appointmentId: 'a', status: 'cancelled' };
    const { confirmation } = JSON.parse((await change(args)).content[0].text);
    expect((await change({ ...args, appointmentId: 'b', confirmation })).isError).toBe(true);
    expect(tools.executeTool).not.toHaveBeenCalled();
    const results = await Promise.all([change({ ...args, confirmation }), change({ ...args, confirmation })]);
    expect(results.filter((r) => r.isError)).toHaveLength(1);
    expect(tools.executeTool).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(results)).not.toContain('private');
  });

  it('limita a espera e oculta os detalhes internos', async () => {
    jest.useFakeTimers();
    try {
      const { rpc, tools } = fixture();
      tools.executeTool
        .mockImplementationOnce(() => new Promise(() => {}))
        .mockRejectedValueOnce(new Error('fixture SQL private'));
      const pending = rpc('tools/call', { name: 'petshop_agenda_list' });
      await jest.advanceTimersByTimeAsync(40001);
      expect((await pending).isError).toBe(true);
      expect(JSON.stringify(await rpc('tools/call', { name: 'petshop_agenda_list' }))).not.toContain('SQL');
    } finally {
      jest.useRealTimers();
    }
  });

  it('não envia dados privados ao modelo', () => {
    expect(sanitized({ phone: 'x', notes: 'x', items: [{ address: 'x', name: 'Rex', photoUrl: 'x' }] })).toEqual({
      items: [{ name: 'Rex' }],
    });
  });

  it('bloqueia duplicidade de instância e mantém o simulador somente leitura', async () => {
    const { db, row, tools } = fixture();
    const prev = { ...process.env };
    try {
      process.env.SETUP_PIN = 'fixture';
      process.env.EVOLUTION_WEBHOOK_SECRET = 'fixture';
      db.tenantIntegration.findMany.mockResolvedValue([row, { ...row, tenant: { ...row.tenant, id: 'b' } }]);
      const ai = Object.assign(Object.create(WhatsappAiService.prototype), {
        heartPrisma: db,
        askStoreAssistant: jest.fn(),
      });
      expect(
        (
          await ai.handleEvolutionWebhook(
            { instance: 'loja', data: { key: { remoteJid: '5514999998888@s.whatsapp.net' } } },
            'fixture',
          )
        ).status,
      ).toBe('ignored');
      const setup = new WhatsappMcpSetupController(db, {} as any, tools, ai);
      await setup.testQuery({ headers: { 'x-setup-pin': 'fixture' } }, 'a', { question: 'teste' });
      expect(ai.askStoreAssistant).toHaveBeenCalledWith(
        expect.objectContaining({ allowWriteTools: false, allowDisabledModule: false }),
      );
    } finally {
      process.env = prev;
    }
  });
});

describe('Regras de negócio expostas ao Muse', () => {
  const admin = { user: { role: 'admin', id: 'teste' } };
  const commissions = Object.create(PetshopCommissionsService.prototype);
  it.each([
    ['Mini', 'mini'],
    ['Pequeno', 'small'],
    ['Médio', 'medium'],
    ['Grande', 'large'],
    ['Gigante', 'giant'],
  ])('normaliza %s sem ampliar o alcance', (size, expected) => {
    expect(commissions.validateRule({ stageKey: 'bathing', size, kind: 'FIXED', value: 5 }).size).toBe(expected);
    expect(() => commissions.validateRule({ stageKey: 'bathing', size: 'desconhecido' })).toThrow();
  });
  it('encaminha todos os filtros para a busca de pendentes sem fechamento', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const tx = { petCommission: { findMany }, petCommissionRule: { findMany }, petAppointment: { findMany } };
    commissions.db = async () => ({ $transaction: (fn: any) => fn(tx) });
    await commissions.recalculatePending(admin, { stageKey: 'bathing', serviceId: 'bath', operatorId: 'op' });
    expect(findMany.mock.calls[0][0].where).toEqual({
      stageKey: 'bathing',
      appointmentService: { serviceId: 'bath' },
      operatorId: 'op',
      closingId: null,
      state: { in: ['PENDING', 'AWAITING_PAYMENT'] },
    });
  });
  const pet = { listAppointments: jest.fn(), createAppointment: jest.fn(), updateAppointment: jest.fn() };
  const svc = Object.assign(Object.create(McpToolsService.prototype), {
    tenantContext: new TenantContextService(),
    resolveActiveTenant: async () => ({ id: 'a', modulos: { petshop: true } }),
    tenantManager: { getTenantClient: async () => ({}) },
    petshopService: pet,
  });
  const run = (toolName: string, args: object) =>
    svc.executeTool({ tenantId: 'a', scope: 'owner', toolName, args, allowWriteTools: true });
  it('paginação da agenda não altera os totais', async () => {
    pet.listAppointments.mockResolvedValue([
      ...Array.from({ length: 1205 }, (_, id) => ({ id, status: 'scheduled' })),
      { status: 'cancelled' },
      { status: 'no_show' },
    ]);
    const page = await run('petshop_agenda_list', { date: '2026-12-22', page: 49 });
    expect(page.summary.totalAppointments).toBe(1205);
    expect(page.appointments).toHaveLength(5);
    expect(pet.listAppointments).toHaveBeenCalledWith('2026-12-22T03:00:00.000Z', '2026-12-23T02:59:59.999Z', true);
  });
  it('rejeita hora inválida, interpreta ISO local e evita edição parcial', async () => {
    const data = { petId: 'p', serviceIds: ['bath'] };
    await expect(run('petshop_create_appointment', { ...data, date: '2026-12-23', time: '25:70' })).rejects.toThrow();
    expect(pet.createAppointment).not.toHaveBeenCalled();
    pet.createAppointment.mockResolvedValue({ id: 'a' });
    await run('petshop_create_appointment', { ...data, startsAt: '2026-12-23T09:00:00' });
    expect(pet.createAppointment).toHaveBeenCalledWith(
      expect.objectContaining({ startsAt: '2026-12-23T12:00:00.000Z' }),
    );
    await expect(
      run('petshop_update_appointment', { appointmentId: 'a', status: 'bathing', notes: 'x' }),
    ).rejects.toThrow();
    expect(pet.updateAppointment).not.toHaveBeenCalled();
  });
});

describe('HTTPS na stack de produção', () => {
  it('exige conexão segura mesmo quando NODE_ENV não está definido como produção', async () => {
    const previous = process.env.MCP_REQUIRE_HTTPS;
    try {
      process.env.MCP_REQUIRE_HTTPS = 'true';
      await expect(fixture().rpc('ping')).rejects.toMatchObject({ status: 403 });
    } finally {
      if (previous === undefined) delete process.env.MCP_REQUIRE_HTTPS;
      else process.env.MCP_REQUIRE_HTTPS = previous;
    }
  });
});
