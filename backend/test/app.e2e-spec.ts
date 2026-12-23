import { BackupsService } from '../src/backups/backups.service';
import { PetshopWhatsappService } from '../src/petshop/petshop-whatsapp.service';
import { HeartPrismaService } from '../src/prisma/heart-prisma.service';
import { createHash } from 'crypto';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;

  const token = 'fixture-only-' + 'a'.repeat(48);
  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(BackupsService).useValue({})
      .overrideProvider(PetshopWhatsappService).useValue({})
      .overrideProvider(HeartPrismaService).useValue({
        tenantIntegration: { findMany: async () => [{
          credentials: {
            mcpTokenHash: createHash('sha256').update(token).digest('hex'),
            mcpTokenExpiresAt: new Date(Date.now() + 60000).toISOString(),
          },
          tenant: { id: 'fixture', name: 'Teste', status: 'active', modulos: { whatsappAi: true } },
        }] },
      })
      .compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
  });

  afterAll(async () => { await app?.close(); });

  it('negocia a conexão do Muse e só anuncia consultas por padrão', async () => {
    const rpc = (body: object) => request(app.getHttpServer()).post('/api/mcp')
      .set('Authorization', 'Bearer ' + token)
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', ...body });
    await request(app.getHttpServer()).post('/api/mcp').send({}).expect(401);
    const init = await rpc({ id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }).expect(200);
    expect(init.body.result.protocolVersion).toBe('2025-03-26');
    await rpc({ method: 'notifications/initialized' }).expect(202).expect('');
    const list = await rpc({ id: 2, method: 'tools/list' }).expect(200);
    expect(list.body.result.tools).toHaveLength(14);
    for (const tool of list.body.result.tools) expect(tool.annotations.readOnlyHint).toBe(true);
  });

  it('/api (GET)', () => {
    return request(app.getHttpServer())
      .get('/api')
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({ status: 'ok', uptime: expect.any(Number), timestamp: expect.any(String) });
      });
  });
});
