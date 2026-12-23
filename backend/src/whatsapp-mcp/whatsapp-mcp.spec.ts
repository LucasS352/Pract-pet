import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { createHash } from 'crypto';
import { TenantContextService } from '../prisma/tenant-context.service';
import { McpToolsService } from './mcp-tools.service';
import { McpController } from './mcp.controller';
import { WhatsappMcpSetupController } from './whatsapp-mcp-setup.controller';
import {
  normalizeWhatsappPhone,
  parseWhatsappJid,
  sanitizeInstanceName,
  sanitizeOwnerPhones,
  whatsappPhonesMatch,
} from './phone.util';

describe('WhatsappMcp Module (Pract Pet + Muse MCP)', () => {
  describe('phone.util', () => {
    it('parses JID stripping multi-device suffix and identifies groups/broadcasts', () => {
      expect(parseWhatsappJid('5514999998888:12@s.whatsapp.net')).toEqual({
        isGroup: false,
        isBroadcast: false,
        isLid: false,
        digits: '5514999998888',
      });
      expect(parseWhatsappJid('12036300000000@g.us').isGroup).toBe(true);
      expect(parseWhatsappJid('status@broadcast').isBroadcast).toBe(true);
    });

    it('matches Brazilian phones with or without 9th digit and sanitizes lists', () => {
      expect(normalizeWhatsappPhone('(14) 99999-8888')).toBe('5514999998888');
      expect(whatsappPhonesMatch('14999998888', '551499998888')).toBe(true);
      expect(whatsappPhonesMatch('14999998888', '5514988887777')).toBe(false);
      expect(sanitizeOwnerPhones('(14) 99999-8888\n5514988887777')).toEqual([
        '5514999998888',
        '5514988887777',
      ]);
      expect(sanitizeInstanceName('Pet Chic!', 'petsh')).toBe('pet_chic');
    });
  });

  describe('McpToolsService (Owner Power + Public Isolation)', () => {
    const activeTenant = {
      id: 'tenant-1',
      name: 'PetSh',
      nomeFantasia: 'Pet Chic',
      razaoSocial: 'Pet Chic LTDA',
      databaseName: 'petsh',
      databaseUrl: 'mysql://root:pass@mysql:3306/petsh',
      status: 'active',
      tvPublicId: 'PETSH123',
      modulos: { petshop: true, whatsappAi: true },
      logradouro: 'Rua A',
      numero: '10',
      bairro: 'Centro',
      municipio: 'Bauru',
      uf: 'SP',
      telefone: '14999998888',
    };

    function createService(overrides: Partial<{
      heartPrisma: any;
      tenantPrisma: any;
      petshopService: any;
      packagesService: any;
      commissionsService: any;
      reportsService: any;
    }> = {}) {
      const tenantContext = new TenantContextService();
      const heartPrisma = overrides.heartPrisma || { tenant: { findUnique: jest.fn().mockResolvedValue(activeTenant) } };
      const manager = { getTenantClient: jest.fn().mockResolvedValue(overrides.tenantPrisma || {}) };
      const svc = new McpToolsService(
        heartPrisma,
        manager as any,
        tenantContext,
        overrides.reportsService || ({} as any),
        {} as any,
        {} as any,
        {} as any,
        overrides.petshopService || ({} as any),
        overrides.packagesService || ({} as any),
        overrides.commissionsService || ({} as any),
      );
      return { svc, tenantContext };
    }

    it('isolates public_catalog scope exclusively to read-only catalog and blocks write/history/commission tools', async () => {
      const { svc } = createService();
      expect(svc.getToolsForScope('public_catalog').map(t => t.name)).toEqual([
        'pdv_public_catalog_lookup',
      ]);

      for (const forbiddenTool of [
        'petshop_agenda_list',
        'petshop_client_pet_history',
        'petshop_create_appointment',
        'petshop_commission_rule_save',
      ]) {
        await expect(
          svc.executeTool({
            tenantId: 'tenant-1',
            scope: 'public_catalog',
            toolName: forbiddenTool,
          }),
        ).rejects.toThrow(ForbiddenException);
      }
    });

    it('blocks write tools for owner when allowWriteTools is explicitly disabled', async () => {
      const { svc } = createService();
      expect(svc.getToolsForScope('owner', { includeWriteTools: false }).some(t => t.isWrite)).toBe(false);

      await expect(
        svc.executeTool({
          tenantId: 'tenant-1',
          scope: 'owner',
          toolName: 'petshop_create_appointment',
          allowWriteTools: false,
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('distinguishes PACOTE vs AVULSO in petshop_agenda_list and isolates tenant context', async () => {
      const { svc, tenantContext } = createService({
        petshopService: {
          listAppointments: jest.fn().mockImplementation(() => {
            expect(tenantContext.get().tenantId).toBe('tenant-1');
            return Promise.resolve([
              {
                id: 'apt-pkg',
                startsAt: new Date('2026-12-22T09:00:00-03:00'),
                endsAt: new Date('2026-12-22T10:00:00-03:00'),
                status: 'scheduled',
                source: 'internal',
                pet: { id: 'p1', name: 'Meg', species: 'dog', breed: 'Shih-tzu', size: 'small', coatType: 'long' },
                customer: { id: 'c1', name: 'Maria', phone: '14999998888', address: 'Rua 1' },
                professional: { id: 'op1', name: 'Miriã' },
                services: [
                  {
                    id: 'as-1',
                    serviceId: 's1',
                    nameSnapshot: 'Banho + tosa higiênica',
                    priceSnapshot: '0',
                    durationMinutes: 60,
                    coverageStatus: 'reserved',
                    customerPackageId: 'pkg-1',
                    customerPackage: { planNameSnapshot: 'Pacote Mensal 4 Banhos', paymentStatus: 'paid', expiresAt: new Date('2027-01-20T00:00:00Z') },
                    customerPackageItem: { totalQuantity: 4, usedQuantity: 1, reservedQuantity: 1, availableQuantity: 2 },
                  },
                ],
                paymentStatus: 'paid',
              },
              {
                id: 'apt-avulso',
                startsAt: new Date('2026-12-22T11:00:00-03:00'),
                endsAt: new Date('2026-12-22T12:00:00-03:00'),
                status: 'requested',
                source: 'client_portal',
                pet: { id: 'p2', name: 'Thor', species: 'dog', breed: 'SRD', size: 'medium', coatType: 'short' },
                customer: { id: 'c2', name: 'João', phone: '14988887777', address: 'Rua 2' },
                professional: null,
                services: [
                  {
                    id: 'as-2',
                    serviceId: 's2',
                    nameSnapshot: 'Banho',
                    priceSnapshot: '65',
                    durationMinutes: 60,
                    coverageStatus: 'none',
                  },
                ],
                paymentStatus: 'pending',
                pendingAmount: 65,
              },
            ]);
          }),
        },
      });

      const all = await svc.executeTool({
        tenantId: 'tenant-1',
        scope: 'owner',
        toolName: 'petshop_agenda_list',
        args: { date: '2026-12-22' },
      });

      expect(all.summary).toEqual({
        totalAppointments: 2,
        packagesCount: 1,
        avulsosCount: 1,
        requestedPendingCount: 1,
        taxiDogCount: 0,
      });
      expect(all.appointments[0].billingKind).toBe('PACOTE');
      expect(all.appointments[0].services[0].packageName).toBe('Pacote Mensal 4 Banhos');
      expect(all.appointments[1].billingKind).toBe('AVULSO');
      expect(all.appointments[1].isOnlinePortalBooking).toBe(true);
    });

    it('permite agendar pelo MCP com usePackage=true e gerenciar regras de comissão com actor admin', async () => {
      const createdPayloads: any[] = [];
      const savedRulePayloads: any[] = [];
      const tenantPrisma = {
        pet: {
          findMany: jest.fn().mockResolvedValue([
            { id: 'pet-meg', name: 'Meg', customer: { id: 'cust-1', name: 'Maria', phone: '14999998888' } },
          ]),
        },
        petService: {
          findMany: jest.fn().mockResolvedValue([
            { id: 'svc-banho', name: 'Banho + tosa higiênica' },
          ]),
        },
        operator: {
          findMany: jest.fn().mockResolvedValue([{ id: 'op-miria', name: 'Miriã' }]),
        },
      };

      const { svc } = createService({
        tenantPrisma,
        petshopService: {
          createAppointment: jest.fn().mockImplementation(payload => {
            createdPayloads.push(payload);
            return Promise.resolve({ id: 'apt-mcp-1', startsAt: payload.startsAt, endsAt: payload.startsAt, status: 'scheduled', source: 'whatsapp', services: [] });
          }),
        },
        packagesService: {
          getAvailablePackagesForPet: jest.fn().mockResolvedValue([
            { id: 'pkg-meg-1', items: [{ serviceId: 'svc-banho', availableQuantity: 2 }] },
          ]),
        },
        commissionsService: {
          saveRule: jest.fn().mockImplementation((req, body) => {
            savedRulePayloads.push({ req, body });
            return Promise.resolve({
              id: 'rule-new',
              scopeKey: 'bathing:svc-banho:op-miria:small',
              stageKey: body.stageKey,
              serviceId: body.serviceId,
              operatorId: body.operatorId,
              kind: body.kind,
              value: body.value,
              version: 1,
              recalculatedPendingCount: 3,
            });
          }),
        },
      });

      const booked = await svc.executeTool({
        allowWriteTools: true,
        tenantId: 'tenant-1',
        scope: 'owner',
        toolName: 'petshop_create_appointment',
        args: {
          petName: 'Meg',
          serviceNames: ['Banho'],
          date: '2026-12-23',
          time: '14:30',
          professionalName: 'Miriã',
          usePackage: true,
        },
      });
      expect(booked.created).toBe(true);
      expect(createdPayloads[0]).toEqual(
        expect.objectContaining({
          petId: 'pet-meg',
          serviceIds: ['svc-banho'],
          professionalId: 'op-miria',
          packageSelections: { 'svc-banho': 'pkg-meg-1' },
          status: 'scheduled',
        }),
      );

      const savedRule = await svc.executeTool({
        allowWriteTools: true,
        tenantId: 'tenant-1',
        scope: 'owner',
        toolName: 'petshop_commission_rule_save',
        args: {
          stageKey: 'bathing',
          serviceName: 'Banho',
          operatorName: 'Miriã',
          size: 'Pequeno',
          recalculatePending: true,
          kind: 'FIXED',
          value: 5.5,
        },
      });
      expect(savedRule.saved).toBe(true);
      expect(savedRule.recalculatedPendingCount).toBe(3);
      expect(savedRulePayloads[0].req.user.role).toBe('admin');
      expect(savedRulePayloads[0].body).toEqual(
        expect.objectContaining({
          stageKey: 'bathing',
          serviceId: 'svc-banho',
          operatorId: 'op-miria',
          kind: 'FIXED',
          value: 5.5,
          recalculatePending: true,
        }),
      );
    });
  });

  describe('McpController & Setup PIN Auth', () => {
    it('authenticates Bearer token via SHA-256 and routes JSON-RPC initialize + tools/list', async () => {
      const rawToken = 'pract_mcp_' + 'b'.repeat(48);
      const tokenHash = createHash('sha256').update(rawToken, 'utf8').digest('hex');

      const heartPrisma = {
        tenantIntegration: {
          findMany: jest.fn().mockResolvedValue([
            {
              tenantId: 'tenant-1',
              provider: 'whatsapp',
              status: 'active',
              credentials: { instanceName: 'pet_chic', mcpTokenHash: tokenHash, mcpTokenExpiresAt: new Date(Date.now()+86400000).toISOString() },
              settings: { ownerPhones: [], allowCustomerCatalog: false, allowOwnerWriteTools: true },
              tenant: { id: 'tenant-1', status: 'active', modulos: { petshop: true, whatsappAi: true } },
            },
          ]),
        },
      };

      const mcpTools = {
        getToolsForScope: jest.fn().mockReturnValue([{ name: 'petshop_agenda_list', description: 'Agenda', inputSchema: { type: 'object', properties: {} } }]),
        executeTool: jest.fn(),
      };

      const ctrl = new McpController(heartPrisma as any, mcpTools as any);
      const resMock = { status: jest.fn() } as any;

      await expect(
        ctrl.handleRpc({ headers: { authorization: 'Bearer wrong_token_00000000000000000000' } }, resMock, {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
        }),
      ).rejects.toThrow(UnauthorizedException);

      const initRes = await ctrl.handleRpc({ headers: { authorization: `Bearer ${rawToken}` } }, resMock, {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
      });
      expect(initRes?.result?.serverInfo?.name).toBe('pract-pet-mcp');

      const listRes = await ctrl.handleRpc({ headers: { authorization: `Bearer ${rawToken}` } }, resMock, {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
      });
      expect(listRes?.result?.tools).toHaveLength(1);
    });

    it('rejects invalid SETUP_PIN on WhatsappMcpSetupController', () => {
      process.env.SETUP_PIN = 'secret-pin-123';
      const ctrl = new WhatsappMcpSetupController({} as any, {} as any, {} as any, {} as any);
      expect(() => ctrl.getServerStatus({ headers: { 'x-setup-pin': 'wrong' } })).toThrow(UnauthorizedException);
    });
  });
});
