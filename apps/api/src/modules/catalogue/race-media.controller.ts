import { Body, CanActivate, Controller, Delete, ExecutionContext, Get, HttpCode, Inject, Injectable, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import {
  addGalleryImageSchema, addGalleryVideoSchema, imageFocusSchema, reorderGallerySchema, setMainImageSchema, takedownSchema, updateGalleryItemSchema, updateImageDetailsSchema, videoUrlSchema,
} from '@mt/shared';
import { RequirePermission } from '../../platform/access/access.decorators';
import { actorOf } from '../../platform/access/actor';
import { WindowLimiter } from '../../platform/auth/attempt-limiter';
import type { AppConfig } from '../../platform/config/config';
import { APP_CONFIG } from '../../platform/database/prisma.service';
import { notFound, tooManyRequests } from '../../platform/http/api-error';
import type { ApiRequest } from '../../platform/http/request-context';
import { ZodPipe } from '../../platform/http/zod.pipe';
import { DERIVATIVE_KINDS } from '../../platform/media/derivatives';
import { ImageAssetService } from '../../platform/media/image-asset.service';
import { mediaErrors } from '../../platform/media/media-errors';
import { DECLARED_TYPES } from '../../platform/media/sniff';
import { CATALOGUE_PERMISSIONS as P } from './manifest';
import { RaceMediaService } from './race-media.service';

type In<T extends z.ZodType> = z.infer<T>;
const uuid = () => new ParseUUIDPipe();

/** The upload route's path, for the Connection: close middleware (catalogue.module.ts). */
export const UPLOAD_ROUTE = 'admin/catalogue/races/:raceId/media/images';

/**
 * Runs after the global guards (session, CSRF, permission) and before the handler, still without reading the body
 * (plan 15.2, section 2.2): 30 uploads per staff account per 10 minutes (429), and the race must exist (404).
 */
@Injectable()
export class MediaUploadGuard implements CanActivate {
  private readonly perUser: WindowLimiter;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    @Inject(RaceMediaService) private readonly media: RaceMediaService,
  ) {
    this.perUser = new WindowLimiter(config.MEDIA_UPLOADS_PER_10_MIN, 600_000);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<ApiRequest>();
    const raceId = String(req.params.raceId ?? '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raceId)) throw notFound('race_not_found', 'Race not found');
    if (!this.perUser.allow(`media-upload:${req.auth?.userId ?? 'none'}`)) throw tooManyRequests(600);
    await this.media.assertRace(raceId);
    return true;
  }
}

/**
 * Reads the raw upload with a byte counter, only after every check that needs no body. Content-Length is required and is
 * the most that is read (413 past the limit, 400 for zero bytes or a body that stops short or runs long).
 */
export async function readUpload(req: ApiRequest, maxBytes: number): Promise<{ contentType: string; bytes: Buffer }> {
  const contentType = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
  if (!DECLARED_TYPES[contentType]) throw mediaErrors.unsupported();
  const declared = req.headers['content-length'];
  if (declared === undefined || req.headers['transfer-encoding'] !== undefined) throw mediaErrors.lengthRequired();
  if (!/^\d+$/.test(declared)) throw mediaErrors.lengthMismatch();
  const length = Number(declared);
  if (length === 0) throw mediaErrors.empty();
  if (length > maxBytes) throw mediaErrors.tooLarge(maxBytes);
  const chunks: Buffer[] = [];
  let size = 0;
  await new Promise<void>((resolve, reject) => {
    const fail = (err: Error) => {
      req.removeAllListeners('data');
      req.pause();
      reject(err);
    };
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > length) return fail(mediaErrors.lengthMismatch());
      chunks.push(chunk);
    });
    req.on('end', () => (size === length ? resolve() : reject(mediaErrors.lengthMismatch())));
    req.on('aborted', () => reject(mediaErrors.lengthMismatch()));
    req.on('error', () => reject(mediaErrors.lengthMismatch()));
  });
  return { contentType, bytes: Buffer.concat(chunks, size) };
}

