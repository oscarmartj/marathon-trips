import { Controller, Get, Inject, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../access/access.decorators';
import type { AppConfig } from '../config/config';
import { APP_CONFIG } from '../database/prisma.service';
import { AppError } from '../errors/safe-error';
import { notFound } from '../http/api-error';
import { MEDIA_CONTENT_TYPES, MEDIA_HEADERS, PUBLIC_MEDIA_KEY } from './media-headers';
import { MEDIA_PREFIX, type MediaStore, PUBLIC_MEDIA_STORE } from './media-storage';

const DEV_ENVS = new Set(['development', 'test', 'ci']);

/**
 * Task 15.2a (plan 15.2, section 1): the public area without Caddy (pnpm dev, unit and e2e tests); the web app rewrites
 * /media/* here. In staging and production it does not exist (404): Caddy serves /media straight from the read-only volume
 * with the same headers (MEDIA_HEADERS, checked against deploy/Caddyfile by a test).
 */
@Controller('public/media')
export class PublicMediaController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PUBLIC_MEDIA_STORE) private readonly store: MediaStore,
  ) {}

  @Get(':assetId/:file')
  @Public('approved race image files (development, test and ci only; Caddy serves them in production)')
  async file(@Param('assetId') assetId: string, @Param('file') file: string, @Res() res: Response): Promise<void> {
    const key = `${MEDIA_PREFIX}/${assetId}/${file}`;
    if (!DEV_ENVS.has(this.config.APP_ENV) || !PUBLIC_MEDIA_KEY.test(key)) throw notFound();
    let data: Buffer;
    try {
      data = await this.store.get(key);
    } catch (err) {
      if (err instanceof AppError) throw notFound();
      throw err;
    }
    for (const [k, v] of Object.entries(MEDIA_HEADERS)) res.setHeader(k, v);
    res.setHeader('Content-Type', MEDIA_CONTENT_TYPES[key.slice(key.lastIndexOf('.') + 1)]!);
    res.status(200).end(data);
  }
}
