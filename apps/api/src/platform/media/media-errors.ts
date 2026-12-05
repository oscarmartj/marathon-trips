import { ApiError, unprocessable } from '../http/api-error';

/** Task 15.2a: the upload pipeline's error codes. Messages are fixed text; the panel maps each code to its own wording. */
export const mediaErrors = {
  unsupported: (hint?: 'heic') => new ApiError(415, 'media_type_unsupported', 'Only JPEG, PNG, WebP and AVIF images are accepted', {}, hint ? { hint } : {}),
  mismatch: () => new ApiError(415, 'media_type_mismatch', 'The file is not the type it says it is'),
  unreadable: () => unprocessable('media_unreadable', 'The image could not be read'),
  animated: () => unprocessable('media_animated', 'Animated or multi-page images are not accepted'),
  dimensionsTooLarge: () => unprocessable('media_dimensions_too_large', 'The image has too many pixels'),
  tooSmall: (minWidth: number, minHeight: number) => unprocessable('media_too_small', 'The image is too small', { minWidth, minHeight }),
  tooLarge: (maxBytes: number) => new ApiError(413, 'media_too_large', 'The file is larger than the limit', { Connection: 'close' }, { maxBytes }),
  empty: () => new ApiError(400, 'media_empty', 'The file is empty'),
  lengthRequired: () => new ApiError(411, 'length_required', 'The upload must say its size (Content-Length)', { Connection: 'close' }),
  lengthMismatch: () => new ApiError(400, 'media_length_mismatch', 'The upload was not received in full', { Connection: 'close' }),
  busy: () => new ApiError(503, 'media_busy', 'Images are being processed. Try again in a moment.', { 'Retry-After': '5' }),
  unavailable: () => new ApiError(503, 'media_processing_unavailable', 'Image uploads are switched off on this server'),
  storeFailed: () => new ApiError(503, 'media_store_failed', 'The image could not be saved. Try again.', { 'Retry-After': '5' }),
};
