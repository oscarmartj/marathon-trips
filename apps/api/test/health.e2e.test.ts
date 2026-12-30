import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { healthResponseSchema } from '@mt/shared';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/platform/database/prisma.service';

/** Task 24.6: longer than the time the controller reuses an answer. */
const pause = () => new Promise((r) => setTimeout(r, 1100));

describe('GET /health', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await pause();
  });
  afterAll(async () => {
    await app.close();
  });

  it('reports ok with the database up, matching the shared schema', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    const body = healthResponseSchema.parse(res.body);
    expect(body).toEqual({ status: 'ok', appEnv: process.env.APP_ENV, database: 'up' });
  });

  // The database is failed at the client, so PostgreSQL stays up for everything else.
  it('answers 503 with the same three fields, and no error text, when the database refuses', async () => {
    vi.spyOn(prisma, '$queryRaw').mockImplementation((() => Promise.reject(new Error('connect ECONNREFUSED db.internal:5432'))) as never);
    const res = await request(app.getHttpServer()).get('/health').expect(503);
    expect(res.body).toEqual({ status: 'degraded', appEnv: process.env.APP_ENV, database: 'down' });
  });

  it('answers 503 within its time limit when the database never answers, and asks it only once', async () => {
    const query = vi.spyOn(prisma, '$queryRaw').mockImplementation((() => new Promise(() => undefined)) as never);
    const started = Date.now();
    const answers = await Promise.all(Array.from({ length: 8 }, () => request(app.getHttpServer()).get('/health')));
    expect(answers.map((r) => r.status)).toEqual(Array(8).fill(503));
    expect(Date.now() - started).toBeLessThan(3_500);
    expect(query).toHaveBeenCalledTimes(1);
    // The database is back, but that question never ends: it is left behind after ten seconds.
    query.mockRestore();
    await new Promise((r) => setTimeout(r, 10_500));
    await request(app.getHttpServer()).get('/health').expect(200);
  }, 25_000);

  it('asks the database at most once however many requests arrive together', async () => {
    const query = vi.spyOn(prisma, '$queryRaw');
    for (let i = 0; i < 3; i++) await Promise.all(Array.from({ length: 5 }, () => request(app.getHttpServer()).get('/health').expect(200)));
    expect(query).toHaveBeenCalledTimes(1);
  });
});