/** Task 15.2a: race images and videos in the panel. Reading needs catalogue.race.read; every change catalogue.media.manage. */
@Controller('admin/catalogue')
export class RaceMediaController {
  constructor(
    @Inject(RaceMediaService) private readonly media: RaceMediaService,
    @Inject(ImageAssetService) private readonly assets: ImageAssetService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get('media/status') @RequirePermission(P.raceRead)
  status() { return this.assets.status(); }

  @Post('races/:raceId/media/images') @RequirePermission(P.mediaManage) @UseGuards(MediaUploadGuard)
  async upload(@Param('raceId', uuid()) raceId: string, @Req() req: ApiRequest, @Res({ passthrough: true }) res: Response) {
    if (!this.assets.status().uploadsEnabled) throw mediaErrors.unavailable();
    const { contentType, bytes } = await readUpload(req, this.config.MEDIA_MAX_BYTES);
    const out = await this.media.upload(actorOf(req), raceId, contentType, bytes);
    res.status(out.duplicate ? 200 : 201);
    return out;
  }

  @Get('races/:raceId/media') @RequirePermission(P.raceRead)
  list(@Param('raceId', uuid()) raceId: string) { return this.media.list(raceId); }

  @Get('races/:raceId/media/images/:imageId') @RequirePermission(P.raceRead)
  get(@Param('raceId', uuid()) raceId: string, @Param('imageId', uuid()) imageId: string) { return this.media.getImage(raceId, imageId); }

  /** Panel previews of files that are not public yet (section 7): session and permission, never cached, never sniffed. */
  @Get('races/:raceId/media/images/:imageId/preview/:kind') @RequirePermission(P.raceRead)
  async preview(@Param('raceId', uuid()) raceId: string, @Param('imageId', uuid()) imageId: string, @Param('kind') kind: string, @Res() res: Response) {
    if (!(DERIVATIVE_KINDS as readonly string[]).includes(kind)) throw notFound();
    const { data, contentType } = await this.media.preview(raceId, imageId, kind);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.status(200).end(data);
  }

  @Patch('races/:raceId/media/images/:imageId') @RequirePermission(P.mediaManage)
  details(@Param('raceId', uuid()) raceId: string, @Param('imageId', uuid()) imageId: string, @Body(new ZodPipe(updateImageDetailsSchema)) b: In<typeof updateImageDetailsSchema>, @Req() req: ApiRequest) {
    return this.media.updateDetails(actorOf(req), raceId, imageId, b);
  }

  @Put('races/:raceId/media/images/:imageId/focus') @RequirePermission(P.mediaManage)
  focus(@Param('raceId', uuid()) raceId: string, @Param('imageId', uuid()) imageId: string, @Body(new ZodPipe(imageFocusSchema)) b: In<typeof imageFocusSchema>, @Req() req: ApiRequest) {
    return this.media.setFocus(actorOf(req), raceId, imageId, b);
  }

  @Delete('races/:raceId/media/images/:imageId') @HttpCode(204) @RequirePermission(P.mediaManage)
  async remove(@Param('raceId', uuid()) raceId: string, @Param('imageId', uuid()) imageId: string, @Query('version', ParseIntPipe) version: number, @Req() req: ApiRequest) {
    await this.media.deleteImage(actorOf(req), raceId, imageId, version);
  }

  @Post('races/:raceId/media/images/:imageId/takedown') @HttpCode(200) @RequirePermission(P.mediaManage)
  takedown(@Param('raceId', uuid()) raceId: string, @Param('imageId', uuid()) imageId: string, @Body(new ZodPipe(takedownSchema)) b: In<typeof takedownSchema>, @Req() req: ApiRequest) {
    return this.media.takedown(actorOf(req), raceId, imageId, b.reason);
  }

  @Put('races/:raceId/main-image') @RequirePermission(P.mediaManage)
  setMain(@Param('raceId', uuid()) raceId: string, @Body(new ZodPipe(setMainImageSchema)) b: In<typeof setMainImageSchema>, @Req() req: ApiRequest) {
    return this.media.setMainImage(actorOf(req), raceId, b);
  }

  @Post('races/:raceId/gallery/images') @RequirePermission(P.mediaManage)
  addImage(@Param('raceId', uuid()) raceId: string, @Body(new ZodPipe(addGalleryImageSchema)) b: In<typeof addGalleryImageSchema>, @Req() req: ApiRequest) {
    return this.media.addGalleryImage(actorOf(req), raceId, b);
  }

  @Post('races/:raceId/gallery/videos') @RequirePermission(P.mediaManage)
  addVideo(@Param('raceId', uuid()) raceId: string, @Body(new ZodPipe(addGalleryVideoSchema)) b: In<typeof addGalleryVideoSchema>, @Req() req: ApiRequest) {
    return this.media.addGalleryVideo(actorOf(req), raceId, b);
  }

  /** Checks a pasted link and says what would be stored (provider and id), before the form is sent. Stores nothing. */
  @Post('media/video-url') @HttpCode(200) @RequirePermission(P.mediaManage)
  parseVideo(@Body(new ZodPipe(videoUrlSchema)) b: In<typeof videoUrlSchema>) { return this.media.parseVideo(b.url); }

  @Put('races/:raceId/gallery/order') @RequirePermission(P.mediaManage)
  reorder(@Param('raceId', uuid()) raceId: string, @Body(new ZodPipe(reorderGallerySchema)) b: In<typeof reorderGallerySchema>, @Req() req: ApiRequest) {
    return this.media.reorderGallery(actorOf(req), raceId, b);
  }

  @Patch('races/:raceId/gallery/:itemId') @RequirePermission(P.mediaManage)
  updateItem(@Param('raceId', uuid()) raceId: string, @Param('itemId', uuid()) itemId: string, @Body(new ZodPipe(updateGalleryItemSchema)) b: In<typeof updateGalleryItemSchema>, @Req() req: ApiRequest) {
    return this.media.updateGalleryItem(actorOf(req), raceId, itemId, b);
  }

  @Delete('races/:raceId/gallery/:itemId') @HttpCode(204) @RequirePermission(P.mediaManage)
  async removeItem(@Param('raceId', uuid()) raceId: string, @Param('itemId', uuid()) itemId: string, @Query('version', ParseIntPipe) version: number, @Req() req: ApiRequest) {
    await this.media.removeGalleryItem(actorOf(req), raceId, itemId, version);
  }
}
