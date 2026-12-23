import { BadRequestException } from '@nestjs/common';
import { TenantContextService } from '../prisma/tenant-context.service';
import { PetshopWhatsappService } from './petshop-whatsapp.service';

describe('PetshopWhatsappService — Divulgação em Massa do Portal', () => {
  const prevPublicUrl = process.env.PUBLIC_APP_URL;

  afterEach(() => {
    if (prevPublicUrl === undefined) delete process.env.PUBLIC_APP_URL;
    else process.env.PUBLIC_APP_URL = prevPublicUrl;
  });

  function setupService(options?: { connected?: boolean; sentRecentIds?: string[] }) {
    process.env.PUBLIC_APP_URL = 'https://practpet.teltech.com.br';
    const createdJobs: any[] = [];
    const cancelledWhere: any[] = [];

    const customers = [
      {
        id: 'c1',
        name: 'Maria Silva',
        phone: '(14) 99999-1111',
        whatsappOptIn: true,
        pets: [{ id: 'p1', name: 'Meg' }, { id: 'p2', name: 'Thor' }],
        petPackages: [{ id: 'pkg-1', expiresAt: new Date('2027-02-01') }],
      },
      {
        id: 'c2',
        name: 'João Souza',
        phone: '14999992222',
        whatsappOptIn: true,
        pets: [{ id: 'p3', name: 'Bob' }],
        petPackages: [],
      },
      {
        id: 'c3-dup',
        name: 'Maria Secundária',
        phone: '5514999991111',
        whatsappOptIn: true,
        pets: [],
        petPackages: [],
      },
      {
        id: 'c4-optout',
        name: 'Ana Sem Whats',
        phone: '14999993333',
        whatsappOptIn: false,
        pets: [{ id: 'p4', name: 'Nina' }],
        petPackages: [],
      },
      {
        id: 'c5-badphone',
        name: 'Carlos Incompleto',
        phone: '1234',
        whatsappOptIn: true,
        pets: [],
        petPackages: [],
      },
    ];

    const sentRecent = (options?.sentRecentIds || []).map(id => ({
      customerId: id,
      recipientPhone: '5514999991111',
      sentAt: new Date(Date.now() - 2 * 3600_000),
    }));

    const prismaMock: any = {
      customer: {
        findMany: jest.fn().mockResolvedValue(customers),
      },
      petshopNotificationJob: {
        findMany: jest.fn().mockImplementation(({ where }) => {
          if (where?.status === 'SENT') return Promise.resolve(sentRecent);
          return Promise.resolve([]);
        }),
        createMany: jest.fn().mockImplementation(({ data }) => {
          createdJobs.push(...data);
          return Promise.resolve({ count: data.length });
        }),
        updateMany: jest.fn().mockImplementation(args => {
          cancelledWhere.push(args);
          return Promise.resolve({ count: 2 });
        }),
      },
      tenantSettings: {
        findUnique: jest.fn().mockResolvedValue({ paymentMethodsConfig: { enabled: true } }),
      },
      petPortalAccessToken: {
        create: jest.fn().mockResolvedValue({ id: 'tok' }),
      },
    };

    const tenantContext = new TenantContextService();
    const tenantManager: any = {
      getTenantClient: jest.fn().mockResolvedValue(prismaMock),
    };
    const heart: any = {
      tenant: {
        findUnique: jest.fn().mockResolvedValue({
          name: 'Pet Chic',
          nomeFantasia: 'Pet Chic',
          razaoSocial: 'Pet Chic LTDA',
          tvPublicId: 'HW5SSK3R',
          municipio: 'Igaraçu do Tietê',
          uf: 'SP',
        }),
      },
    };

    const service = new PetshopWhatsappService(tenantManager, tenantContext, heart);
    if (options?.connected !== false) {
      (service as any).runtimes.set('tenant-1', {
        tenantId: 'tenant-1',
        status: 'CONNECTED',
        qrCodeDataUrl: null,
        qrGeneratedAt: null,
        connectedPhone: '5514999990000',
        connectedName: 'Pet Chic',
        lastError: null,
        socket: { sendMessage: jest.fn() },
        connectingPromise: null,
        reconnectAttempts: 0,
        reconnectTimer: null,
        lastSentAt: 0,
        processingQueue: false,
      });
    }
    jest.spyOn(service, 'processTenantQueue').mockResolvedValue(undefined);

    const run = <T>(fn: () => Promise<T>) =>
      tenantContext.run(
        {
          tenantId: 'tenant-1',
          databaseName: 'petsh',
          databaseUrl: 'mysql://root:pass@mysql:3306/petsh',
          userId: 'user-1',
        },
        fn,
      );

    return { service, run, createdJobs, cancelledWhere };
  }

  it('filtra opt-in, telefone válido, duplicados, pacotes e envios recentes na prévia', async () => {
    const { service, run } = setupService({ sentRecentIds: ['c1'] });
    const preview = await run(() => service.getPortalBroadcastPreview({ audience: 'all', skipRecentHours: 24 }));

    expect(preview.publicBookingUrl).toBe('https://practpet.teltech.com.br/agendar/HW5SSK3R');
    expect(preview.counts.totalCustomers).toBe(5);
    expect(preview.counts.optedOutCount).toBe(1);
    expect(preview.counts.invalidPhoneCount).toBe(1);
    expect(preview.counts.duplicatePhoneCount).toBe(1);
    expect(preview.counts.recentlySentSkippedCount).toBe(1);
    expect(preview.counts.eligibleCount).toBe(1); // apenas c2 João
    expect(preview.recipients[0].name).toBe('João Souza');
  });

  it('enfileira disparo escalonado anti-banimento com link da loja e lista de pets personalizada', async () => {
    const { service, run, createdJobs } = setupService();
    const res = await run(() =>
      service.sendPortalBroadcast({
        audience: 'all',
        intervalSeconds: 20,
        messageTemplate: 'Oi {nome_tutor}, agende para {nome_pet} na {nome_loja}: {link_loja}',
      }),
    );

    expect(res.enqueuedCount).toBe(2);
    expect(createdJobs).toHaveLength(2);
    expect(createdJobs[0].triggerType).toBe('PORTAL_BROADCAST');
    expect(createdJobs[0].messageContent).toContain('Oi Maria, agende para Meg e Thor na Pet Chic: https://practpet.teltech.com.br/agendar/HW5SSK3R');
    expect(createdJobs[1].messageContent).toContain('Oi João, agende para Bob na Pet Chic: https://practpet.teltech.com.br/agendar/HW5SSK3R');

    const deltaMs = createdJobs[1].nextAttemptAt.getTime() - createdJobs[0].nextAttemptAt.getTime();
    expect(deltaMs).toBeGreaterThanOrEqual(20_000);
    expect(createdJobs[1].scheduledFor.getTime()).toBe(createdJobs[1].nextAttemptAt.getTime());
  });

  it('bloqueia disparo em massa quando o WhatsApp da loja está desconectado e permite cancelar pendentes', async () => {
    const { service, run, cancelledWhere } = setupService({ connected: false });

    await expect(
      run(() =>
        service.sendPortalBroadcast({
          messageTemplate: 'Agende em {link_loja}',
        }),
      ),
    ).rejects.toThrow(BadRequestException);

    const cancelled = await run(() => service.cancelPortalBroadcast());
    expect(cancelled.cancelledCount).toBe(2);
    expect(cancelledWhere[0].where).toEqual({
      triggerType: 'PORTAL_BROADCAST',
      status: 'PENDING',
    });
  });
});
